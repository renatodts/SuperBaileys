import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { type Actor, InboxError } from './inbox.js';
import { auditLog, companies, contacts, conversations, users, waNumbers } from './schema.js';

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
  return {
    id: c.id,
    company: { id: c.companyId, name: companyName },
    name: c.name,
    phone: c.phone,
    onWhatsApp: !!(c.jid || c.lid),
    tags: tags.get(id) ?? [],
    fields: c.customFields as Record<string, unknown>,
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
