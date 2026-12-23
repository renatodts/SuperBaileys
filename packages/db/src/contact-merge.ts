import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { endRunForConversationOff, endRunForHuman, endRunsWhere } from './bot.js';
import { cancelSays } from './bot-say.js';
import type { Tx } from './client.js';
import { assertCanManage, type ContactChanged, foldSql, lockDealFields } from './contacts.js';
import { type Actor, type Changed, history, InboxError } from './inbox.js';
import { jidDigits, phoneKey, phoneVariants } from './phone.js';
import {
  botRuns,
  botWebhookCalls,
  contactDistinct,
  contacts,
  contactTags,
  contactWaIds,
  conversations,
  customFields,
  deals,
  mergedRecords,
  messages,
  privacyRequests,
  storeOrders,
  tags,
  users,
  waNumbers,
} from './schema.js';

// Merging two contacts of one person (60-contact-merge, AD-079). Everything of the other contact is
// repointed before its row is deleted; a cascade never does the work.

type Contact = typeof contacts.$inferSelect;
type Conversation = typeof conversations.$inferSelect;
type WaId = typeof contactWaIds.$inferSelect;

export const DUPLICATES_LISTED = 100;

export interface MergeSide {
  id: string;
  name: string | null;
  phone: string | null;
  onWhatsApp: boolean;
  tags: string[];
  conversations: number;
  deals: number;
}

export interface MergePreview {
  keep: MergeSide;
  other: MergeSide;
  result: { name: string | null; phone: string | null; tags: string[] };
  /** Every value that will not stay, whole (criteria 1, 5). */
  lost: { field: string; value: unknown }[];
  /** Conversations of one number that become one; `loses` stops being the owner of the other. */
  joined: { number: string; owner: string | null; loses: string | null }[];
  refusal: 'different_people' | null;
  /** Sent back with the merge: it refuses when this comparison is no longer true (criterion 24). */
  version: string;
}

interface Join {
  number: string;
  stay: Conversation;
  gone: Conversation;
  owner: string | null;
  loses: string | null;
}

interface Plan {
  refused: boolean;
  set: Pick<Contact, 'name' | 'savedName' | 'pushName' | 'phone' | 'jid' | 'lid' | 'customFields'>;
  /** WhatsApp ids that are not on the kept contact any more but still reach it. */
  waIds: { waId: string; seen: boolean }[];
  lost: MergePreview['lost'];
  joins: Join[];
}

const phoneJid = (digits: string) => `${digits}@s.whatsapp.net`;
const isJid = (id: string) => jidDigits(id) !== null;
const meet = (a: Set<string>, b: Set<string>) => [...a].some((v) => b.has(v));

/** The accounts WhatsApp itself showed for a contact: phone numbers and LIDs (criterion 4). */
function accountsOf(c: Contact, waIds: WaId[]) {
  const seen = [c.jid, c.lid, ...waIds.filter((w) => w.seen).map((w) => w.waId)].filter(
    (v): v is string => !!v,
  );
  return {
    phones: new Set(seen.filter(isJid).map((j) => phoneKey(jidDigits(j) as string))),
    lids: new Set(seen.filter((v) => !isJid(v))),
  };
}

function differentPeople(a: ReturnType<typeof accountsOf>, b: ReturnType<typeof accountsOf>) {
  if (a.phones.size > 0 && b.phones.size > 0) return !meet(a.phones, b.phones);
  return a.lids.size > 0 && b.lids.size > 0 && !meet(a.lids, b.lids);
}

/** Of these ids, the one the customer wrote from last in these conversations (criterion 7). */
async function lastWroteFrom(
  tx: Tx,
  conversationIds: string[],
  ids: (string | null)[],
): Promise<string | null> {
  const [first, second] = ids.filter((v): v is string => !!v);
  if (!first || !second || first === second || conversationIds.length === 0) return first ?? null;
  const from = sql<string>`${messages.payload}->>'chatJid'`;
  const [row] = await tx
    .select({ from })
    .from(messages)
    .where(
      and(
        inArray(messages.conversationId, conversationIds),
        eq(messages.direction, 'in'),
        sql`${from} in (${first}, ${second})`,
      ),
    )
    .groupBy(from)
    .orderBy(sql`max(${messages.createdAt}) desc`)
    .limit(1);
  return row?.from ?? first;
}

/** Which of two conversations asks for more attention (criterion 6). */
const attention = (c: Conversation) =>
  c.status === 'resolved' ? 0 : c.ownerType === 'user' ? 3 : c.ownerType === 'bot' ? 1 : 2;

function staysFirst(a: Conversation, b: Conversation, keepId: string): boolean {
  if (attention(a) !== attention(b)) return attention(a) > attention(b);
  if (attention(a) !== 3 && a.lastMessageAt.getTime() !== b.lastMessageAt.getTime()) {
    return a.lastMessageAt > b.lastMessageAt;
  }
  return a.contactId === keepId;
}

const conversationsOf = (tx: Tx, ids: string[]) =>
  tx
    .select()
    .from(conversations)
    .where(inArray(conversations.contactId, ids))
    .orderBy(conversations.id);

/** Decides the merge from the rows as they are; writes nothing. */
async function planMerge(tx: Tx, keep: Contact, other: Contact): Promise<Plan> {
  const ids = [keep.id, other.id];
  const waIds = await tx.select().from(contactWaIds).where(inArray(contactWaIds.contactId, ids));
  const of = (c: Contact) =>
    accountsOf(
      c,
      waIds.filter((w) => w.contactId === c.id),
    );
  const refused = differentPeople(of(keep), of(other));
  const convs = await conversationsOf(tx, ids);
  const convIds = convs.map((c) => c.id);
  const jid = await lastWroteFrom(tx, convIds, [keep.jid, other.jid]);
  const lid = await lastWroteFrom(tx, convIds, [keep.lid, other.lid]);

  const lost: Plan['lost'] = [];
  const name = keep.name?.trim() ? keep.name : (other.name ?? keep.name);
  // where the name came from goes with it (68-contact-names)
  const savedName = (keep.name?.trim() ? keep : other).savedName;
  const pushName = keep.pushName ?? other.pushName;
  if (other.name?.trim() && other.name !== name) lost.push({ field: 'Nome', value: other.name });

  // with a JID the phone is that number, in the form somebody chose for it (criterion 7)
  const digits = jidDigits(jid);
  const typed = [keep.phone, other.phone].filter((p): p is string => !!p);
  const phone = digits
    ? (typed.find((p) => phoneKey(p) === phoneKey(digits)) ?? digits)
    : (typed[0] ?? null);
  const kept = phone && phoneKey(phone);
  for (const p of typed) {
    if (phoneKey(p) !== kept) lost.push({ field: 'Telefone', value: p });
  }

  const defs = await tx
    .select({ key: customFields.key, label: customFields.label })
    .from(customFields)
    .where(eq(customFields.companyId, keep.companyId))
    .orderBy(asc(customFields.position), asc(customFields.id));
  const mine = keep.customFields as Record<string, unknown>;
  const theirs = other.customFields as Record<string, unknown>;
  for (const d of defs) {
    if (!(d.key in mine) || !(d.key in theirs)) continue;
    if (JSON.stringify(mine[d.key]) !== JSON.stringify(theirs[d.key])) {
      lost.push({ field: d.label, value: theirs[d.key] });
    }
  }

  const next = new Map<string, boolean>();
  // a phone nobody saw on WhatsApp is an id only while the person has no number there (criterion 8)
  if (!jid && lid && phone) for (const v of phoneVariants(phone)) next.set(phoneJid(v), false);
  for (const w of waIds) if (w.seen) next.set(w.waId, true);
  for (const v of [keep.jid, keep.lid, other.jid, other.lid]) if (v) next.set(v, true);
  if (jid) next.delete(jid);
  if (lid) next.delete(lid);

  const numbers = await tx
    .select({ id: waNumbers.id, label: waNumbers.label })
    .from(waNumbers)
    .where(eq(waNumbers.companyId, keep.companyId))
    .orderBy(asc(waNumbers.label), asc(waNumbers.id));
  const ownerIds = convs.map((c) => c.ownerUserId).filter((v): v is string => !!v);
  const people = ownerIds.length
    ? await tx
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ownerIds))
    : [];
  const ownerOf = (c: Conversation) =>
    c.status === 'open' && c.ownerType === 'user'
      ? (people.find((p) => p.id === c.ownerUserId)?.name ?? null)
      : null;
  const joins: Join[] = [];
  for (const n of numbers) {
    const [a, b] = convs.filter((c) => c.waNumberId === n.id);
    if (!a || !b) continue;
    const [stay, gone] = staysFirst(a, b, keep.id) ? [a, b] : [b, a];
    const loses = gone.ownerUserId !== stay.ownerUserId ? ownerOf(gone) : null;
    joins.push({ number: n.label, stay, gone, owner: ownerOf(stay), loses });
  }
  return {
    refused,
    set: { name, savedName, pushName, phone, jid, lid, customFields: { ...theirs, ...mine } },
    waIds: [...next].map(([waId, seen]) => ({ waId, seen })),
    lost,
    joins,
  };
}

/** Both contacts of one company, seen by the caller, who manages it (criteria 2, 3). */
async function loadPair(tx: Tx, actor: Actor, keepId: string, otherId: string) {
  if (keepId === otherId) throw new InboxError(400, 'invalid_request');
  const rows = await tx
    .select()
    .from(contacts)
    .where(inArray(contacts.id, [keepId, otherId]));
  const keep = rows.find((r) => r.id === keepId);
  const other = rows.find((r) => r.id === otherId);
  if (!keep || !other || keep.companyId !== other.companyId) {
    throw new InboxError(404, 'not_found');
  }
  assertCanManage(actor, keep.companyId);
  return { keep, other };
}

async function sideOf(tx: Tx, c: Contact): Promise<MergeSide> {
  const [n] = await tx.execute<{ conversations: number; deals: number }>(sql`
    select (select count(*)::int from conversations v where v.contact_id = ${c.id}) as conversations,
      (select count(*)::int from deals d where d.contact_id = ${c.id}) as deals
  `);
  const names = await tx
    .select({ name: tags.name })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(eq(contactTags.contactId, c.id))
    .orderBy(foldSql(tags.name), tags.id);
  return {
    id: c.id,
    name: c.name,
    phone: c.phone,
    onWhatsApp: !!(c.jid || c.lid),
    tags: names.map((t) => t.name),
    conversations: n?.conversations ?? 0,
    deals: n?.deals ?? 0,
  };
}

async function describe(tx: Tx, keep: Contact, other: Contact, plan: Plan): Promise<MergePreview> {
  const [k, o] = [await sideOf(tx, keep), await sideOf(tx, other)];
  const shown = {
    result: {
      name: plan.set.name,
      phone: plan.set.phone,
      tags: [...new Set([...k.tags, ...o.tags])],
    },
    lost: plan.lost,
    joined: plan.joins.map(({ number, owner, loses }) => ({ number, owner, loses })),
    refusal: plan.refused ? ('different_people' as const) : null,
  };
  // what the person confirms, with the filled fields, and nothing that moves with each message
  const version = createHash('sha256')
    .update(JSON.stringify([keep.id, other.id, shown, plan.set.customFields]))
    .digest('hex')
    .slice(0, 32);
  return { keep: k, other: o, ...shown, version };
}

/** `GET /contacts/:id/merge/:otherId` (criteria 1-4): what a merge would do. */
export async function previewMerge(
  tx: Tx,
  actor: Actor,
  keepId: string,
  otherId: string,
): Promise<MergePreview> {
  const { keep, other } = await loadPair(tx, actor, keepId, otherId);
  return describe(tx, keep, other, await planMerge(tx, keep, other));
}

/** Moves everything of `gone` into `stay` and removes it (criteria 6, 9, 11, 25). */
async function joinConversations(tx: Tx, actor: Actor, j: Join): Promise<void> {
  const { gone, stay } = j;
  // its bot leaves, with its summary; nothing it planned is sent (criterion 9)
  await cancelSays(tx, gone.id);
  await endRunForHuman(tx, gone.id);
  const to = { conversationId: stay.id };
  await tx.update(messages).set(to).where(eq(messages.conversationId, gone.id));
  await tx.update(botRuns).set(to).where(eq(botRuns.conversationId, gone.id));
  await tx.update(deals).set(to).where(eq(deals.conversationId, gone.id));
  await tx.update(botWebhookCalls).set(to).where(eq(botWebhookCalls.conversationId, gone.id));
  const newer = gone.lastMessageAt > stay.lastMessageAt ? gone : stay;
  const live = gone.status !== 'resolved';
  // a round-robin assignment keeps the hold from before it aside, for its take-back (60 F2)
  const held = live && ((gone.autoAssignedHold ?? gone.botHold) || !!gone.queueBotAt);
  const since = [stay.botSince, gone.botSince].filter((d): d is Date => !!d);
  const asking = stay.historyState === 'requested';
  await tx
    .update(conversations)
    .set({
      lastMessageAt: newer.lastMessageAt,
      lastMessagePreview: newer.lastMessagePreview,
      unreadCount: stay.unreadCount + gone.unreadCount,
      botOff: stay.botOff || gone.botOff,
      botHold: stay.botHold || held,
      ...(stay.autoAssignedAt ? { autoAssignedHold: !!stay.autoAssignedHold || held } : {}),
      queueHold: stay.queueHold || (live && gone.queueHold),
      // the bot of its queue starts only where nothing keeps bots out (75-queue-bot)
      ...(held || stay.botOff || gone.botOff ? { queueBotAt: null } : {}),
      botSince: since.sort((a, b) => b.getTime() - a.getTime())[0] ?? null,
      createdAt: gone.createdAt < stay.createdAt ? gone.createdAt : stay.createdAt,
      historyAnchor: stay.historyAnchor ?? gone.historyAnchor,
      // "nothing older" was said of half of the chat
      ...(asking ? {} : { historyState: 'idle' }),
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, stay.id));
  if (gone.botOff && !stay.botOff) await endRunForConversationOff(tx, stay.id);
  await history(
    tx,
    stay,
    actor,
    'join',
    j.loses && gone.ownerUserId ? { id: gone.ownerUserId, name: j.loses } : undefined,
  );
  await moved(tx, 'conversation', gone, stay.id);
  const [left] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.conversationId, gone.id))
    .limit(1);
  if (left) throw new Error('merge left messages behind');
  await tx.delete(conversations).where(eq(conversations.id, gone.id));
}

/** Old ids follow the record, also through a chain of merges (door 2). */
async function moved(
  tx: Tx,
  kind: 'contact' | 'conversation',
  old: { id: string; agencyId: string; companyId: string },
  newId: string,
) {
  await tx.update(mergedRecords).set({ newId }).where(eq(mergedRecords.newId, old.id));
  await tx
    .insert(mergedRecords)
    .values({ oldId: old.id, agencyId: old.agencyId, companyId: old.companyId, kind, newId });
}

/** Locks the pair in the order the inbox uses: conversations by id, then contacts by id. */
async function lockPair(tx: Tx, ids: string[]): Promise<Contact[]> {
  const lockConversations = () =>
    tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(inArray(conversations.contactId, ids))
      .orderBy(conversations.id)
      .for('update');
  await lockConversations();
  const rows = await tx
    .select()
    .from(contacts)
    .where(inArray(contacts.id, ids))
    .orderBy(contacts.id)
    .for('update');
  // one created between the two locks; no other can appear while the contacts are held
  await lockConversations();
  return rows;
}

export interface Merged extends ContactChanged {
  removedId: string;
  /** The other contact had deals: the board shows them under the kept one now. */
  dealsMoved: boolean;
  /** The removed contact's stored photo (61-crm-tools criterion 16). */
  removedPhoto: string | null;
  conversations: Changed[];
}

/** `POST /contacts/:id/merge` (criteria 1-13, 24, 25), in the caller's transaction. */
export async function mergeContacts(
  tx: Tx,
  actor: Actor,
  keepId: string,
  otherId: string,
  version: string,
): Promise<Merged> {
  const seen = await loadPair(tx, actor, keepId, otherId);
  const { agencyId, companyId } = seen.keep;
  // the lock of the import and of "New contact"
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${companyId}`}))`);
  // it writes deals in its own order, and so does the deletion of a deal field
  await lockDealFields(tx, companyId, 'save');
  const rows = await lockPair(tx, [keepId, otherId]);
  const keep = rows.find((r) => r.id === keepId);
  const other = rows.find((r) => r.id === otherId);
  if (!keep || !other) throw new InboxError(404, 'not_found');
  const plan = await planMerge(tx, keep, other);
  if (plan.refused) throw new InboxError(409, 'different_people');
  const shown = await describe(tx, keep, other, plan);
  if (shown.version !== version) throw new InboxError(409, 'contact_changed');

  const touched = new Set((await conversationsOf(tx, [keepId, otherId])).map((c) => c.id));
  for (const j of plan.joins) await joinConversations(tx, actor, j);
  await tx
    .update(conversations)
    .set({ contactId: keepId })
    .where(eq(conversations.contactId, otherId));
  const movedDeals = await tx
    .update(deals)
    .set({ contactId: keepId })
    .where(eq(deals.contactId, otherId))
    .returning({ id: deals.id });
  // 71-store-orders criteria 12, 18: an order that made the other contact did not make this one
  await tx
    .update(storeOrders)
    .set({
      contactId: keepId,
      contactVia: sql`case when ${storeOrders.contactVia} = 'created' then 'contact' else ${storeOrders.contactVia} end`,
    })
    .where(eq(storeOrders.contactId, otherId));
  await tx
    .update(privacyRequests)
    .set({ contactId: keepId })
    .where(eq(privacyRequests.contactId, otherId));
  await tx.execute(sql`
    insert into contact_tags (contact_id, tag_id, agency_id, company_id, created_by, created_at)
    select ${keepId}::uuid, tag_id, agency_id, company_id, created_by, created_at
    from contact_tags where contact_id = ${otherId}::uuid
    on conflict do nothing
  `);
  await tx.execute(sql`
    insert into tag_suggestion_contacts (suggestion_id, contact_id, agency_id, company_id, created_at)
    select suggestion_id, ${keepId}::uuid, agency_id, company_id, created_at
    from tag_suggestion_contacts where contact_id = ${otherId}::uuid
    on conflict do nothing
  `);
  await tx.execute(sql`
    insert into contact_distinct (contact_a, contact_b, agency_id, company_id, created_by, created_at)
    select least(x.id, ${keepId}::uuid), greatest(x.id, ${keepId}::uuid), agency_id, company_id, created_by, created_at
    from contact_distinct d,
      lateral (select case when d.contact_a = ${otherId}::uuid then d.contact_b else d.contact_a end as id) x
    where ${otherId}::uuid in (d.contact_a, d.contact_b) and x.id <> ${keepId}::uuid
    on conflict do nothing
  `);
  await moved(tx, 'contact', other, keepId);

  const [left] = await tx.execute<{ n: number }>(sql`
    select ((select count(*) from conversations where contact_id = ${otherId}::uuid)
      + (select count(*) from deals where contact_id = ${otherId}::uuid))::int as n
  `);
  if (left?.n !== 0) throw new Error('merge left rows behind');
  await tx.delete(contactWaIds).where(inArray(contactWaIds.contactId, [keepId, otherId]));
  await tx.delete(contacts).where(eq(contacts.id, otherId));
  await tx
    .update(contacts)
    .set({
      ...plan.set,
      botDisabled: keep.botDisabled || other.botDisabled,
      aiAutofillOff: keep.aiAutofillOff || other.aiAutofillOff,
      aiOff: keep.aiOff || other.aiOff,
      // an id WhatsApp showed on either side makes the pair's ids certain (61-crm-tools door 5)
      waIdAsked:
        [keep, other].some((c) => c.waIdAsked) &&
        [keep, other].every((c) => c.waIdAsked || (!c.jid && !c.lid)),
      // the kept photo stays and is asked again (61-crm-tools criterion 16)
      photoCheckedAt: null,
      createdAt: other.createdAt < keep.createdAt ? other.createdAt : keep.createdAt,
      updatedAt: new Date(),
    })
    .where(eq(contacts.id, keepId));
  for (const w of plan.waIds) {
    const row = { agencyId, companyId, contactId: keepId, ...w };
    const insert = tx.insert(contactWaIds).values(row);
    // an id WhatsApp showed for this person wins over one made from a typed phone
    await (w.seen
      ? insert.onConflictDoUpdate({
          target: [contactWaIds.companyId, contactWaIds.waId],
          set: { contactId: keepId, seen: true },
          setWhere: eq(contactWaIds.seen, false),
        })
      : insert.onConflictDoNothing());
  }
  if (keep.botDisabled !== other.botDisabled) await endRunsWhere(tx, { contactId: keepId });

  await audit(tx, actor, {
    agencyId,
    companyId,
    action: 'contact.merge',
    targetType: 'contact',
    targetId: keepId,
    detail: {
      name: shown.result.name,
      phone: shown.result.phone,
      other: { id: otherId, name: other.name, phone: other.phone },
      lost: plan.lost,
      conversations: plan.joins.map((j) => ({ from: j.gone.id, to: j.stay.id })),
    },
  });
  return {
    agencyId,
    companyId,
    contactId: keepId,
    removedId: otherId,
    dealsMoved: movedDeals.length > 0,
    removedPhoto: other.photoKey,
    conversations: [...touched].map((conversationId) => ({ agencyId, companyId, conversationId })),
  };
}

export type DuplicateReason = 'phone' | 'group' | 'name';

export interface DuplicatePair {
  a: { id: string; name: string | null; phone: string | null; onWhatsApp: boolean };
  b: DuplicatePair['a'];
  reason: DuplicateReason;
}

/** `phoneKey` in SQL. */
const keySql = (col: unknown) =>
  sql`case when ${col} ~ '^55[0-9]{2}9?[6-9][0-9]{7}$' then left(${col}, 4) || right(${col}, 8) else ${col} end`;

/** `GET /contacts/duplicates` (criterion 14): likely duplicates, the strongest reason first. */
export async function listDuplicates(
  tx: Tx,
  actor: Actor,
  companyId: string,
): Promise<{ items: DuplicatePair[]; more: boolean }> {
  assertCanManage(actor, companyId);
  const rows = await tx.execute<{ a: string; b: string; reason: DuplicateReason }>(sql`
    with c as (
      select id, jid, lid, ${foldSql(sql`btrim(name)`)} as name,
        ${keySql(sql`split_part(jid, '@', 1)`)} as jid_key,
        ${keySql(sql`coalesce(split_part(jid, '@', 1), phone)`)} as key
      from contacts where company_id = ${companyId}::uuid
    ),
    pairs as (
      select a.id as x, b.id as y, 1 as rank
      from c a join c b on b.key = a.key and b.id > a.id
      union all
      select a.id, b.id, 2
      from wa_group_participants p
        join c a on a.lid in (p.jid, p.alt_jid)
        join c b on b.key = ${keySql(sql`split_part(case when p.jid like '%@lid' then p.alt_jid else p.jid end, '@', 1)`)}
          and b.id <> a.id
      where p.company_id = ${companyId}::uuid and p.alt_jid is not null
      union all
      select a.id, b.id, 3
      from c a join c b on b.name = a.name and b.id <> a.id
      where a.lid is not null and a.jid is null and b.lid is null and b.key is not null
        and a.name like '% %'
    ),
    best as (
      select least(x, y) as a, greatest(x, y) as b, min(rank) as rank from pairs group by 1, 2
    )
    select best.a, best.b, (array['phone', 'group', 'name'])[best.rank] as reason
    from best join c a on a.id = best.a join c b on b.id = best.b
    where not exists (
        select 1 from contact_distinct d where d.contact_a = best.a and d.contact_b = best.b)
      -- none that a merge refuses (criterion 4)
      and not (a.jid_key is not null and b.jid_key is not null and a.jid_key <> b.jid_key)
      and not (a.lid is not null and b.lid is not null and a.lid <> b.lid
        and (a.jid_key is null or b.jid_key is null))
    order by best.rank, best.a, best.b
    limit ${DUPLICATES_LISTED + 1}
  `);
  const page = rows.slice(0, DUPLICATES_LISTED);
  const ids = [...new Set(page.flatMap((r) => [r.a, r.b]))];
  const found = ids.length ? await tx.select().from(contacts).where(inArray(contacts.id, ids)) : [];
  const view = (id: string): DuplicatePair['a'] => {
    const c = found.find((f) => f.id === id);
    return {
      id,
      name: c?.name ?? null,
      phone: c?.phone ?? null,
      onWhatsApp: !!(c?.jid || c?.lid),
    };
  };
  return {
    items: page.map((r) => ({ a: view(r.a), b: view(r.b), reason: r.reason })),
    more: rows.length > DUPLICATES_LISTED,
  };
}

/** "They aren't the same person" (criterion 16). */
export async function dismissDuplicate(
  tx: Tx,
  actor: Actor,
  idA: string,
  idB: string,
): Promise<ContactChanged> {
  const { keep, other } = await loadPair(tx, actor, idA, idB);
  const [a, b] = keep.id < other.id ? [keep, other] : [other, keep];
  const { agencyId, companyId } = keep;
  const added = await tx
    .insert(contactDistinct)
    .values({ contactA: a.id, contactB: b.id, agencyId, companyId, createdBy: actor.id })
    .onConflictDoNothing()
    .returning({ a: contactDistinct.contactA });
  if (added.length > 0) {
    await audit(tx, actor, {
      agencyId,
      companyId,
      action: 'contact.not_duplicate',
      targetType: 'contact',
      targetId: a.id,
      detail: { name: a.name, phone: a.phone, other: { id: b.id, name: b.name, phone: b.phone } },
    });
  }
  return { agencyId, companyId, contactId: a.id };
}
