import { normaliseAnswer, shownText } from '@superbaileys/bot-engine';
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { customerName } from './contact-names.js';
import { photoVersion } from './contact-photo.js';
import {
  contactsCsv,
  decodeCsv,
  IMPORT_MAX_BYTES,
  mapColumns,
  parseCsv,
  plainCell,
  splitTags,
} from './contacts-csv.js';
import { getCurrency } from './currency.js';
import { isElsewhere, recordErasure } from './erasure.js';
import {
  type FieldType,
  type FieldValue,
  hasOptions,
  optionsOf,
  parseFieldValue,
  sameValue,
} from './field-values.js';
import { type Actor, InboxError } from './inbox.js';
import { dropTypedIds, movedTo } from './merged.js';
import { placeAfter } from './order.js';
import { jidDigits, normalizePhone, phoneKey, phoneVariants } from './phone.js';
import {
  aiAgents,
  auditLog,
  companies,
  contacts,
  contactTags,
  conversations,
  customFields,
  dealFields,
  deals,
  mergedRecords,
  pipelines,
  stages,
  tagMergeSuggestions,
  tags,
  users,
  waNumbers,
} from './schema.js';
import { dropLooseIds, idsAreLoose, lockConversations } from './start-conversation.js';
import { CONTROL_CHARS, escapeLike, fold } from './text.js';

export { CONTROL_CHARS, fold };

// CRM (08-crm, AD-028): every rule that decides what a user sees or may change lives here, so the
// tests reach it. Routes call these inside `withTenant` (RLS, AD-003, AD-018).

export const CONTACT_PAGE = 50;
export const NAME_MAX = 120;
export const AUDIT_VALUE_MAX = 200;

/** Accent and case folding done in Postgres, so filtering and ordering run in the tested layer. */
const FOLD_FROM = 'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ';
const FOLD_TO = 'aaaaaaeeeeiiiiooooouuuucnyy';
export const foldSql = (col: unknown) => sql`translate(lower(${col}), ${FOLD_FROM}, ${FOLD_TO})`;

/** Admin of the company or agency master (masters' `roleIn` is `admin`). PO Q1. */
export function canManageCrm(actor: Actor, companyId: string): boolean {
  return actor.roleIn(companyId) === 'admin';
}

export function assertCanManage(actor: Pick<Actor, 'roleIn'>, companyId: string): void {
  const role = actor.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

/** A member of the company (any role); 404 otherwise. */
export function assertMember(actor: Actor, companyId: string): void {
  if (!actor.roleIn(companyId)) throw new InboxError(404, 'not_found');
}

export const cut = (raw: unknown): unknown => {
  const v = Array.isArray(raw) ? shownText(raw) : raw;
  return typeof v === 'string' && v.length > AUDIT_VALUE_MAX ? v.slice(0, AUDIT_VALUE_MAX) : v;
};

export interface TagView {
  id: string;
  name: string;
  color: string;
}

export interface ContactItem {
  id: string;
  company: { id: string; name: string };
  name: string | null;
  phone: string | null;
  onWhatsApp: boolean;
  tags: TagView[];
}

export interface ContactChanged {
  agencyId: string;
  companyId: string;
  contactId: string;
  /** A stored photo nothing shows any more, to delete after the commit (61-crm-tools S4). */
  removedPhoto?: string | null;
}

async function tagsOf(tx: Tx, contactIds: string[]): Promise<Map<string, TagView[]>> {
  const out = new Map<string, TagView[]>();
  if (contactIds.length === 0) return out;
  const rows = await tx.execute<{
    contact_id: string;
    id: string;
    name: string;
    color: string;
  }>(sql`
    select ct.contact_id, t.id, t.name, t.color
    from contact_tags ct join tags t on t.id = ct.tag_id
    where ct.contact_id in (${sql.join(
      contactIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    order by ${foldSql(sql`t.name`)}, t.id
  `);
  for (const r of rows) {
    const list = out.get(r.contact_id) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    out.set(r.contact_id, list);
  }
  return out;
}

export interface ContactFilter {
  companyId?: string;
  q?: string;
  tagId?: string;
  /** Contacts an AI suggested this name for; the caller checks who may ask (64 criterion 8). */
  suggestionId?: string;
}

function contactFilter(input: ContactFilter) {
  const conds = [];
  if (input.companyId) conds.push(eq(contacts.companyId, input.companyId));
  const q = (input.q ?? '').trim();
  if (q) {
    const name = sql`${foldSql(contacts.name)} like ${`%${escapeLike(fold(q))}%`}`;
    const digits = q.replace(/\D/g, '');
    conds.push(
      digits.length >= 3 ? sql`(${name} or ${contacts.phone} like ${`%${digits}%`})` : name,
    );
  }
  if (input.tagId) {
    conds.push(
      sql`exists (select 1 from contact_tags ct where ct.contact_id = ${contacts.id} and ct.tag_id = ${input.tagId}::uuid)`,
    );
  }
  if (input.suggestionId) {
    conds.push(
      sql`exists (select 1 from tag_suggestion_contacts sc where sc.contact_id = ${contacts.id} and sc.suggestion_id = ${input.suggestionId}::uuid)`,
    );
  }
  return conds.length ? and(...conds) : undefined;
}

const contactOrder = () => [
  sql`(${contacts.name} is null or btrim(${contacts.name}) = '')`,
  foldSql(contacts.name),
  sql`${contacts.phone} nulls last`,
  asc(contacts.id),
];

/**
 * The contacts list (criteria 2-7, 21): name A-Z ignoring case and accents, unnamed last by phone,
 * ties by id; search on the name or, with 3+ digits, on the phone; optional company and tag.
 */
export async function listContacts(
  tx: Tx,
  input: ContactFilter & { page?: number },
): Promise<{ items: ContactItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
  const where = contactFilter(input);
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
  const rows = await tx
    .select({
      id: contacts.id,
      companyId: companies.id,
      companyName: companies.name,
      name: contacts.name,
      savedName: contacts.savedName,
      pushName: contacts.pushName,
      phone: contacts.phone,
      jid: contacts.jid,
      lid: contacts.lid,
    })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, contacts.companyId))
    .where(where)
    .orderBy(...contactOrder())
    .limit(CONTACT_PAGE)
    .offset((page - 1) * CONTACT_PAGE);
  const tags = await tagsOf(
    tx,
    rows.map((r) => r.id),
  );
  return {
    items: rows.map((r) => ({
      id: r.id,
      company: { id: r.companyId, name: r.companyName },
      name: r.name,
      customerName: customerName(r),
      phone: r.phone,
      onWhatsApp: !!(r.jid || r.lid),
      tags: tags.get(r.id) ?? [],
    })),
    total: count?.n ?? 0,
    page,
    pageSize: CONTACT_PAGE,
  };
}

export interface ContactConversation {
  id: string;
  number: { id: string; label: string };
  status: 'waiting' | 'open' | 'resolved';
  owner: { type: 'none' | 'user' | 'bot'; id: string | null; name: string | null };
  lastMessageAt: string;
  preview: string | null;
}

export async function loadContact(tx: Tx, id: string) {
  const [row] = await tx
    .select({ c: contacts, companyName: companies.name, companyAutofill: companies.aiAutofill })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, contacts.companyId))
    .where(eq(contacts.id, id));
  if (!row) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', id));
  return row;
}

/** The contact page (criteria 8, 28). */
export async function getContact(tx: Tx, id: string, actor: Actor) {
  const { c, companyName, companyAutofill } = await loadContact(tx, id);
  assertMember(actor, c.companyId);
  const owners = alias(users, 'owners');
  const convs = await tx
    .select({
      id: conversations.id,
      numberId: waNumbers.id,
      numberLabel: waNumbers.label,
      status: conversations.status,
      ownerType: conversations.ownerType,
      ownerUserId: conversations.ownerUserId,
      ownerName: owners.name,
      lastMessageAt: conversations.lastMessageAt,
      preview: conversations.lastMessagePreview,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .leftJoin(owners, eq(owners.id, conversations.ownerUserId))
    .where(eq(conversations.contactId, id))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id));
  const tags = await tagsOf(tx, [id]);
  const definitions = await listFields(tx, c.companyId);
  const loose = await idsAreLoose(tx, c);
  const canManage = canManageCrm(actor, c.companyId);
  const canDelete =
    canManage && (loose || (!c.jid && !c.lid && convs.length === 0)) && !(await hasDeals(tx, id));
  return {
    id: c.id,
    company: { id: c.companyId, name: companyName },
    name: c.name,
    /** The name a text to the customer may say (68-contact-names criterion 9). */
    customerName: customerName(c),
    phone: c.phone,
    onWhatsApp: !!(c.jid || c.lid),
    /** `store`: an order of the store made it (71-store-orders criterion 19). */
    source: c.source,
    /** Changes with the WhatsApp photo; null = none (61-crm-tools criterion 13). */
    photo: photoVersion(c),
    /** The phone is the number WhatsApp shows, so only its form can change (60 criterion 19). */
    phoneOfWhatsApp: jidDigits(c.jid) !== null && !loose,
    /** "Don't use bot" (11-bot criterion 30). */
    botDisabled: c.botDisabled,
    /** 34-ai-extra-tools criteria 8, 8a: the contact's own switch and the company's. */
    aiAutofillOff: c.aiAutofillOff,
    aiOff: c.aiOff,
    companyAiAutofill: companyAutofill,
    tags: tags.get(id) ?? [],
    fields: c.customFields as Record<string, unknown>,
    definitions,
    canManage,
    canDelete,
    /** More than the contact is stored of them, so only an erasure takes it all (93-privacy 1). */
    canErase: canManage && (!canDelete || (await isElsewhere(tx, c))),
    conversations: convs.map(
      (r): ContactConversation => ({
        id: r.id,
        number: { id: r.numberId, label: r.numberLabel },
        status: r.status,
        owner: {
          type: r.ownerType,
          id: r.ownerUserId,
          name: r.ownerType === 'bot' ? 'Bot' : r.ownerName,
        },
        lastMessageAt: r.lastMessageAt.toISOString(),
        preview: r.preview,
      }),
    ),
  };
}

/** Trimmed name of 1-120 characters, or null for an empty one (criterion 9). */
export function cleanName(raw: string | null): string | null {
  if (raw === null) return null;
  const name = raw.trim();
  if (name.length > NAME_MAX || CONTROL_CHARS.test(name)) {
    throw new InboxError(400, 'invalid_request');
  }
  return name === '' ? null : name;
}

export interface ContactPatch {
  name?: string | null;
  /** As typed; null or '' clears it (60-contact-merge criteria 17-22). */
  phone?: string | null;
  /** Field key -> new value; null or '' removes it (criterion 26). */
  fields?: Record<string, unknown>;
}

/** The phone to store on this contact (60-contact-merge criteria 17-20). */
async function newPhone(
  tx: Tx,
  c: typeof contacts.$inferSelect,
  raw: string | null,
): Promise<string | null> {
  if (!raw?.trim()) {
    if (c.jid || !c.lid) throw new InboxError(422, 'invalid_phone');
    return null;
  }
  const phone = normalizePhone(raw);
  if (!phone) throw new InboxError(422, 'invalid_phone');
  if (phone === c.phone) return phone;
  const own = jidDigits(c.jid);
  if (own && phoneKey(own) !== phoneKey(phone)) throw new InboxError(409, 'phone_of_whatsapp');
  const forms = phoneVariants(phone);
  const [hit] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.companyId, c.companyId),
        ne(contacts.id, c.id),
        or(
          inArray(contacts.phone, forms),
          inArray(
            contacts.jid,
            forms.map((f) => `${f}@s.whatsapp.net`),
          ),
        ),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id))
    .limit(1);
  if (hit) throw new InboxError(409, 'contact_exists', { contactId: hit.id });
  return phone;
}

/**
 * `PATCH /contacts/:id` (criteria 9, 12). Returns what changed, or null when nothing did (no audit
 * row, no realtime event).
 */
export async function updateContact(
  tx: Tx,
  id: string,
  actor: Actor,
  patch: ContactPatch,
): Promise<ContactChanged | null> {
  if (patch.phone !== undefined) {
    // the lock of the import, "New contact" and the merge, always before the row's
    const { c: before } = await loadContact(tx, id);
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`contacts:${before.companyId}`}))`,
    );
    await lockConversations(tx, id);
  }
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', id));
  assertMember(actor, c.companyId);
  const changes: { field: string; from: unknown; to: unknown }[] = [];
  const set: Partial<typeof contacts.$inferInsert> = {};
  let removedPhoto: string | null = null;
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name !== c.name) {
      set.name = name;
      changes.push({ field: 'Nome', from: cut(c.name), to: cut(name) });
    }
  }
  if (patch.phone !== undefined) {
    // a number mistyped before a conversation was started from it can still be corrected
    const loose = await idsAreLoose(tx, c);
    const phone = await newPhone(tx, loose ? { ...c, jid: null, lid: null } : c, patch.phone);
    if (phone !== c.phone) {
      if (loose && (!phone || phoneKey(phone) !== phoneKey(c.phone ?? ''))) {
        await dropLooseIds(tx, id);
        removedPhoto = c.photoKey;
      }
      set.phone = phone;
      changes.push({ field: 'Telefone', from: c.phone, to: phone });
      await dropTypedIds(tx, id, phone);
    }
  }
  if (patch.fields && Object.keys(patch.fields).length > 0) {
    const defs = await tx
      .select()
      .from(customFields)
      .where(eq(customFields.companyId, c.companyId));
    const next = { ...(c.customFields as Record<string, unknown>) };
    const currency = await getCurrency(tx);
    let fieldsChanged = false;
    for (const [key, raw] of Object.entries(patch.fields)) {
      const def = defs.find((d) => d.key === key);
      if (!def) throw new InboxError(422, 'invalid_field', { key });
      const before = next[key] ?? null;
      const parsed = parseFieldValue(toDef(def), raw, currency, before);
      if (!parsed.ok) throw new InboxError(422, 'invalid_field', { key, label: def.label });
      if (sameValue(before, parsed.value)) continue;
      if (parsed.value === null) delete next[key];
      else next[key] = parsed.value;
      changes.push({ field: def.label, from: cut(before), to: cut(parsed.value) });
      fieldsChanged = true;
    }
    if (fieldsChanged) set.customFields = next;
  }
  if (changes.length === 0) return null;
  await tx
    .update(contacts)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(contacts.id, id));
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'contact.update',
    targetType: 'contact',
    targetId: id,
    detail: { changes },
  });
  return { agencyId: c.agencyId, companyId: c.companyId, contactId: id, removedPhoto };
}

export interface ActivityItem {
  id: string;
  action: string;
  actorName: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

/** The contact's activity (criterion 30): its `audit_log` rows, newest first, 50 at a time. */
export async function contactActivity(
  tx: Tx,
  id: string,
  actor: Actor,
  before?: string,
): Promise<{ items: ActivityItem[]; nextCursor: string | null }> {
  const { c } = await loadContact(tx, id);
  assertMember(actor, c.companyId);
  // with the activity of the contacts merged into it (60-contact-merge criterion 10)
  const merged = await tx
    .select({ id: mergedRecords.oldId })
    .from(mergedRecords)
    .where(and(eq(mergedRecords.newId, id), eq(mergedRecords.kind, 'contact')));
  const ids = [id, ...merged.map((m) => m.id)];
  const conds = [eq(auditLog.targetType, 'contact'), inArray(auditLog.targetId, ids)];
  if (before) {
    conds.push(
      sql`(${auditLog.createdAt}, ${auditLog.id}) < (select a2.created_at, a2.id from audit_log a2 where a2.id = ${before}::uuid)`,
    );
  }
  const rows = await tx
    .select()
    .from(auditLog)
    .where(and(...conds))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(CONTACT_PAGE + 1);
  const page = rows.slice(0, CONTACT_PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map((a) => ({
      id: a.id,
      action: a.action,
      actorName: a.actorName,
      detail: a.detail as Record<string, unknown>,
      createdAt: a.createdAt.toISOString(),
    })),
    nextCursor: rows.length > CONTACT_PAGE && last ? last.id : null,
  };
}

// ------------------------------------------------------------------ tags (S2, criteria 14-21)

export const TAG_LIMIT = 100;
export const TAG_NAME_MAX = 40;
export const TAG_COLORS = [
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export interface TagDef extends TagView {
  companyId: string;
  contacts: number;
}

/** Trimmed tag name of 1-40 characters (criterion 15). */
export function cleanTagName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > TAG_NAME_MAX || CONTROL_CHARS.test(name)) {
    throw new InboxError(400, 'invalid_request');
  }
  return name;
}

function assertColor(color: string): TagColor {
  if (!(TAG_COLORS as readonly string[]).includes(color)) {
    throw new InboxError(400, 'invalid_request');
  }
  return color as TagColor;
}

/** Tags of one company, or of every company in scope; A-Z ignoring case and accents. */
export async function listTags(tx: Tx, companyId?: string): Promise<TagDef[]> {
  const rows = await tx.execute<{
    id: string;
    company_id: string;
    name: string;
    color: string;
    contacts: number;
  }>(sql`
    select t.id, t.company_id, t.name, t.color,
      (select count(*)::int from contact_tags ct where ct.tag_id = t.id) as contacts
    from tags t
    ${companyId ? sql`where t.company_id = ${companyId}::uuid` : sql``}
    order by ${foldSql(sql`t.name`)}, t.id
  `);
  return rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    name: r.name,
    color: r.color,
    contacts: r.contacts,
  }));
}

async function companyOf(tx: Tx, companyId: string) {
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

const isUnique = (err: unknown) =>
  (err as { code?: string })?.code === '23505' ||
  (err as { cause?: { code?: string } })?.cause?.code === '23505';

/** A savepoint, so a unique violation answers 409 without aborting the request's transaction. */
async function unique<T>(tx: Tx, code: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await tx.transaction(fn);
  } catch (err) {
    if (isUnique(err)) throw new InboxError(409, code);
    throw err;
  }
}

export async function createTag(
  tx: Tx,
  actor: Actor,
  input: { companyId: string; name: string; color: string },
): Promise<TagDef> {
  assertCanManage(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  const name = cleanTagName(input.name);
  const color = assertColor(input.color);
  // Serialise creations of one company so the limit holds under concurrency.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tags:${co.id}`}))`);
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(tags)
    .where(eq(tags.companyId, co.id));
  if ((n?.n ?? 0) >= TAG_LIMIT) throw new InboxError(422, 'limit_reached', { limit: 'tags' });
  const tag = await unique(tx, 'tag_exists', async (sp) => {
    const [t] = await sp
      .insert(tags)
      .values({ agencyId: co.agencyId, companyId: co.id, name, color })
      .returning();
    if (!t) throw new Error('tag insert returned nothing');
    return t;
  });
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'tag.create',
    targetType: 'tag',
    targetId: tag.id,
    detail: { name, color },
  });
  return { id: tag.id, companyId: co.id, name, color, contacts: 0 };
}

async function loadTag(tx: Tx, id: string) {
  const [t] = await tx.select().from(tags).where(eq(tags.id, id)).for('update');
  if (!t) throw new InboxError(404, 'not_found');
  return t;
}

/** Rename or recolour (criterion 16); returns the company it touched, or null when unchanged. */
export async function updateTag(
  tx: Tx,
  id: string,
  actor: Actor,
  patch: { name?: string; color?: string },
): Promise<{ agencyId: string; companyId: string } | null> {
  const t = await loadTag(tx, id);
  assertCanManage(actor, t.companyId);
  const set: { name?: string; color?: string } = {};
  if (patch.name !== undefined) {
    const name = cleanTagName(patch.name);
    if (name !== t.name) set.name = name;
  }
  if (patch.color !== undefined) {
    const color = assertColor(patch.color);
    if (color !== t.color) set.color = color;
  }
  if (Object.keys(set).length === 0) return null;
  await unique(tx, 'tag_exists', (sp) => sp.update(tags).set(set).where(eq(tags.id, id)));
  if (set.name) {
    // it is compared again under its new name, also with tags it was kept apart from (64, 12)
    await tx
      .delete(tagMergeSuggestions)
      .where(or(eq(tagMergeSuggestions.tagA, id), eq(tagMergeSuggestions.tagB, id)));
  }
  await audit(tx, actor, {
    agencyId: t.agencyId,
    companyId: t.companyId,
    action: 'tag.update',
    targetType: 'tag',
    targetId: id,
    detail: { from: { name: t.name, color: t.color }, to: set },
  });
  return { agencyId: t.agencyId, companyId: t.companyId };
}

/**
 * Every agent of the company, by id, before a pick is taken out of them. All of them, not only those
 * that have the pick: one saved with it in the meantime would be locked out of order.
 */
async function lockAgents(tx: Tx, companyId: string) {
  await tx
    .select({ id: aiAgents.id })
    .from(aiAgents)
    .where(eq(aiAgents.companyId, companyId))
    .orderBy(asc(aiAgents.id))
    .for('update');
}

/** Takes a deleted field key or tag id out of every AI agent's CRM picks (18-ai-tools 13a). */
async function dropFromAgentCrm(
  tx: Tx,
  companyId: string,
  list: 'fields' | 'tags' | 'dealFields',
  v: string,
) {
  await tx.execute(sql`
    update ai_agents
    set crm = jsonb_set(crm, ${`{${list}}`}::text[], coalesce(
      (select jsonb_agg(e) from jsonb_array_elements(crm -> ${list}::text) e
        where e <> to_jsonb(${v}::text)), '[]'::jsonb))
    where company_id = ${companyId}::uuid and crm -> ${list}::text ? ${v}::text
  `);
}

/** Deletes the tag and its links; the contacts stay (criterion 17). */
export async function deleteTag(
  tx: Tx,
  id: string,
  actor: Actor,
): Promise<{ agencyId: string; companyId: string }> {
  const [seen] = await tx.select().from(tags).where(eq(tags.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertCanManage(actor, seen.companyId);
  // the agents before the tag, in the order `mergeTags` takes them: the tag is locked only after
  await lockAgents(tx, seen.companyId);
  const t = await loadTag(tx, id);
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(contactTags)
    .where(eq(contactTags.tagId, id));
  await tx.delete(tags).where(eq(tags.id, id));
  await dropFromAgentCrm(tx, t.companyId, 'tags', id);
  await audit(tx, actor, {
    agencyId: t.agencyId,
    companyId: t.companyId,
    action: 'tag.delete',
    targetType: 'tag',
    targetId: id,
    detail: { name: t.name, contacts: n?.n ?? 0 },
  });
  return { agencyId: t.agencyId, companyId: t.companyId };
}

/**
 * Puts a tag on a contact or takes it off (criteria 18-20). A tag of another company answers 404;
 * adding twice or removing an absent one changes nothing (null).
 */
export async function setContactTag(
  tx: Tx,
  contactId: string,
  tagId: string,
  actor: Actor,
  on: boolean,
): Promise<ContactChanged | null> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.companyId);
  const [t] = await tx.select().from(tags).where(eq(tags.id, tagId));
  if (!t || t.companyId !== c.companyId) throw new InboxError(404, 'not_found');
  let changed: boolean;
  if (on) {
    const rows = await tx
      .insert(contactTags)
      .values({
        contactId,
        tagId,
        agencyId: c.agencyId,
        companyId: c.companyId,
        createdBy: actor.id,
      })
      .onConflictDoNothing()
      .returning({ tagId: contactTags.tagId });
    changed = rows.length > 0;
  } else {
    const rows = await tx
      .delete(contactTags)
      .where(and(eq(contactTags.contactId, contactId), eq(contactTags.tagId, tagId)))
      .returning({ tagId: contactTags.tagId });
    changed = rows.length > 0;
  }
  if (!changed) return null;
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: on ? 'contact.tag_add' : 'contact.tag_remove',
    targetType: 'contact',
    targetId: contactId,
    detail: { tag: t.name },
  });
  return { agencyId: c.agencyId, companyId: c.companyId, contactId };
}

// ------------------------------------------------------------------ custom fields (S3, 22-27a)

export const FIELD_LIMIT = 50;
export const FIELD_LABEL_MAX = 40;
export const FIELD_OPTIONS_MAX = 50;
export const FIELD_OPTION_MAX = 60;
export const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * Whose fields: a contact's or a deal's (63-sales-pipelines criterion 12). Two tables with the same
 * columns, so the second is typed as the first and the rules below are written once.
 */
export type FieldOwner = 'contact' | 'deal';
const FIELD_TABLES = {
  contact: { defs: customFields, holders: sql`contacts`, audit: 'custom_field' },
  deal: {
    defs: dealFields as unknown as typeof customFields,
    holders: sql`deals`,
    audit: 'deal_field',
  },
} as const;

export interface FieldDef {
  id: string;
  companyId: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  position: number;
  /** How many contacts or deals hold a value. */
  uses: number;
  /** Same number, under the name the panel of the previous release reads. */
  contacts: number;
  /** A deal's field: also in the form of a new deal (84-new-deal-form criterion 14). */
  showOnCreate?: boolean;
}

function cleanLabel(raw: string): string {
  const label = raw.trim().replace(/\s+/g, ' ');
  if (label.length < 1 || label.length > FIELD_LABEL_MAX || CONTROL_CHARS.test(label)) {
    throw new InboxError(400, 'invalid_request');
  }
  return label;
}

function cleanOptions(type: FieldType, raw: string[] | undefined): string[] {
  if (!hasOptions(type)) {
    if (raw && raw.length > 0) throw new InboxError(400, 'invalid_request');
    return [];
  }
  const options = (raw ?? []).map((o) => o.trim().replace(/\s+/g, ' '));
  if (options.some((o) => CONTROL_CHARS.test(o))) throw new InboxError(400, 'invalid_request');
  if (options.length < 1 || options.length > FIELD_OPTIONS_MAX) {
    throw new InboxError(400, 'invalid_request');
  }
  const seen = new Set<string>();
  for (const o of options) {
    if (o.length < 1 || o.length > FIELD_OPTION_MAX || seen.has(fold(o))) {
      throw new InboxError(400, 'invalid_request');
    }
    seen.add(fold(o));
  }
  return options;
}

export const toDef = (
  f: typeof customFields.$inferSelect & { showOnCreate?: boolean },
  uses = 0,
): FieldDef => ({
  id: f.id,
  companyId: f.companyId,
  key: f.key,
  label: f.label,
  type: f.type,
  options: optionsOf(f),
  position: f.position,
  uses,
  contacts: uses,
  ...(f.showOnCreate === undefined ? {} : { showOnCreate: f.showOnCreate }),
});

/** Fields of one company (or every company in scope) in position order, with how many hold one. */
export async function listFields(
  tx: Tx,
  companyId?: string,
  on: FieldOwner = 'contact',
): Promise<FieldDef[]> {
  const { defs, holders } = FIELD_TABLES[on];
  const rows = await tx
    .select({
      f: defs,
      uses: sql<number>`(select count(*)::int from ${holders} k where k.company_id = ${defs.companyId} and k.custom_fields ? ${defs.key})`,
    })
    .from(defs)
    .where(companyId ? eq(defs.companyId, companyId) : undefined)
    .orderBy(asc(defs.companyId), asc(defs.position), asc(defs.id));
  return rows.map((r) => toDef(r.f, r.uses));
}

export async function createField(
  tx: Tx,
  actor: Actor,
  input: {
    companyId: string;
    key: string;
    label: string;
    type: FieldType;
    options?: string[] | undefined;
    showOnCreate?: boolean | undefined;
  },
  on: FieldOwner = 'contact',
): Promise<FieldDef> {
  const { defs, audit: entity } = FIELD_TABLES[on];
  assertCanManage(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  if (!FIELD_KEY.test(input.key)) throw new InboxError(400, 'invalid_request');
  const label = cleanLabel(input.label);
  const options = cleanOptions(input.type, input.options);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`${on === 'deal' ? 'deal-fields' : 'fields'}:${co.id}`}))`,
  );
  const [n] = await tx
    .select({
      n: sql<number>`count(*)::int`,
      max: sql<number>`coalesce(max(${defs.position}), -1)::int`,
    })
    .from(defs)
    .where(eq(defs.companyId, co.id));
  if ((n?.n ?? 0) >= FIELD_LIMIT) throw new InboxError(422, 'limit_reached', { limit: 'fields' });
  const f = await unique(tx, 'field_exists', async (sp) => {
    const [row] = await sp
      .insert(defs)
      .values({
        agencyId: co.agencyId,
        companyId: co.id,
        key: input.key,
        label,
        type: input.type,
        options,
        position: (n?.max ?? -1) + 1,
        ...(on === 'deal' ? { showOnCreate: input.showOnCreate ?? true } : {}),
      })
      .returning();
    if (!row) throw new Error('field insert returned nothing');
    return row;
  });
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: `${entity}.create`,
    targetType: entity,
    targetId: f.id,
    detail: { key: f.key, label, type: f.type },
  });
  return toDef(f);
}

async function loadField(tx: Tx, id: string, on: FieldOwner) {
  const { defs } = FIELD_TABLES[on];
  const [f] = await tx.select().from(defs).where(eq(defs.id, id)).for('update');
  if (!f) throw new InboxError(404, 'not_found');
  return f;
}

/** Label, options and order (criteria 23, 24); key and type never change. */
export async function updateField(
  tx: Tx,
  id: string,
  actor: Actor,
  patch: {
    label?: string;
    options?: string[];
    move?: 'up' | 'down';
    after?: string | null;
    showOnCreate?: boolean;
  },
  on: FieldOwner = 'contact',
): Promise<{ agencyId: string; companyId: string } | null> {
  const { defs, audit: entity } = FIELD_TABLES[on];
  if (patch.move !== undefined && patch.after !== undefined)
    throw new InboxError(400, 'invalid_request');
  const f = await loadField(tx, id, on);
  assertCanManage(actor, f.companyId);
  const set: Partial<typeof customFields.$inferInsert> & { showOnCreate?: boolean } = {};
  if (on === 'deal' && patch.showOnCreate !== undefined) {
    if (patch.showOnCreate !== toDef(f).showOnCreate) set.showOnCreate = patch.showOnCreate;
  }
  if (patch.label !== undefined) {
    const label = cleanLabel(patch.label);
    if (label !== f.label) set.label = label;
  }
  if (patch.options !== undefined) {
    const options = cleanOptions(f.type, patch.options);
    if (JSON.stringify(options) !== JSON.stringify(f.options)) set.options = options;
  }
  let moved = false;
  let afterKey: string | null | undefined;
  if (patch.after !== undefined) {
    // 41-base-components criterion 10 (AD-057): place right after a sibling, in the locked order
    const siblings = await tx
      .select()
      .from(defs)
      .where(eq(defs.companyId, f.companyId))
      .orderBy(asc(defs.position), asc(defs.id))
      .for('update');
    const order = placeAfter(
      siblings.map((s) => s.id),
      id,
      patch.after,
    );
    if (order) {
      for (const [pos, fid] of order.entries()) {
        if (siblings.find((s) => s.id === fid)?.position !== pos)
          await tx.update(defs).set({ position: pos }).where(eq(defs.id, fid));
      }
      afterKey =
        patch.after === null ? null : (siblings.find((s) => s.id === patch.after)?.key ?? null);
      moved = true;
    }
  }
  if (patch.move) {
    const siblings = await tx
      .select()
      .from(defs)
      .where(eq(defs.companyId, f.companyId))
      .orderBy(asc(defs.position), asc(defs.id))
      .for('update');
    const i = siblings.findIndex((s) => s.id === id);
    const j = patch.move === 'up' ? i - 1 : i + 1;
    const other = siblings[j];
    if (other) {
      // Renumber the whole list in its new order, so equal positions never tie.
      const order = siblings.map((s) => s.id);
      [order[i], order[j]] = [order[j] as string, order[i] as string];
      for (const [pos, fid] of order.entries()) {
        await tx.update(defs).set({ position: pos }).where(eq(defs.id, fid));
      }
      moved = true;
    }
  }
  if (Object.keys(set).length === 0 && !moved) return null;
  if (Object.keys(set).length > 0) {
    await tx.update(defs).set(set).where(eq(defs.id, id));
  }
  await audit(tx, actor, {
    agencyId: f.agencyId,
    companyId: f.companyId,
    action: `${entity}.update`,
    targetType: entity,
    targetId: id,
    detail: {
      key: f.key,
      ...set,
      ...(moved && patch.move ? { move: patch.move } : {}),
      ...(afterKey !== undefined ? { after: afterKey } : {}),
    },
  });
  return { agencyId: f.agencyId, companyId: f.companyId };
}

const dealFieldsKey = (companyId: string) => sql`hashtext(${`deal-field-values:${companyId}`})`;

/**
 * The save lock below for a bot, which already holds the conversation and the contact: it never waits
 * in line, so it can't close a circle with a person's save. False after a second of trying.
 */
export async function tryDealFieldsLock(tx: Tx, companyId: string): Promise<boolean> {
  for (let round = 0; round < 10; round++) {
    const [r] = await tx.execute<{ ok: boolean }>(
      sql`select pg_try_advisory_xact_lock_shared(${dealFieldsKey(companyId)}) as ok`,
    );
    if (r?.ok) return true;
    await tx.execute(sql`select pg_sleep(0.1)`);
  }
  return false;
}

/**
 * Every save of a deal's fields holds this company lock shared and a deletion holds it alone, so no
 * save leaves a value of a field that is gone (63-sales-pipelines criterion 14). Taken before any row.
 */
export async function lockDealFields(tx: Tx, companyId: string, mode: 'save' | 'delete') {
  const key = dealFieldsKey(companyId);
  await tx.execute(
    mode === 'save'
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

/**
 * Then the company's funnels, which every change of their stages locks first, and its stages: a card
 * move locks one before it renumbers its deals.
 */
async function lockForDealFieldDelete(tx: Tx, id: string, actor: Actor) {
  const [seen] = await tx
    .select({ companyId: dealFields.companyId })
    .from(dealFields)
    .where(eq(dealFields.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertCanManage(actor, seen.companyId);
  await lockDealFields(tx, seen.companyId, 'delete');
  await tx
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(eq(pipelines.companyId, seen.companyId))
    .orderBy(asc(pipelines.id))
    .for('update');
  await tx
    .select({ id: stages.id })
    .from(stages)
    .where(eq(stages.companyId, seen.companyId))
    .orderBy(asc(stages.id))
    .for('update');
}

/** Deletes the definition and its values on every contact (or deal) of the company (criterion 25). */
export async function deleteField(
  tx: Tx,
  id: string,
  actor: Actor,
  on: FieldOwner = 'contact',
): Promise<{ agencyId: string; companyId: string }> {
  const { defs, holders, audit: entity } = FIELD_TABLES[on];
  if (on === 'deal') await lockForDealFieldDelete(tx, id, actor);
  const f = await loadField(tx, id, on);
  assertCanManage(actor, f.companyId);
  const cleared = await tx.execute(sql`
    update ${holders} set custom_fields = custom_fields - ${f.key}::text
    where company_id = ${f.companyId}::uuid and custom_fields ? ${f.key}
    returning id
  `);
  await tx.delete(defs).where(eq(defs.id, id));
  // a field recreated later with the same key is not picked for the AI again (review 2)
  await lockAgents(tx, f.companyId);
  await dropFromAgentCrm(tx, f.companyId, on === 'deal' ? 'dealFields' : 'fields', f.key);
  await audit(tx, actor, {
    agencyId: f.agencyId,
    companyId: f.companyId,
    action: `${entity}.delete`,
    targetType: entity,
    targetId: id,
    detail: { key: f.key, label: f.label, [on === 'deal' ? 'deals' : 'contacts']: cleared.length },
  });
  return { agencyId: f.agencyId, companyId: f.companyId };
}

// ------------------------------------------------------------------ import and new (S5, 32-46, 50-51)

/** A row left out: `code` and what it names are what the panel shows (65-i18n-web criterion 10). */
export interface SkippedRow {
  line: number;
  reason: string;
  code: 'phone' | 'repeated' | 'field' | 'tag';
  /** The earlier line of a repeated phone. */
  first?: number;
  field?: string;
}
export interface ImportReport {
  rows: number;
  created: number;
  updated: number;
  skipped: SkippedRow[];
  skippedCount: number;
  unknownColumns: string[];
  newTags: string[];
  company: { id: string; name: string };
}

export const SKIPPED_LISTED = 100;
export const EXPORT_MAX_ROWS = 50_000;

/**
 * The company's contacts as a CSV the import reads back, with the list's search, tag and order
 * (61-crm-tools criteria 8-11). The audit row says how many left, never what was searched.
 */
export async function exportContacts(
  tx: Tx,
  actor: Actor,
  input: {
    companyId: string;
    q?: string | undefined;
    tagId?: string | undefined;
    suggestionId?: string | undefined;
  },
): Promise<string> {
  assertCanManage(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  const filter: ContactFilter = {
    companyId: co.id,
    ...(input.q?.trim() ? { q: input.q } : {}),
    ...(input.tagId ? { tagId: input.tagId } : {}),
    ...(input.suggestionId ? { suggestionId: input.suggestionId } : {}),
  };
  const rows = await tx
    .select({
      name: contacts.name,
      phone: contacts.phone,
      fields: contacts.customFields,
      tags: sql<string[]>`coalesce((
        select jsonb_agg(t.name order by ${foldSql(sql`t.name`)}, t.id)
        from contact_tags ct join tags t on t.id = ct.tag_id
        where ct.contact_id = contacts.id
      ), '[]'::jsonb)`,
    })
    .from(contacts)
    .where(contactFilter(filter))
    .orderBy(...contactOrder())
    .limit(EXPORT_MAX_ROWS + 1);
  if (rows.length > EXPORT_MAX_ROWS) {
    throw new InboxError(422, 'too_many_rows', { max: EXPORT_MAX_ROWS });
  }
  const defs = await tx
    .select({ key: customFields.key, label: customFields.label })
    .from(customFields)
    .where(eq(customFields.companyId, co.id))
    .orderBy(asc(customFields.position), asc(customFields.id));
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'contacts.export',
    targetType: 'company',
    targetId: co.id,
    detail: {
      count: rows.length,
      search: !!filter.q,
      tag: !!(filter.tagId || filter.suggestionId),
    },
  });
  return contactsCsv(
    rows.map((r) => ({ ...r, fields: r.fields as Record<string, unknown> })),
    defs,
  );
}

/** Company contacts by phone and jid digits, each under its Brazilian variants too. */
async function phoneIndex(tx: Tx, companyId: string) {
  const rows = await tx
    .select({
      id: contacts.id,
      name: contacts.name,
      phone: contacts.phone,
      jid: contacts.jid,
      customFields: contacts.customFields,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(eq(contacts.companyId, companyId))
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  const byPhone = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    for (const p of [r.phone, jidDigits(r.jid)]) {
      if (!p) continue;
      for (const v of phoneVariants(p)) if (!byPhone.has(v)) byPhone.set(v, r);
    }
  }
  return byPhone;
}

function findByPhone<T>(index: Map<string, T>, phone: string): T | undefined {
  for (const v of phoneVariants(phone)) {
    const hit = index.get(v);
    if (hit) return hit;
  }
  return undefined;
}

interface PlannedRow {
  line: number;
  phone: string;
  name: string | null;
  tags: string[];
  fields: Record<string, FieldValue>;
  existing: { id: string; name: string | null; customFields: unknown } | undefined;
}

/**
 * The CSV import (criteria 32-42). The dry run and the confirmed run share every step up to the
 * writes, so they give the same counts; the confirmed run writes in the caller's transaction.
 * Never sends or queues anything (criterion 40) and never stores the file (criterion 42a).
 */
export async function importContacts(
  tx: Tx,
  actor: Actor,
  input: { companyId: string; file: Uint8Array; fileName?: string; dryRun: boolean },
): Promise<ImportReport> {
  assertCanManage(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  const [coRow] = await tx
    .select({ name: companies.name })
    .from(companies)
    .where(eq(companies.id, co.id));
  if (input.file.byteLength > IMPORT_MAX_BYTES) throw new InboxError(413, 'too_large');
  const { header, rows, tooMany } = parseCsv(decodeCsv(input.file));
  if (tooMany) throw new InboxError(422, 'too_many_rows');
  if (header.length === 0 || rows.length === 0) {
    throw new InboxError(400, 'invalid_csv', { reason: 'empty' });
  }
  // One import (or new contact) per company at a time, so dedupe sees every earlier write.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${co.id}`}))`);
  const defs = (await tx.select().from(customFields).where(eq(customFields.companyId, co.id))).map(
    (f) => toDef(f),
  );
  const currency = await getCurrency(tx);
  const cols = mapColumns(header, defs);
  if (cols.phones.length === 0) {
    throw new InboxError(400, 'invalid_csv', { reason: 'no_phone_column' });
  }
  const index = await phoneIndex(tx, co.id);
  // Same lock as "New tag", so the 100-tag limit holds against both (criterion 38).
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tags:${co.id}`}))`);
  const existingTags = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.companyId, co.id));
  const tagByFold = new Map(existingTags.map((t) => [fold(t.name), t]));
  const newTags = new Map<string, string>();

  const skipped: SkippedRow[] = [];
  const seen = new Map<string, number>();
  const planned: PlannedRow[] = [];
  for (const row of rows) {
    const cell = (col: number | null | undefined) =>
      col === null || col === undefined ? '' : plainCell((row.cells[col] ?? '').trim());
    let phone: string | null = null;
    for (const col of cols.phones) {
      phone = normalizePhone(cell(col));
      if (phone) break;
    }
    if (!phone) {
      skipped.push({ line: row.line, reason: 'telefone inválido', code: 'phone' });
      continue;
    }
    const dup = phoneVariants(phone)
      .map((v) => seen.get(v))
      .find((l) => l !== undefined);
    if (dup !== undefined) {
      skipped.push({
        line: row.line,
        reason: `telefone repetido (linha ${dup})`,
        code: 'repeated',
        first: dup,
      });
      continue;
    }
    const existing = findByPhone(index, phone);
    const held = (existing?.customFields ?? {}) as Record<string, unknown>;
    const fields: Record<string, FieldValue> = {};
    let badField: string | null = null;
    for (const [key, col] of cols.fields) {
      const raw = cell(col);
      if (!raw) continue;
      const def = defs.find((d) => d.key === key) as FieldDef;
      // a spreadsheet that opened the file writes a date as DD/MM/AAAA
      const text = def.type === 'date' ? normaliseAnswer(raw) : raw;
      const parsed = parseFieldValue(def, text, currency, held[key]);
      if (!parsed.ok) {
        badField = def.label;
        break;
      }
      if (parsed.value !== null) fields[key] = parsed.value;
    }
    if (badField !== null) {
      skipped.push({
        line: row.line,
        reason: `valor inválido em ${badField}`,
        code: 'field',
        field: badField,
      });
      continue;
    }
    const rowTags: string[] = [];
    for (const t of splitTags(cell(cols.tags))) {
      if (!rowTags.some((x) => fold(x) === fold(t))) rowTags.push(t);
    }
    if (rowTags.some((t) => t.length > TAG_NAME_MAX)) {
      skipped.push({ line: row.line, reason: 'etiqueta com mais de 40 caracteres', code: 'tag' });
      continue;
    }
    for (const t of rowTags) {
      const f = fold(t);
      if (!tagByFold.has(f) && !newTags.has(f)) newTags.set(f, t);
    }
    let name = cell(cols.name) || null;
    if (name && name.length > NAME_MAX) name = name.slice(0, NAME_MAX).trim();
    seen.set(phone, row.line);
    planned.push({ line: row.line, phone, name, tags: rowTags, fields, existing });
  }
  if (newTags.size > 0 && existingTags.length + newTags.size > TAG_LIMIT) {
    throw new InboxError(422, 'limit_reached', { limit: 'tags' });
  }
  const report: ImportReport = {
    rows: rows.length,
    created: planned.filter((p) => !p.existing).length,
    updated: planned.filter((p) => p.existing).length,
    skipped: skipped.slice(0, SKIPPED_LISTED),
    skippedCount: skipped.length,
    unknownColumns: cols.unknown,
    newTags: [...newTags.values()],
    company: { id: co.id, name: coRow?.name ?? '' },
  };
  if (input.dryRun) return report;

  // ---- writes, all in the caller's transaction (criterion 39)
  for (const name of newTags.values()) {
    const [t] = await tx
      .insert(tags)
      .values({ agencyId: co.agencyId, companyId: co.id, name, color: 'gray' })
      .returning({ id: tags.id, name: tags.name });
    if (t) tagByFold.set(fold(name), t);
  }
  const now = new Date();
  const links: (typeof contactTags.$inferInsert)[] = [];
  const audits: (typeof auditLog.$inferInsert)[] = [];
  const auditRow = (contactId: string, created: boolean): typeof auditLog.$inferInsert => ({
    agencyId: co.agencyId,
    companyId: co.id,
    actorUserId: actor.id,
    actorName: actor.name,
    action: 'contact.import',
    targetType: 'contact',
    targetId: contactId,
    detail: { created },
  });
  const linkRows = (contactId: string, names: string[]) => {
    for (const n of names) {
      const t = tagByFold.get(fold(n));
      if (t) {
        links.push({
          contactId,
          tagId: t.id,
          agencyId: co.agencyId,
          companyId: co.id,
          createdBy: actor.id,
        });
      }
    }
  };
  const fresh = planned.filter((p) => !p.existing);
  for (let i = 0; i < fresh.length; i += 500) {
    const chunk = fresh.slice(i, i + 500);
    const ids = await tx
      .insert(contacts)
      .values(
        chunk.map((p) => ({
          agencyId: co.agencyId,
          companyId: co.id,
          name: p.name,
          phone: p.phone,
          customFields: p.fields,
        })),
      )
      .returning({ id: contacts.id });
    chunk.forEach((p, j) => {
      const id = ids[j]?.id;
      if (!id) throw new Error('contact insert returned fewer rows');
      linkRows(id, p.tags);
      audits.push(auditRow(id, true));
    });
  }
  for (const p of planned) {
    if (!p.existing) continue;
    // Re-read under a row lock: an edit an attendant saved since the plan was made stays
    // (criterion 36, review finding 1).
    const [fresh] = await tx
      .select({ name: contacts.name, customFields: contacts.customFields })
      .from(contacts)
      .where(eq(contacts.id, p.existing.id))
      .for('update');
    if (!fresh) continue;
    const set: Partial<typeof contacts.$inferInsert> = { updatedAt: now };
    if (!fresh.name && p.name) set.name = p.name;
    if (Object.keys(p.fields).length > 0) {
      set.customFields = { ...(fresh.customFields as object), ...p.fields };
    }
    await tx.update(contacts).set(set).where(eq(contacts.id, p.existing.id));
    linkRows(p.existing.id, p.tags);
    audits.push(auditRow(p.existing.id, false));
  }
  for (let i = 0; i < links.length; i += 1000) {
    await tx
      .insert(contactTags)
      .values(links.slice(i, i + 1000))
      .onConflictDoNothing();
  }
  for (let i = 0; i < audits.length; i += 1000) {
    await tx.insert(auditLog).values(audits.slice(i, i + 1000));
  }
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'contacts.import',
    targetType: 'company',
    targetId: co.id,
    detail: {
      fileName: (input.fileName ?? '').slice(0, 200),
      rows: report.rows,
      created: report.created,
      updated: report.updated,
      skipped: report.skippedCount,
      newTags: report.newTags.length,
    },
  });
  return report;
}

/** "New contact" (criteria 43, 43a, 44): any member; dedupes in the chosen company only. */
export async function createContact(
  tx: Tx,
  actor: Actor,
  input: { companyId: string; name: string; phone: string },
): Promise<ContactChanged> {
  assertMember(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new InboxError(422, 'invalid_phone');
  const name = cleanName(input.name);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${co.id}`}))`);
  const hit = findByPhone(await phoneIndex(tx, co.id), phone);
  if (hit) throw new InboxError(409, 'contact_exists', { contactId: hit.id });
  const [c] = await tx
    .insert(contacts)
    .values({ agencyId: co.agencyId, companyId: co.id, name, phone })
    .returning({ id: contacts.id });
  if (!c) throw new Error('contact insert returned nothing');
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'contact.create',
    targetType: 'contact',
    targetId: c.id,
    detail: {},
  });
  return { agencyId: co.agencyId, companyId: co.id, contactId: c.id };
}

/** Whether "Delete contact" applies: never on WhatsApp and no conversation (criteria 50, 51). */
async function hasHistory(tx: Tx, c: typeof contacts.$inferSelect): Promise<boolean> {
  if (c.jid || c.lid) return true;
  const [conv] = await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.contactId, c.id))
    .limit(1);
  return !!conv;
}

/** A contact with a deal is never deleted (09-sales criterion 34). */
async function hasDeals(tx: Tx, contactId: string): Promise<boolean> {
  const [d] = await tx
    .select({ id: deals.id })
    .from(deals)
    .where(eq(deals.contactId, contactId))
    .limit(1);
  return !!d;
}

export async function deleteContact(tx: Tx, id: string, actor: Actor): Promise<ContactChanged> {
  const { c: before } = await loadContact(tx, id);
  assertCanManage(actor, before.companyId);
  // no conversation is started meanwhile, and a message being written is waited for
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${before.companyId}`}))`);
  await lockConversations(tx, id);
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  assertCanManage(actor, c.companyId);
  if (!(await idsAreLoose(tx, c)) && (await hasHistory(tx, c)))
    throw new InboxError(409, 'contact_has_history');
  if (await hasDeals(tx, c.id)) throw new InboxError(409, 'contact_has_deals');
  const old = await tx
    .select({ id: mergedRecords.oldId, kind: mergedRecords.kind })
    .from(mergedRecords)
    .where(eq(mergedRecords.newId, id));
  await tx.delete(mergedRecords).where(eq(mergedRecords.newId, id));
  // only the empty conversations of a contact nobody talked to are left here
  const empty = await tx
    .delete(conversations)
    .where(eq(conversations.contactId, id))
    .returning({ id: conversations.id });
  await tx.delete(contacts).where(eq(contacts.id, id));
  // the log keeps that somebody was deleted, not who (93-privacy criterion 9, AD-113)
  await recordErasure(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    kind: 'delete',
    counts: {},
    contactIds: [id, ...old.map((o) => o.id)],
    conversationIds: empty.map((v) => v.id),
    phones: c.phone ? phoneVariants(c.phone) : [],
    // by their ids and phone only: nobody asked for older deals named after them to be looked for
    names: [],
  });
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.companyId,
    action: 'contact.delete',
    targetType: 'contact',
    targetId: id,
    detail: { erased: true },
  });
  return { agencyId: c.agencyId, companyId: c.companyId, contactId: id, removedPhoto: c.photoKey };
}
