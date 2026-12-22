import { eq, inArray } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { contacts, conversations, users, waGroups, waNumbers } from './schema.js';

// Who is viewing a conversation and whether the customer is typing (57-inbox-replies S3, S4).

export interface ViewingTarget {
  agencyId: string;
  companyId: string;
  /** The chat to watch for typing; null when the number or the conversation has none (21). */
  watch: { numberId: string; jids: string[] } | null;
}

/** The conversation as the heartbeat needs it; 404 when the actor cannot see it (criterion 17). */
export async function viewingTarget(tx: Tx, id: string, actor: Actor): Promise<ViewingTarget> {
  const [row] = await tx
    .select({
      agencyId: conversations.agencyId,
      companyId: conversations.companyId,
      groupId: conversations.groupId,
      numberId: waNumbers.id,
      showTyping: waNumbers.showTyping,
      status: waNumbers.status,
      jid: contacts.jid,
      lid: contacts.lid,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(eq(conversations.id, id));
  if (!row || !actor.roleIn(row.companyId)) throw new InboxError(404, 'not_found');
  const jids = [row.jid, row.lid].filter((j): j is string => !!j);
  const watchable = row.showTyping && row.status === 'connected' && !row.groupId && jids.length > 0;
  return {
    agencyId: row.agencyId,
    companyId: row.companyId,
    watch: watchable ? { numberId: row.numberId, jids } : null,
  };
}

/** Where an attendant's own "typing…" goes (AD-078), or null when it should not go at all. */
export interface TypingTarget {
  agencyId: string;
  companyId: string;
  numberId: string;
  to: string;
}

/**
 * The attendant typing in the message box (AD-078, Renato 2026-12-21): the customer sees
 * "typing…" only from somebody who could answer now: never while the bot or another person owns
 * the conversation, a resolved one, or a number that is not connected. 404 when the actor
 * cannot see it.
 */
export async function typingTarget(
  tx: Tx,
  id: string,
  actor: Actor,
  /** `paused` only takes back a "typing…" already out: allowed whoever owns the chat now. */
  state: 'composing' | 'paused' = 'composing',
): Promise<TypingTarget | null> {
  const [row] = await tx
    .select({
      agencyId: conversations.agencyId,
      companyId: conversations.companyId,
      status: conversations.status,
      ownerType: conversations.ownerType,
      ownerUserId: conversations.ownerUserId,
      numberId: waNumbers.id,
      numberStatus: waNumbers.status,
      jid: contacts.jid,
      lid: contacts.lid,
      groupJid: waGroups.jid,
    })
    .from(conversations)
    .innerJoin(waNumbers, eq(waNumbers.id, conversations.waNumberId))
    .leftJoin(contacts, eq(contacts.id, conversations.contactId))
    .leftJoin(waGroups, eq(waGroups.id, conversations.groupId))
    .where(eq(conversations.id, id));
  if (!row || !actor.roleIn(row.companyId)) throw new InboxError(404, 'not_found');
  if (row.numberStatus !== 'connected') return null;
  if (state === 'composing') {
    if (row.status === 'resolved' || row.ownerType === 'bot') return null;
    if (row.ownerType === 'user' && row.ownerUserId !== actor.id) return null;
  }
  const to = row.groupJid ?? row.lid ?? row.jid;
  if (!to) return null;
  return { agencyId: row.agencyId, companyId: row.companyId, numberId: row.numberId, to };
}

/** Names of the people viewing, A-Z. */
export async function viewerNames(
  tx: Tx,
  userIds: string[],
): Promise<{ id: string; name: string }[]> {
  if (userIds.length === 0) return [];
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/** `PATCH /numbers/:id {showTyping}` (criterion 20). */
export async function setNumberTyping(tx: Tx, actor: Actor, id: string, on: boolean) {
  const [n] = await tx.select().from(waNumbers).where(eq(waNumbers.id, id)).for('update');
  if (!n) throw new InboxError(404, 'not_found');
  assertCanManage(actor, n.companyId);
  if (n.showTyping !== on) {
    await tx
      .update(waNumbers)
      .set({ showTyping: on, updatedAt: new Date() })
      .where(eq(waNumbers.id, id));
    await audit(tx, actor, {
      agencyId: n.agencyId,
      companyId: n.companyId,
      action: 'number.typing',
      targetType: 'number',
      targetId: id,
      detail: { label: n.label, on },
    });
  }
  return { agencyId: n.agencyId, companyId: n.companyId, changed: n.showTyping !== on };
}
