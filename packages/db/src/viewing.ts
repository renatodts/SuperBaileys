import { eq, inArray } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { contacts, conversations, users, waNumbers } from './schema.js';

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
