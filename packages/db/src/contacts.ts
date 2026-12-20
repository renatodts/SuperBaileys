import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { type Actor, InboxError } from './inbox.js';
import {
  auditLog,
  companies,
  contacts,
  contactTags,
  conversations,
  customFields,
  tags,
  users,
  waNumbers,
} from './schema.js';

// CRM (08-crm, AD-028): every rule that decides what a user sees or may change lives here, so the
// tests reach it. Routes call these inside `withTenant` (RLS, AD-003, AD-018).

export const CONTACT_PAGE = 50;
export const NAME_MAX = 120;
export const AUDIT_VALUE_MAX = 200;

/** Accent and case folding done in Postgres, so filtering and ordering run in the tested layer. */
const FOLD_FROM = 'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ';
const FOLD_TO = 'aaaaaaeeeeiiiiooooouuuucnyy';
export const foldSql = (col: unknown) => sql`translate(lower(${col}), ${FOLD_FROM}, ${FOLD_TO})`;

/** The same folding in TypeScript (CSV headers, tag names). */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Admin of the company or agency master (masters' `roleIn` is `admin`). PO Q1. */
export function canManageCrm(actor: Actor, companyId: string): boolean {
  return actor.roleIn(companyId) === 'admin';
}

export function assertCanManage(actor: Actor, companyId: string): void {
  const role = actor.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

/** A member of the company (any role); 404 otherwise. */
export function assertMember(actor: Actor, companyId: string): void {
  if (!actor.roleIn(companyId)) throw new InboxError(404, 'not_found');
}

export const cut = (v: unknown): unknown =>
  typeof v === 'string' && v.length > AUDIT_VALUE_MAX ? v.slice(0, AUDIT_VALUE_MAX) : v;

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

/**
 * The contacts list (criteria 2-7, 21): name A-Z ignoring case and accents, unnamed last by phone,
 * ties by id; search on the name or, with 3+ digits, on the phone; optional company and tag.
 */
export async function listContacts(
  tx: Tx,
  input: { companyId?: string; q?: string; tagId?: string; page?: number },
): Promise<{ items: ContactItem[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, Math.floor(input.page ?? 1));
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
  const where = conds.length ? and(...conds) : undefined;
  const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(contacts).where(where);
  const rows = await tx
    .select({
      id: contacts.id,
      companyId: companies.id,
      companyName: companies.name,
      name: contacts.name,
      phone: contacts.phone,
      jid: contacts.jid,
      lid: contacts.lid,
    })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, contacts.companyId))
    .where(where)
    .orderBy(
      sql`(${contacts.name} is null or btrim(${contacts.name}) = '')`,
      foldSql(contacts.name),
      sql`${contacts.phone} nulls last`,
      asc(contacts.id),
    )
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
      phone: r.phone,
      onWhatsApp: !!(r.jid || r.lid),
      tags: tags.get(r.id) ?? [],
    })),
    total: count?.n ?? 0,
    page,
    pageSize: CONTACT_PAGE,
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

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
    .select({ c: contacts, companyName: companies.name })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, contacts.companyId))
    .where(eq(contacts.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}

/** The contact page (criteria 8, 28). */
export async function getContact(tx: Tx, id: string, actor: Actor) {
  const { c, companyName } = await loadContact(tx, id);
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
  return {
    id: c.id,
    company: { id: c.companyId, name: companyName },
    name: c.name,
    phone: c.phone,
    onWhatsApp: !!(c.jid || c.lid),
    tags: tags.get(id) ?? [],
    fields: c.customFields as Record<string, unknown>,
    definitions,
    canManage: canManageCrm(actor, c.companyId),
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
  if (name.length > NAME_MAX) throw new InboxError(400, 'invalid_request');
  return name === '' ? null : name;
}

export interface ContactPatch {
  name?: string | null;
  /** Field key -> new value; null or '' removes it (criterion 26). */
  fields?: Record<string, unknown>;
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
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  assertMember(actor, c.companyId);
  const changes: { field: string; from: unknown; to: unknown }[] = [];
  const set: Partial<typeof contacts.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name !== c.name) {
      set.name = name;
      changes.push({ field: 'Nome', from: cut(c.name), to: cut(name) });
    }
  }
  if (patch.fields && Object.keys(patch.fields).length > 0) {
    const defs = await tx
      .select()
      .from(customFields)
      .where(eq(customFields.companyId, c.companyId));
    const next = { ...(c.customFields as Record<string, unknown>) };
    let fieldsChanged = false;
    for (const [key, raw] of Object.entries(patch.fields)) {
      const def = defs.find((d) => d.key === key);
      if (!def) throw new InboxError(422, 'invalid_field', { key });
      const parsed = parseFieldValue(toDef(def), raw);
      if (!parsed.ok) throw new InboxError(422, 'invalid_field', { key, label: def.label });
      const before = next[key] ?? null;
      if (before === parsed.value) continue;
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
  return { agencyId: c.agencyId, companyId: c.companyId, contactId: id };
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
  const conds = [eq(auditLog.targetType, 'contact'), eq(auditLog.targetId, id)];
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
  if (name.length < 1 || name.length > TAG_NAME_MAX) throw new InboxError(400, 'invalid_request');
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

/** Deletes the tag and its links; the contacts stay (criterion 17). */
export async function deleteTag(
  tx: Tx,
  id: string,
  actor: Actor,
): Promise<{ agencyId: string; companyId: string }> {
  const t = await loadTag(tx, id);
  assertCanManage(actor, t.companyId);
  const [n] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(contactTags)
    .where(eq(contactTags.tagId, id));
  await tx.delete(tags).where(eq(tags.id, id));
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
export const FIELD_TEXT_MAX = 500;
export const FIELD_OPTIONS_MAX = 50;
export const FIELD_OPTION_MAX = 60;
export const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;
export type FieldType = 'text' | 'number' | 'date' | 'select';

export interface FieldDef {
  id: string;
  companyId: string;
  key: string;
  label: string;
  type: FieldType;
  options: string[];
  position: number;
  contacts: number;
}

function cleanLabel(raw: string): string {
  const label = raw.trim().replace(/\s+/g, ' ');
  if (label.length < 1 || label.length > FIELD_LABEL_MAX) {
    throw new InboxError(400, 'invalid_request');
  }
  return label;
}

function cleanOptions(type: FieldType, raw: string[] | undefined): string[] {
  if (type !== 'select') {
    if (raw && raw.length > 0) throw new InboxError(400, 'invalid_request');
    return [];
  }
  const options = (raw ?? []).map((o) => o.trim().replace(/\s+/g, ' '));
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

const isRealDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
};

/**
 * A field value as stored (criterion 26): text trimmed <= 500, number from `.` or `,` decimals
 * (no thousands separators), a real `YYYY-MM-DD` date, a list option; null or '' removes it.
 * Throws `invalid` for anything else.
 */
export function parseFieldValue(
  def: Pick<FieldDef, 'type' | 'options'>,
  raw: unknown,
): { ok: true; value: string | number | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === 'number') {
    return def.type === 'number' && Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false };
  }
  if (typeof raw !== 'string') return { ok: false };
  const v = raw.trim();
  if (v === '') return { ok: true, value: null };
  switch (def.type) {
    case 'text':
      return v.length <= FIELD_TEXT_MAX ? { ok: true, value: v } : { ok: false };
    case 'number': {
      if (!/^-?\d{1,15}([.,]\d{1,10})?$/.test(v)) return { ok: false };
      return { ok: true, value: Number(v.replace(',', '.')) };
    }
    case 'date':
      return isRealDate(v) ? { ok: true, value: v } : { ok: false };
    case 'select':
      return def.options.includes(v) ? { ok: true, value: v } : { ok: false };
  }
}

const toDef = (f: typeof customFields.$inferSelect, contactsCount = 0): FieldDef => ({
  id: f.id,
  companyId: f.companyId,
  key: f.key,
  label: f.label,
  type: f.type,
  options: Array.isArray(f.options) ? (f.options as string[]) : [],
  position: f.position,
  contacts: contactsCount,
});

/** Fields of one company (or every company in scope) in position order, with how many hold one. */
export async function listFields(tx: Tx, companyId?: string): Promise<FieldDef[]> {
  const rows = await tx
    .select({
      f: customFields,
      contacts: sql<number>`(select count(*)::int from contacts k where k.company_id = ${customFields.companyId} and k.custom_fields ? ${customFields.key})`,
    })
    .from(customFields)
    .where(companyId ? eq(customFields.companyId, companyId) : undefined)
    .orderBy(asc(customFields.companyId), asc(customFields.position), asc(customFields.id));
  return rows.map((r) => toDef(r.f, r.contacts));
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
  },
): Promise<FieldDef> {
  assertCanManage(actor, input.companyId);
  const co = await companyOf(tx, input.companyId);
  if (!FIELD_KEY.test(input.key)) throw new InboxError(400, 'invalid_request');
  const label = cleanLabel(input.label);
  const options = cleanOptions(input.type, input.options);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`fields:${co.id}`}))`);
  const [n] = await tx
    .select({
      n: sql<number>`count(*)::int`,
      max: sql<number>`coalesce(max(${customFields.position}), -1)::int`,
    })
    .from(customFields)
    .where(eq(customFields.companyId, co.id));
  if ((n?.n ?? 0) >= FIELD_LIMIT) throw new InboxError(422, 'limit_reached', { limit: 'fields' });
  const f = await unique(tx, 'field_exists', async (sp) => {
    const [row] = await sp
      .insert(customFields)
      .values({
        agencyId: co.agencyId,
        companyId: co.id,
        key: input.key,
        label,
        type: input.type,
        options,
        position: (n?.max ?? -1) + 1,
      })
      .returning();
    if (!row) throw new Error('field insert returned nothing');
    return row;
  });
  await audit(tx, actor, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'custom_field.create',
    targetType: 'custom_field',
    targetId: f.id,
    detail: { key: f.key, label, type: f.type },
  });
  return toDef(f);
}

async function loadField(tx: Tx, id: string) {
  const [f] = await tx.select().from(customFields).where(eq(customFields.id, id)).for('update');
  if (!f) throw new InboxError(404, 'not_found');
  return f;
}

/** Label, options and order (criteria 23, 24); key and type never change. */
export async function updateField(
  tx: Tx,
  id: string,
  actor: Actor,
  patch: { label?: string; options?: string[]; move?: 'up' | 'down' },
): Promise<{ agencyId: string; companyId: string } | null> {
  const f = await loadField(tx, id);
  assertCanManage(actor, f.companyId);
  const set: Partial<typeof customFields.$inferInsert> = {};
  if (patch.label !== undefined) {
    const label = cleanLabel(patch.label);
    if (label !== f.label) set.label = label;
  }
  if (patch.options !== undefined) {
    const options = cleanOptions(f.type, patch.options);
    if (JSON.stringify(options) !== JSON.stringify(f.options)) set.options = options;
  }
  let moved = false;
  if (patch.move) {
    const siblings = await tx
      .select()
      .from(customFields)
      .where(eq(customFields.companyId, f.companyId))
      .orderBy(asc(customFields.position), asc(customFields.id))
      .for('update');
    const i = siblings.findIndex((s) => s.id === id);
    const j = patch.move === 'up' ? i - 1 : i + 1;
    const other = siblings[j];
    if (other) {
      // Renumber the whole list in its new order, so equal positions never tie.
      const order = siblings.map((s) => s.id);
      [order[i], order[j]] = [order[j] as string, order[i] as string];
      for (const [pos, fid] of order.entries()) {
        await tx.update(customFields).set({ position: pos }).where(eq(customFields.id, fid));
      }
      moved = true;
    }
  }
  if (Object.keys(set).length === 0 && !moved) return null;
  if (Object.keys(set).length > 0) {
    await tx.update(customFields).set(set).where(eq(customFields.id, id));
  }
  await audit(tx, actor, {
    agencyId: f.agencyId,
    companyId: f.companyId,
    action: 'custom_field.update',
    targetType: 'custom_field',
    targetId: id,
    detail: { key: f.key, ...set, ...(moved ? { move: patch.move } : {}) },
  });
  return { agencyId: f.agencyId, companyId: f.companyId };
}

/** Deletes the definition and its values on every contact of the company (criterion 25). */
export async function deleteField(
  tx: Tx,
  id: string,
  actor: Actor,
): Promise<{ agencyId: string; companyId: string }> {
  const f = await loadField(tx, id);
  assertCanManage(actor, f.companyId);
  const cleared = await tx
    .update(contacts)
    .set({ customFields: sql`${contacts.customFields} - ${f.key}::text` })
    .where(and(eq(contacts.companyId, f.companyId), sql`${contacts.customFields} ? ${f.key}`))
    .returning({ id: contacts.id });
  await tx.delete(customFields).where(eq(customFields.id, id));
  await audit(tx, actor, {
    agencyId: f.agencyId,
    companyId: f.companyId,
    action: 'custom_field.delete',
    targetType: 'custom_field',
    targetId: id,
    detail: { key: f.key, label: f.label, contacts: cleared.length },
  });
  return { agencyId: f.agencyId, companyId: f.companyId };
}
