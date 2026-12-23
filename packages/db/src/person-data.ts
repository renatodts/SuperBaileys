import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { inGroupsOf, loadPerson, ordersOf, whoIs, wroteInGroup } from './erasure.js';
import type { Actor, InboxTenant } from './inbox.js';
import { withoutMentions } from './person-keys.js';
import { companyPrivacy, fulfil, type PrivacyLaw, recipientsOf } from './privacy-requests.js';
import {
  companies,
  contactTags,
  conversations,
  customFields,
  dealFields,
  dealItems,
  deals,
  messages,
  pipelines,
  privacyRequests,
  stages,
  storeOrders,
  tags,
  waGroups,
  waNumbers,
} from './schema.js';
import { unsigned } from './signature.js';

// The copy of what is stored of a person, to hand to them (93-privacy S4, door 7). It reaches the same places as
// the erasure (`erasure.ts`). Colleagues appear as "team"; nobody else of a group, and no id of ours or of
// WhatsApp's keys, is in it. The api reads it in pages and streams it: nothing of it is stored.

export const PERSON_FORMAT = 'superbaileys-person/v1';
/** Above this the other files are listed and left out (criterion 16). */
export const PERSON_FILES_MAX_BYTES = 2 * 1024 ** 3;
export const PERSON_PAGE = 1000;

/** Who asks, and what the pages are read from. Holds the ids of a moment: what is written later is not in it. */
export interface PersonPlan extends InboxTenant {
  contactId: string;
  waIds: string[];
  /** Everything but the messages, as it goes in the file. */
  head: Record<string, unknown>;
  messageIds: string[];
  photoKey: string | null;
}

export interface PersonFile {
  key: string;
  /** Its path in the ZIP. */
  path: string;
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** The fields with the names the company gave them; one that was deleted keeps no value to show. */
const labelled = (defs: { key: string; label: string }[], values: unknown) =>
  defs.flatMap((d) => {
    const value = (values as Record<string, unknown>)[d.key];
    return value === undefined || value === null || value === '' ? [] : [{ field: d.label, value }];
  });

/** Checks the right to a copy (the same as erasing, criterion 16) and registers it. */
export async function claimPersonData(tx: Tx, actor: Actor, contactId: string): Promise<void> {
  const c = await loadPerson(tx, actor, contactId);
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'contact.data_export',
    targetType: 'contact',
    targetId: c.id,
    detail: { name: c.name, phone: c.phone },
  });
}

/** The copy was handed over whole (criterion 20); false when the contact is gone meanwhile. */
export async function personDataDone(tx: Tx, actor: Actor, contactId: string): Promise<void> {
  await fulfil(tx, actor, await loadPerson(tx, actor, contactId, true), 'copy');
}

export async function planPersonData(tx: Tx, actor: Actor, contactId: string): Promise<PersonPlan> {
  const c = await loadPerson(tx, actor, contactId);
  const p = await whoIs(tx, c);
  const { companyId } = c;
  const [company] = await tx
    .select({ name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId));
  const { details } = await companyPrivacy(tx, actor, companyId);
  const defs = await tx
    .select()
    .from(customFields)
    .where(eq(customFields.companyId, companyId))
    .orderBy(asc(customFields.position));
  const tagged = await tx
    .select({ name: tags.name })
    .from(contactTags)
    .innerJoin(tags, eq(tags.id, contactTags.tagId))
    .where(eq(contactTags.contactId, c.id))
    .orderBy(asc(tags.name));
  const chats = await tx
    .select({ v: conversations, number: waNumbers.label })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .where(eq(conversations.contactId, c.id))
    .orderBy(asc(conversations.createdAt), asc(conversations.id));
  const orders = await tx
    .select()
    .from(storeOrders)
    .where(ordersOf(p))
    .orderBy(asc(storeOrders.orderedAt), asc(storeOrders.id));
  const asked = await tx
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.contactId, c.id))
    .orderBy(asc(privacyRequests.receivedOn), asc(privacyRequests.id));
  const own = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    // an event is the panel's own note of who did what
    .where(and(eq(conversations.contactId, c.id), sql`${messages.kind} <> 'event'`))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const inGroups = p.waIds.length
    ? await tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(inGroupsOf(companyId), wroteInGroup(p.waIds)))
        .orderBy(asc(messages.createdAt), asc(messages.id))
    : [];
  return {
    agencyId: c.agencyId,
    companyId,
    contactId: c.id,
    waIds: p.waIds,
    photoKey: c.photoKey,
    messageIds: [...own, ...inGroups].map((m) => m.id),
    head: {
      format: PERSON_FORMAT,
      exportedAt: new Date().toISOString(),
      company: {
        name: details.controller || (company?.name ?? ''),
        contact: details.contactEmail || null,
        law: details.law satisfies PrivacyLaw,
      },
      contact: {
        name: c.name,
        phone: c.phone,
        otherNames: p.names.filter((n) => n !== c.name?.trim()),
        whatsappIds: p.waIds,
        since: iso(c.createdAt),
        fromStore: c.source === 'store',
        fields: labelled(defs, c.customFields),
        tags: tagged.map((t) => t.name),
      },
      conversations: chats.map(({ v, number }) => ({
        id: v.id,
        number,
        since: iso(v.createdAt),
        lastMessageAt: iso(v.lastMessageAt),
      })),
      deals: await dealsOf(tx, companyId, c.id),
      orders: orders.map((o) => ({
        number: o.number,
        status: o.status,
        orderedAt: iso(o.orderedAt),
        ...(o.data as Record<string, unknown>),
      })),
      requests: asked.map((r) => ({
        kind: r.kind,
        receivedOn: r.receivedOn,
        dueOn: r.dueOn,
        outcome: r.outcome,
        closedAt: iso(r.closedAt),
      })),
      receivedBy: await recipientsOf(tx, companyId),
    },
  };
}

async function dealsOf(tx: Tx, companyId: string, contactId: string) {
  const defs = await tx
    .select()
    .from(dealFields)
    .where(eq(dealFields.companyId, companyId))
    .orderBy(asc(dealFields.position));
  const rows = await tx
    .select({ d: deals, stage: stages.name, pipeline: pipelines.name })
    .from(deals)
    .innerJoin(stages, eq(stages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .where(eq(deals.contactId, contactId))
    .orderBy(asc(deals.createdAt), asc(deals.id));
  const items = rows.length
    ? await tx
        .select()
        .from(dealItems)
        .where(
          inArray(
            dealItems.dealId,
            rows.map((r) => r.d.id),
          ),
        )
        .orderBy(asc(dealItems.position))
    : [];
  return rows.map(({ d, stage, pipeline }) => ({
    title: d.title,
    status: d.status,
    pipeline,
    stage,
    valueCents: d.valueCents,
    discountCents: d.discountCents,
    shippingCents: d.shippingCents,
    receivedCents: d.receivedCents,
    lostReason: d.lostReason,
    expectedCloseOn: d.expectedCloseOn,
    createdAt: iso(d.createdAt),
    closedAt: iso(d.closedAt),
    fields: labelled(defs, d.customFields),
    products: items
      .filter((i) => i.dealId === d.id)
      .map((i) => ({
        name: i.name,
        variant: i.variant,
        quantity: i.quantity,
        priceCents: i.priceCents,
      })),
  }));
}

const FROM = {
  contact: 'person',
  user: 'team',
  phone: 'team',
  bot: 'bot',
  system: 'system',
} as const;

interface Stored {
  sender?: unknown;
  caption?: unknown;
  signature?: unknown;
  special?: unknown;
  votes?: unknown;
  transcript?: { text?: unknown };
  media?: { key?: unknown; mimetype?: unknown; fileName?: unknown };
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'video/mp4': 'mp4',
  'application/pdf': 'pdf',
};

/** A name any system opens, that never leaves the folder. */
function fileName(n: number, kind: string, media: NonNullable<Stored['media']>): string {
  const type = typeof media.mimetype === 'string' ? (media.mimetype.split(';')[0] ?? '') : '';
  const given =
    typeof media.fileName === 'string'
      ? media.fileName
          .replace(/[^\p{L}\p{N}._ -]/gu, '_')
          .replace(/^\.+/, '')
          .slice(-80)
      : '';
  const name = given || `${kind}.${EXTENSIONS[type] ?? 'bin'}`;
  return `files/${String(n).padStart(5, '0')}-${name}`;
}

/** The messages from `offset`, as they go in the file, and the files they have. */
export async function personMessages(
  tx: Tx,
  plan: PersonPlan,
  offset: number,
): Promise<{ items: Record<string, unknown>[]; files: PersonFile[] }> {
  const ids = plan.messageIds.slice(offset, offset + PERSON_PAGE);
  if (ids.length === 0) return { items: [], files: [] };
  const rows = await tx
    .select({ m: messages, group: waGroups.subject, contactId: conversations.contactId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .leftJoin(waGroups, eq(waGroups.id, conversations.groupId))
    .where(
      and(
        sql`${messages.id} = any(${sql.param(ids)}::uuid[])`,
        // one that left them meanwhile is another person's
        or(eq(conversations.contactId, plan.contactId), wroteInGroup(plan.waIds)),
      ),
    );
  const byId = new Map(rows.map((r) => [r.m.id, r]));
  const files: PersonFile[] = [];
  const items = ids.flatMap((id, i) => {
    const row = byId.get(id);
    if (!row) return [];
    const { m } = row;
    const p = m.payload as Stored;
    const inGroup = row.contactId === null;
    // in a group, the number of anybody else is theirs, not this person's
    const text = (v: unknown) =>
      typeof v !== 'string' || !v ? null : inGroup ? onlyOwn(v, plan.waIds) : v;
    let file: string | null = null;
    if (typeof p.media?.key === 'string') {
      file = fileName(offset + i + 1, m.kind, p.media);
      files.push({ key: p.media.key, path: file });
    }
    return [
      {
        at: iso(m.waTimestamp ?? m.createdAt),
        ...(inGroup ? { group: row.group } : { conversation: m.conversationId }),
        from: m.direction === 'in' ? 'person' : FROM[m.authorType as keyof typeof FROM],
        kind: m.direction === 'internal' ? 'note' : m.kind,
        text: text(unsigned(p.signature, m.text ?? '')),
        ...(p.caption ? { caption: text(p.caption) } : {}),
        ...(p.special ? { details: p.special } : {}),
        ...(typeof p.transcript?.text === 'string' ? { transcript: p.transcript.text } : {}),
        ...(file ? { file } : {}),
        ...(m.editedAt ? { editedAt: iso(m.editedAt) } : {}),
        ...(m.deletedAt ? { deletedAt: iso(m.deletedAt) } : {}),
      },
    ];
  });
  return { items, files };
}

function onlyOwn(text: string, waIds: string[]): string {
  const own = new Set(waIds.map((v) => v.split('@')[0]));
  const others = [...text.matchAll(/@(\d+)/g)].flatMap((m) =>
    m[1] && !own.has(m[1]) ? [`${m[1]}@`] : [],
  );
  return withoutMentions(text, new Set(others));
}
