import { and, asc, count, eq, ne, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertCanManage, assertMember, CONTROL_CHARS } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { companies, quickReplies } from './schema.js';

// Saved answers of a company (57-inbox-replies S1): admins write them, every member inserts them
// in the message box with `/`.

export const QUICK_REPLIES_PER_COMPANY = 200;
export const QUICK_REPLY_TEXT_MAX = 4096;
const SHORTCUT_RE = /^[\p{L}\p{N}_-]{1,30}$/u;

export interface QuickReply {
  id: string;
  companyId: string;
  shortcut: string;
  text: string;
}

const bad = () => new InboxError(400, 'invalid_quick_reply');

/** A shortcut as stored: no leading `/`, lower case, letters, digits, `-` and `_` (criterion 1). */
export function cleanShortcut(raw: string): string {
  const v = raw.trim().replace(/^\//, '').normalize('NFC').toLocaleLowerCase('pt-BR');
  if (!SHORTCUT_RE.test(v)) throw bad();
  return v;
}

function cleanText(raw: string): string {
  const v = raw.replace(/\r\n/g, '\n').trim();
  if (v.length < 1 || v.length > QUICK_REPLY_TEXT_MAX || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

const view = (r: typeof quickReplies.$inferSelect): QuickReply => ({
  id: r.id,
  companyId: r.companyId,
  shortcut: r.shortcut,
  text: r.text,
});

/** `GET /quick-replies` (criterion 3): every member of the company. */
export async function listQuickReplies(
  tx: Tx,
  actor: Actor,
  companyId: string,
): Promise<QuickReply[]> {
  assertMember(actor, companyId);
  const rows = await tx
    .select()
    .from(quickReplies)
    .where(eq(quickReplies.companyId, companyId))
    .orderBy(asc(quickReplies.shortcut), asc(quickReplies.id));
  return rows.map(view);
}

async function assertFree(tx: Tx, companyId: string, shortcut: string, except?: string) {
  const [taken] = await tx
    .select({ id: quickReplies.id })
    .from(quickReplies)
    .where(
      and(
        eq(quickReplies.companyId, companyId),
        sql`lower(${quickReplies.shortcut}) = ${shortcut}`,
        ...(except ? [ne(quickReplies.id, except)] : []),
      ),
    );
  if (taken) throw new InboxError(409, 'name_taken');
}

/** Locks the company, so the limit and the name check hold for writers at the same moment. */
async function lockCompany(tx: Tx, companyId: string) {
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

export async function createQuickReply(
  tx: Tx,
  actor: Actor,
  input: { companyId: string; shortcut: string; text: string },
): Promise<QuickReply> {
  assertCanManage(actor, input.companyId);
  const shortcut = cleanShortcut(input.shortcut);
  const text = cleanText(input.text);
  const co = await lockCompany(tx, input.companyId);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(quickReplies)
    .where(eq(quickReplies.companyId, co.id));
  if (Number(n) >= QUICK_REPLIES_PER_COMPANY) throw new InboxError(409, 'limit_reached');
  await assertFree(tx, co.id, shortcut);
  const [row] = await tx
    .insert(quickReplies)
    .values({ agencyId: co.agencyId, companyId: co.id, shortcut, text })
    .returning();
  if (!row) throw new Error('quick reply not stored');
  await auditReply(tx, actor, row, 'quick_reply.created');
  return view(row);
}

async function ownReply(tx: Tx, actor: Actor, id: string) {
  const [row] = await tx.select().from(quickReplies).where(eq(quickReplies.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  assertCanManage(actor, row.companyId);
  return row;
}

export async function updateQuickReply(
  tx: Tx,
  actor: Actor,
  id: string,
  patch: { shortcut?: string | undefined; text?: string | undefined },
): Promise<QuickReply> {
  const row = await ownReply(tx, actor, id);
  const shortcut = patch.shortcut === undefined ? row.shortcut : cleanShortcut(patch.shortcut);
  const text = patch.text === undefined ? row.text : cleanText(patch.text);
  if (shortcut === row.shortcut && text === row.text) return view(row);
  if (shortcut !== row.shortcut) {
    await lockCompany(tx, row.companyId);
    await assertFree(tx, row.companyId, shortcut, id);
  }
  const [saved] = await tx
    .update(quickReplies)
    .set({ shortcut, text, updatedAt: new Date() })
    .where(eq(quickReplies.id, id))
    .returning();
  if (!saved) throw new InboxError(404, 'not_found');
  await auditReply(tx, actor, saved, 'quick_reply.updated');
  return view(saved);
}

export async function deleteQuickReply(tx: Tx, actor: Actor, id: string): Promise<void> {
  const row = await ownReply(tx, actor, id);
  await tx.delete(quickReplies).where(eq(quickReplies.id, id));
  await auditReply(tx, actor, row, 'quick_reply.deleted');
}

/** One audit row per write, with the shortcut and never the text (criterion 4). */
async function auditReply(
  tx: Tx,
  actor: Actor,
  row: { id: string; agencyId: string; companyId: string; shortcut: string },
  action: string,
) {
  await audit(tx, actor, {
    agencyId: row.agencyId,
    companyId: row.companyId,
    action,
    targetType: 'quick_reply',
    targetId: row.id,
    detail: { shortcut: row.shortcut },
  });
}
