import {
  contactPhotoKey,
  receivedMediaKey,
  videoThumbKey,
  type WaSpecial,
} from '@superbaileys/shared';
import { and, asc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { endRun } from './bot.js';
import type { Tx } from './client.js';
import { idsOfOthers } from './contact-names.js';
import { assertCanManage, lockDealFields } from './contacts.js';
import { type Actor, type Changed, groupPreview, InboxError, type InboxTenant } from './inbox.js';
import { withOldKeys } from './legacy-organizations.js';
import { movedTo } from './merged.js';
import { lockErasures, type PersonKeys, withoutCards, withoutMentions } from './person-keys.js';
import { phoneVariants } from './phone.js';
import { fulfil } from './privacy-requests.js';
import {
  botRuns,
  botWebhookCalls,
  contacts,
  contactWaIds,
  conversations,
  customFields,
  dealSales,
  deals,
  erasures,
  fileDeletions,
  mergedRecords,
  messages,
  storeOrders,
  waContactNames,
  waGroupParticipants,
  waGroups,
} from './schema.js';
import { NO_BUYER } from './store-orders.js';
import { lockContacts } from './store-people.js';

// Erasing a person (93-privacy S1, S2, AD-113): everything the workspace keeps about them goes, in one
// transaction; the audit log keeps what was done, when and by whom. A new place that stores something of a
// person is erased here: `test/erasure.test.ts` looks for them in every column of the database.
// Locks, in this order: the erasures of the workspace, its contacts, its deal fields, the conversations by id,
// the contact, its deals.

type Contact = typeof contacts.$inferSelect;
type Message = typeof messages.$inferSelect;

export interface ErasureCounts {
  conversations: number;
  messages: number;
  files: number;
  deals: number;
  dealsWon: number;
  /** Sales somebody is still paying for: the store ends them. */
  salesOpen: number;
  groupMessages: number;
  /** Orders of the store that stay, without the person. */
  orders: number;
}

export interface ErasurePreview {
  name: string | null;
  phone: string | null;
  counts: ErasureCounts;
}

export interface Erased extends InboxTenant {
  contactId: string;
  counts: ErasureCounts;
  /** Messages still waiting to leave: their jobs are removed after the commit. */
  sends: { numberId: string; clientMessageId: string }[];
  /** Conversations that are gone, and groups that changed. */
  conversations: Changed[];
}

/** Who the person is, by everything that points to them, read before anything is deleted (criterion 6). */
export interface Person {
  contact: Contact;
  /** The contact, then the ones that were merged into it. */
  contactIds: string[];
  /** Their conversations, and the ones that were joined into those. */
  conversationIds: string[];
  /** Every WhatsApp id of theirs that no other contact answers to. */
  waIds: string[];
  phones: string[];
  emails: string[];
  names: string[];
}

const phoneJid = (digits: string) => `${digits}@s.whatsapp.net`;
const user = (jid: string) => jid.split('@')[0] ?? jid;
const array = (list: string[], type: 'text' | 'uuid' = 'text') =>
  sql`${sql.param(list)}::${sql.raw(type)}[]`;

/** The sender, in either form of their id. */
export const wroteInGroup = (waIds: string[]) =>
  or(
    sql`${messages.payload} -> 'sender' ->> 'jid' = any(${array(waIds)})`,
    sql`${messages.payload} -> 'sender' ->> 'altJid' = any(${array(waIds)})`,
  );
export const inGroupsOf = (workspaceId: string) =>
  sql`${messages.conversationId} in (select v.id from conversations v where v.workspace_id = ${workspaceId}::uuid and v.group_id is not null)`;

export async function loadPerson(
  tx: Tx,
  actor: Pick<Actor, 'roleIn'>,
  id: string,
  lock = false,
): Promise<Contact> {
  const query = tx.select().from(contacts).where(eq(contacts.id, id));
  const [c] = await (lock ? query.for('update') : query);
  if (!c) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', id));
  assertCanManage(actor, c.workspaceId);
  return c;
}

export async function whoIs(tx: Tx, c: Contact): Promise<Person> {
  const { workspaceId } = c;
  const merged = await tx
    .select({ waId: contactWaIds.waId })
    .from(contactWaIds)
    .where(eq(contactWaIds.contactId, c.id));
  const phones = c.phone ? phoneVariants(c.phone) : [];
  let waIds = [
    ...new Set(
      [c.jid, c.lid, ...merged.map((m) => m.waId), ...phones.map(phoneJid)].filter(
        (v): v is string => !!v,
      ),
    ),
  ];
  waIds = await onlyTheirs(tx, c, waIds);
  // the pairs of ids are in two tables; a pair may lead to another
  for (let known = -1; known < waIds.length && waIds.length > 0; ) {
    known = waIds.length;
    const pairs = await tx.execute<{ a: string; b: string }>(sql`
      select jid as a, alt_jid as b from wa_group_participants
        where workspace_id = ${workspaceId}::uuid and alt_jid is not null
          and (jid = any(${array(waIds)}) or alt_jid = any(${array(waIds)}))
      union
      select wa_id, alt_id from wa_contact_names
        where workspace_id = ${workspaceId}::uuid and alt_id is not null
          and (wa_id = any(${array(waIds)}) or alt_id = any(${array(waIds)}))
    `);
    const all = new Set([...waIds, ...pairs.flatMap((p) => [p.a, p.b])]);
    waIds = await onlyTheirs(tx, c, [...all]);
  }

  const old = await tx.execute<{ kind: string; id: string }>(sql`
    select m.kind, m.old_id as id from merged_records m
    where m.new_id = ${c.id}::uuid
      or m.new_id in (select v.id from conversations v where v.contact_id = ${c.id}::uuid)
  `);
  const mine = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.contactId, c.id))
    .orderBy(asc(conversations.id));
  const names = await tx.execute<{ name: string | null }>(sql`
    select saved_name as name from wa_contact_names where workspace_id = ${workspaceId}::uuid and wa_id = any(${array(waIds)})
    union select push_name from wa_contact_names where workspace_id = ${workspaceId}::uuid and wa_id = any(${array(waIds)})
    union select name from wa_group_participants where workspace_id = ${workspaceId}::uuid and jid = any(${array(waIds)})
  `);
  const known = [c.name, c.savedName, c.pushName, ...names.map((n) => n.name)];
  return {
    contact: c,
    contactIds: [c.id, ...old.filter((o) => o.kind === 'contact').map((o) => o.id)],
    conversationIds: [
      ...mine.map((m) => m.id),
      ...old.filter((o) => o.kind === 'conversation').map((o) => o.id),
    ],
    waIds,
    // not a phone that is also another contact's
    phones: [
      ...new Set(
        waIds.filter((v) => v.endsWith('@s.whatsapp.net')).flatMap((v) => phoneVariants(user(v))),
      ),
    ],
    emails: await emailsOf(tx, c),
    names: [...new Set(known.flatMap((n) => (n?.trim() ? [n.trim()] : [])))],
  };
}

/** Without the ids another contact answers to: two people may share a phone (criteria 5, 12). */
async function onlyTheirs(tx: Tx, c: Contact, ids: string[]): Promise<string[]> {
  const others = await idsOfOthers(tx, c.workspaceId, ids, c.id);
  return ids.filter((v) => !others.has(v));
}

/** The e-mails of the contact and of their orders that no other contact has. */
async function emailsOf(tx: Tx, c: Contact): Promise<string[]> {
  const fields = await tx
    .select({ key: customFields.key })
    .from(customFields)
    .where(and(eq(customFields.workspaceId, c.workspaceId), eq(customFields.type, 'email')));
  const mine = c.customFields as Record<string, unknown>;
  const ordered = await tx
    .select({ email: sql<string | null>`${storeOrders.data} -> 'customer' ->> 'email'` })
    .from(storeOrders)
    .where(eq(storeOrders.contactId, c.id));
  const all = [...fields.map((f) => mine[f.key]), ...ordered.map((o) => o.email)]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim().toLowerCase());
  const out: string[] = [];
  for (const email of new Set(all)) {
    const [other] = fields.length
      ? await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(
            and(
              eq(contacts.workspaceId, c.workspaceId),
              sql`${contacts.id} <> ${c.id}::uuid`,
              or(
                ...fields.map(
                  (f) => sql`lower(${contacts.customFields} ->> ${f.key}::text) = ${email}`,
                ),
              ),
            ),
          )
          .limit(1)
      : [];
    if (!other) out.push(email);
  }
  return out;
}

/** The orders of the person: the contact's, and those without one that carry their phone or e-mail. */
export function ordersOf(p: Person): SQL | undefined {
  const customer = (key: string) => sql`${storeOrders.data} -> 'customer' ->> ${key}::text`;
  return and(
    eq(storeOrders.workspaceId, p.contact.workspaceId),
    or(
      eq(storeOrders.contactId, p.contact.id),
      and(
        isNull(storeOrders.contactId),
        or(
          sql`regexp_replace(${customer('whatsapp')}, '[^0-9]', '', 'g') = any(${array(p.waIds.map(user))})`,
          sql`lower(${customer('email')}) = any(${array(p.emails)})`,
        ),
      ),
    ),
  );
}

/** Messages outside their own conversations that may show the person, by id. */
interface Shown {
  ids: string[];
  /** WhatsApp ids of these, for replies that quote them. */
  quotable: string[];
  /** Who was looked for. */
  waIds: Set<string>;
  /** Rows written since then have a transaction this new. */
  since: string;
}

/**
 * Looks through every group message of the workspace, and every contact card: seconds in a big workspace, so it
 * is done before the locks. `again` then looks only at what was written meanwhile.
 */
async function findShown(tx: Tx, p: Person, runIds: string[], before?: Shown): Promise<Shown> {
  const { workspaceId } = p.contact;
  const [snapshot] = await tx.execute<{ xmin: string }>(
    sql`select pg_snapshot_xmin(pg_current_snapshot())::text as xmin`,
  );
  const since = snapshot?.xmin as string;
  // apart, so that nothing else is computed for the rows that did not change
  const written = before
    ? await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            sql`age(${messages}.xmin) <= age(${before.since}::xid8::xid)`,
          ),
        )
    : [];
  const fresh =
    before &&
    sql`${messages.id} = any(${array(
      written.map((m) => m.id),
      'uuid',
    )})`;
  const find = (where: SQL | undefined) =>
    tx
      .select({ id: messages.id, waMessageId: messages.waMessageId })
      .from(messages)
      .where(and(eq(messages.workspaceId, workspaceId), fresh, where));
  const group = inGroupsOf(workspaceId);
  const found = p.waIds.length
    ? await find(
        and(
          group,
          or(
            ...p.waIds.flatMap((v) => [
              sql`strpos(${messages.payload}::text, ${user(v)}) > 0`,
              sql`strpos(${messages.text}, ${`@${user(v)}`}) > 0`,
            ]),
            sql`${messages.payload} ->> 'botRunId' = any(${array(runIds)})`,
          ),
        ),
      )
    : [];
  // a reply may quote what the bot said to them, which does not name them by number
  const quotable = [
    ...(before?.quotable ?? []),
    ...found.flatMap((m) => (m.waMessageId ? [m.waMessageId] : [])),
  ];
  const quoting = quotable.length
    ? await find(
        and(group, sql`${messages.payload} -> 'quoted' ->> 'id' = any(${array(quotable)})`),
      )
    : [];
  const cards = p.waIds.length
    ? await tx
        .select({ id: messages.id, special: sql<WaSpecial>`${messages.payload} -> 'special'` })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, workspaceId),
            fresh,
            sql`${messages.payload} #>> '{special,type}' = 'contacts'`,
          ),
        )
    : [];
  const theirs = new Set(p.waIds);
  const all = [...found, ...quoting, ...cards.filter((m) => withoutCards(m.special, theirs))];
  return {
    ids: [...new Set([...(before?.ids ?? []), ...all.map((m) => m.id)])],
    quotable,
    waIds: theirs,
    since,
  };
}

async function countOf(tx: Tx, p: Person, shown: Shown): Promise<ErasureCounts> {
  const { id, workspaceId, photoKey } = p.contact;
  const [n] = await tx.execute<Record<keyof ErasureCounts, number>>(sql`
    with mine as (
      select m.payload from messages m
      where m.conversation_id in (select v.id from conversations v where v.contact_id = ${id}::uuid)
        and m.kind <> 'event'
    ), grouped as (
      select ${messages.payload} as payload from ${messages}
      where ${messages.id} = any(${array(shown.ids, 'uuid')}) and ${inGroupsOf(workspaceId)}
        and ${wroteInGroup(p.waIds)}
    )
    select
      (select count(*) from conversations v where v.contact_id = ${id}::uuid)::int as conversations,
      (select count(*) from mine)::int as messages,
      (select count(*) from (select payload from mine union all select payload from grouped) f
        where f.payload -> 'media' ->> 'key' is not null)::int as files,
      (select count(*) from deals d where d.contact_id = ${id}::uuid)::int as deals,
      (select count(*) from deals d where d.contact_id = ${id}::uuid and d.status = 'won')::int as "dealsWon",
      (select count(*) from deals d join deal_sales s on s.deal_id = d.id
        where d.contact_id = ${id}::uuid and s.won and s.state in ('waiting', 'paying'))::int as "salesOpen",
      (select count(*) from grouped)::int as "groupMessages",
      (select count(*) from ${storeOrders} where ${ordersOf(p)})::int as orders
  `);
  if (!n) throw new Error('erasure counts returned nothing');
  return { ...n, files: n.files + (photoKey ? 1 : 0) };
}

/** Whether orders or groups hold somebody who has no conversation (criterion 1). */
export async function isElsewhere(tx: Tx, c: Contact): Promise<boolean> {
  const p = await whoIs(tx, c);
  const [r] = await tx.execute<{ found: boolean }>(sql`
    select exists (select 1 from ${storeOrders} where ${ordersOf(p)})
      or exists (select 1 from wa_group_participants p where p.workspace_id = ${c.workspaceId}::uuid
        and (p.jid = any(${array(p.waIds)}) or p.alt_jid = any(${array(p.waIds)}))) as found
  `);
  return !!r?.found;
}

/** `GET /contacts/:id/erasure` (criterion 2): what would go. */
export async function previewErasure(tx: Tx, actor: Actor, id: string): Promise<ErasurePreview> {
  const c = await loadPerson(tx, actor, id);
  const p = await whoIs(tx, c);
  const counts = await countOf(tx, p, await findShown(tx, p, []));
  return { name: c.name, phone: c.phone, counts };
}

/** `POST /contacts/:id/erasure` (criteria 1-9). `seen` is who the dialog named. */
export async function eraseContact(
  tx: Tx,
  actor: Actor,
  id: string,
  o: { personKeys: PersonKeys; seen: { name: string | null; phone: string | null } },
): Promise<Erased> {
  const done = await erase(tx, actor, id, {
    kind: 'request',
    check: async ({ contact: c }) => {
      if (c.name !== o.seen.name || c.phone !== o.seen.phone)
        throw new InboxError(409, 'contact_changed');
      return true;
    },
    keys: (workspaceId, p) => [...p.waIds, ...p.emails].map((v) => o.personKeys(workspaceId, v)),
    // what they asked for is done
    before: (contact) => fulfil(tx, actor, contact, 'erasure'),
  });
  if (!done) throw new InboxError(409, 'contact_changed');
  return done;
}

/** Nobody of the team: what the workspace's own rule does (`retention.ts`). */
export type Eraser = Omit<Actor, 'id'> & { id: string | null };

/** `check` runs with everything locked; false leaves the person as they are. */
export async function erase(
  tx: Tx,
  actor: Eraser,
  id: string,
  o: {
    kind: 'request' | 'retention';
    /** `shown`: the messages in groups where they may be. */
    check: (p: Person, shown: string[]) => Promise<boolean>;
    keys?: (workspaceId: string, p: Person) => string[];
    before?: (contact: Contact) => Promise<void>;
  },
): Promise<Erased | null> {
  const first = await loadPerson(tx, actor, id);
  const { workspaceId } = first;
  const runsOf = (who: Person) =>
    who.waIds.length
      ? tx
          .select()
          .from(botRuns)
          .where(and(eq(botRuns.workspaceId, workspaceId), inArray(botRuns.participant, who.waIds)))
      : [];
  const early = await whoIs(tx, first);
  const search = async (who: Person, before?: Shown) =>
    findShown(
      tx,
      who,
      (await runsOf(who)).map((r) => r.id),
      before,
    );
  // nobody waits while the long search runs
  const seenEarly = await search(early);
  await lockErasures(tx, workspaceId, 'exclusive');
  await lockContacts(tx, workspaceId);
  await lockDealFields(tx, workspaceId, 'save');
  // with the two locks above nothing here gains a message or changes its ids
  const before = await whoIs(tx, await loadPerson(tx, actor, id));
  const groupRuns = await runsOf(before);
  const known = before.waIds.every((v) => seenEarly.waIds.has(v));
  const shown = await search(before, known ? seenEarly : undefined);
  const shownIn = shown.ids.length
    ? await tx
        .selectDistinct({ id: messages.conversationId })
        .from(messages)
        .where(sql`${messages.id} = any(${array(shown.ids, 'uuid')})`)
    : [];
  const lockAll = () =>
    tx
      .select()
      .from(conversations)
      .where(
        or(
          eq(conversations.contactId, id),
          sql`${conversations.id} = any(${array(
            [...groupRuns.map((r) => r.conversationId), ...shownIn.map((v) => v.id)],
            'uuid',
          )})`,
        ),
      )
      .orderBy(asc(conversations.id))
      .for('update');
  await lockAll();
  const contact = await loadPerson(tx, actor, id, true);
  const locked = await lockAll();
  const p = await whoIs(tx, contact);
  if (!(await o.check(p, shown.ids))) return null;
  const counts = await countOf(tx, p, shown);
  const of = { workspaceId };

  await o.before?.(contact);

  // the messages they wrote in groups, and what a bot said to them there
  const runIds = groupRuns.map((r) => r.id);
  const inGroups = p.waIds.length
    ? await tx
        .delete(messages)
        .where(
          and(
            sql`${messages.id} = any(${array(shown.ids, 'uuid')})`,
            inGroupsOf(workspaceId),
            or(
              wroteInGroup(p.waIds),
              sql`${messages.payload} ->> 'botRunId' = any(${array(runIds)})`,
            ),
          ),
        )
        .returning()
    : [];
  const touched = new Set(inGroups.map((m) => m.conversationId));
  for (const run of groupRuns) {
    const c = locked.find((v) => v.id === run.conversationId);
    // the conversation leaves the bot, which is waiting for somebody who is gone
    if (c && !run.endedAt) await endRun(tx, c, run, 'end');
    touched.add(run.conversationId);
  }
  if (runIds.length) {
    // ending a run leaves a line about it in the conversation
    await tx.delete(messages).where(
      and(
        inArray(
          messages.conversationId,
          groupRuns.map((r) => r.conversationId),
        ),
        sql`${messages.payload} ->> 'botRunId' = any(${array(runIds)})`,
      ),
    );
    await tx.delete(botRuns).where(inArray(botRuns.id, runIds));
  }
  for (const v of await takeOut(tx, p, shown, inGroups)) touched.add(v);
  if (p.waIds.length) {
    // who is only idle is still in the group, and in the list its bot has
    if (o.kind === 'request') {
      await tx
        .delete(waGroupParticipants)
        .where(
          and(
            eq(waGroupParticipants.workspaceId, workspaceId),
            or(
              inArray(waGroupParticipants.jid, p.waIds),
              inArray(waGroupParticipants.altJid, p.waIds),
            ),
          ),
        );
      await tx
        .update(waGroups)
        .set({
          botParticipants: sql`array(select x from unnest(${waGroups.botParticipants}) x where x <> all(${array(p.waIds)}))`,
        })
        .where(
          and(
            eq(waGroups.workspaceId, workspaceId),
            sql`${waGroups.botParticipants} && ${array(p.waIds)}`,
          ),
        );
    }
    await tx
      .delete(waContactNames)
      .where(
        and(
          eq(waContactNames.workspaceId, workspaceId),
          or(inArray(waContactNames.waId, p.waIds), inArray(waContactNames.altId, p.waIds)),
        ),
      );
  }

  // what other systems asked to send them: not started yet, or without its content
  const asked = and(
    eq(botWebhookCalls.workspaceId, workspaceId),
    sql`${botWebhookCalls.input} ->> 'phone' = any(${array(p.phones)})`,
  );
  await tx.delete(botWebhookCalls).where(and(asked, eq(botWebhookCalls.status, 'pending')));
  await tx.update(botWebhookCalls).set({ input: null }).where(asked);

  await tx
    .update(storeOrders)
    .set({
      contactId: null,
      contactVia: 'erased',
      data: sql`${storeOrders.data} || ${JSON.stringify(NO_BUYER)}::jsonb`,
    })
    .where(ordersOf(p));

  const gone = await tx.delete(deals).where(eq(deals.contactId, id)).returning({ id: deals.id });
  const dealIds = gone.map((d) => d.id);
  if (dealIds.length) {
    // the store hears that the sale ended (AD-089); the address of the purchase is not needed for it
    await tx
      .update(dealSales)
      .set({ link: null, linkHash: null })
      .where(inArray(dealSales.dealId, dealIds));
  }

  const mine = await tx
    .select()
    .from(messages)
    .where(
      inArray(
        messages.conversationId,
        tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(eq(conversations.contactId, id)),
      ),
    );
  await keepFilesToDelete(tx, of, [
    ...[...mine, ...inGroups].flatMap(filesOf),
    // a picture may have been stored after the api stopped waiting for it
    contactPhotoKey(of, id),
    ...(contact.photoKey ? [contact.photoKey] : []),
  ]);
  const sends = [...mine, ...inGroups].flatMap((m) =>
    m.status === 'pending' && m.clientMessageId
      ? [{ numberId: m.waNumberId, clientMessageId: m.clientMessageId }]
      : [],
  );
  await tx
    .delete(mergedRecords)
    .where(inArray(mergedRecords.newId, [...p.contactIds, ...p.conversationIds]));
  await tx.delete(conversations).where(eq(conversations.contactId, id));
  await tx.delete(contacts).where(eq(contacts.id, id));
  for (const v of touched) {
    await tx
      .update(conversations)
      .set({ lastMessagePreview: await groupPreview(tx, v), updatedAt: new Date() })
      .where(eq(conversations.id, v));
  }

  await recordErasure(tx, actor, {
    ...of,
    kind: o.kind,
    counts,
    personKeys: o.keys?.(workspaceId, p) ?? [],
    contactIds: p.contactIds,
    dealIds,
    conversationIds: p.conversationIds,
    phones: p.phones,
    names: p.names,
  });
  await audit(tx, actor, {
    ...of,
    action: 'contact.erase',
    targetType: 'contact',
    targetId: id,
    detail: { ...counts, ...(o.kind === 'retention' ? { retention: true } : {}) },
  });
  return {
    ...of,
    contactId: id,
    counts,
    sends,
    conversations: [
      ...new Set([...locked.filter((v) => v.contactId === id).map((v) => v.id), ...touched]),
    ].map((conversationId) => ({
      ...of,
      conversationId,
    })),
  };
}

/**
 * The erasure's own row, then the audit log without the person (S2): the function in the database refuses
 * without that row, and while the contact exists. `contactIds[0]` is the contact.
 */
export async function recordErasure(
  tx: Tx,
  actor: { id: string | null; name: string },
  o: InboxTenant & {
    kind: 'request' | 'delete' | 'retention';
    counts: Partial<ErasureCounts>;
    personKeys?: string[];
    contactIds: string[];
    dealIds?: string[];
    conversationIds?: string[];
    phones: string[];
    names: string[];
  },
): Promise<void> {
  const contactId = o.contactIds[0];
  if (!contactId) throw new Error('an erasure names its contact');
  await tx.insert(erasures).values({
    workspaceId: o.workspaceId,
    contactId,
    kind: o.kind,
    personKeys: o.personKeys ?? [],
    counts: o.counts,
    erasedBy: actor.id,
    erasedByName: actor.name,
  });
  await tx.execute(sql`
    select anonymize_audit(${o.workspaceId}::uuid, ${array(o.contactIds, 'uuid')},
      ${array(o.dealIds ?? [], 'uuid')}, ${array(o.conversationIds ?? [], 'uuid')},
      ${array(o.phones)}, ${array(o.names)})
  `);
}

/** Every object in storage that a message may have, a download under way included. */
export function filesOf(
  m: Pick<Message, 'payload' | 'workspaceId' | 'waNumberId' | 'kind' | 'direction' | 'waMessageId'>,
): string[] {
  const { media } = m.payload as { media?: { key?: unknown; status?: unknown } };
  if (!media) return [];
  const { workspaceId, waNumberId: numberId } = m;
  if (typeof media.key === 'string') {
    return m.kind === 'video' && m.direction === 'out'
      ? [media.key, videoThumbKey(media.key)]
      : [media.key];
  }
  return media.status === 'pending' && m.waMessageId
    ? [receivedMediaKey({ workspaceId, numberId }, m.waMessageId)]
    : [];
}

/** In the transaction that deletes the rows, so no file is left without anybody who knows it (door 4). */
export async function keepFilesToDelete(tx: Tx, of: InboxTenant, keys: string[]): Promise<void> {
  const list = [...new Set(await withOldKeys(tx, of.workspaceId, keys))];
  for (let i = 0; i < list.length; i += 1000) {
    await tx
      .insert(fileDeletions)
      .values(list.slice(i, i + 1000).map((key) => ({ key, workspaceId: of.workspaceId })))
      .onConflictDoUpdate({
        target: fileDeletions.key,
        set: { dueAt: sql`clock_timestamp()`, passes: 0 },
      });
  }
}

/**
 * Says that a file is about to be stored for a message still to come (130-send-product-photo): the
 * privacy sweep deletes it in an hour unless the message's transaction takes this back.
 */
export async function fileOnItsWay(tx: Tx, of: InboxTenant, key: string): Promise<void> {
  await tx.insert(fileDeletions).values({
    key,
    workspaceId: of.workspaceId,
    dueAt: sql`clock_timestamp() + interval '1 hour'`,
  });
}

interface GroupPayload {
  mentions?: string[];
  quotedParticipant?: string;
  quoted?: { id?: string; text?: string; participant?: string };
  reactions?: Record<string, string>;
  votes?: Record<string, unknown>;
  caption?: string;
  special?: WaSpecial;
}

/**
 * Takes the person out of what others wrote: in groups, their number in a mention, the text of theirs that a
 * reply quotes, their reaction and their vote; anywhere, their contact card. Returns the conversations that changed.
 */
async function takeOut(tx: Tx, p: Person, shown: Shown, theirs: Message[]): Promise<string[]> {
  if (shown.ids.length === 0) return [];
  const ids = new Set(p.waIds);
  const quotable = theirs.flatMap((m) => (m.waMessageId ? [m.waMessageId] : []));
  const rows = await tx
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      text: messages.text,
      payload: messages.payload,
    })
    .from(messages)
    .where(sql`${messages.id} = any(${array(shown.ids, 'uuid')})`)
    .orderBy(asc(messages.id))
    // a download or a receipt changes the same rows
    .for('update');
  const without = <T>(map: Record<string, T>) =>
    Object.fromEntries(Object.entries(map).filter(([v]) => !ids.has(v)));
  const quotes = new Set(quotable);
  const changed = new Set<string>();
  for (const m of rows) {
    const next: GroupPayload = { ...(m.payload as GroupPayload) };
    if (next.mentions) next.mentions = next.mentions.filter((v) => !ids.has(v));
    if (next.reactions) next.reactions = without(next.reactions);
    if (next.votes) next.votes = without(next.votes);
    if (next.caption) next.caption = withoutMentions(next.caption, ids);
    if (next.quotedParticipant && ids.has(next.quotedParticipant)) delete next.quotedParticipant;
    const { quoted } = next;
    if (quoted) {
      const ofTheirs =
        (quoted.participant && ids.has(quoted.participant)) || (quoted.id && quotes.has(quoted.id));
      if (ofTheirs) delete next.quoted;
      else if (quoted.text) next.quoted = { ...quoted, text: withoutMentions(quoted.text, ids) };
    }
    let text = m.text && withoutMentions(m.text, ids);
    const cards = withoutCards(next.special, ids);
    if (cards) {
      next.special = cards.special;
      text = cards.text;
    }
    if (text === m.text && JSON.stringify(next) === JSON.stringify(m.payload)) continue;
    await tx.update(messages).set({ payload: next, text }).where(eq(messages.id, m.id));
    changed.add(m.conversationId);
  }
  return [...changed];
}

// ------------------------------------------------------------------ files (criterion 13)

/** The second pass takes what a download under way stored after the first. */
export const SECOND_PASS_MS = 60 * 60_000;
export const FILES_AT_ONCE = 200;

export async function workspacesWithFilesDue(db: {
  execute: Tx['execute'];
}): Promise<InboxTenant[]> {
  const rows = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from workspaces_with_files_due()`,
  );
  return rows.map((r) => ({ workspaceId: r.workspace_id }));
}

/** Files to delete now. Each is out of reach for five minutes: a sweep that died is repeated then. */
export async function claimFiles(tx: Tx, workspaceId: string): Promise<string[]> {
  const rows = await tx.execute<{ key: string }>(sql`
    update file_deletions set due_at = clock_timestamp() + interval '5 minutes'
    where key in (
      select key from file_deletions
      where workspace_id = ${workspaceId}::uuid and due_at <= clock_timestamp()
      order by due_at limit ${FILES_AT_ONCE} for update skip locked)
    returning key
  `);
  return rows.map((r) => r.key);
}

/** These were deleted from storage: once more in an hour, and then they are done. */
export async function filesDeleted(tx: Tx, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await tx
    .delete(fileDeletions)
    .where(and(inArray(fileDeletions.key, keys), sql`${fileDeletions.passes} >= 1`));
  await tx
    .update(fileDeletions)
    .set({
      passes: 1,
      dueAt: sql`clock_timestamp() + ${`${SECOND_PASS_MS} milliseconds`}::interval`,
    })
    .where(inArray(fileDeletions.key, keys));
}
