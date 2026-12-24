import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { assertMember, type ContactChanged } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { movedTo } from './merged.js';
import { contacts, conversations, waNumbers } from './schema.js';

// The WhatsApp photo of a contact (61-crm-tools S4, AD-080): asked when somebody opens the
// contact, at most once a day, stored as one object per contact.

/** How long a check holds, and when a failed one is tried again. */
export const PHOTO_CHECK_MS = 24 * 3_600_000;
const PHOTO_RETRY_MS = 3_600_000;

/** Changes whenever the picture may have; null = show the initials. */
export const photoVersion = (c: { photoKey: string | null; photoCheckedAt: Date | null }) =>
  c.photoKey ? String(c.photoCheckedAt?.getTime() ?? 0) : null;

export interface PhotoAsk {
  workspaceId: string;
  contactId: string;
  numberId: string;
  jid: string;
}

/** Takes the day's check of this contact's photo; null when there is nothing to ask (criterion 13). */
export async function claimPhoto(tx: Tx, actor: Actor, id: string): Promise<PhotoAsk | null> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', id));
  assertMember(actor, c.workspaceId);
  const jid = c.jid ?? c.lid;
  if (!jid) return null;
  if (c.photoCheckedAt && Date.now() - c.photoCheckedAt.getTime() < PHOTO_CHECK_MS) return null;
  // the connected number that talked to the person last, or any connected one of the workspace
  const [number] = await tx
    .select({ id: waNumbers.id })
    .from(waNumbers)
    .leftJoin(
      conversations,
      and(eq(conversations.waNumberId, waNumbers.id), eq(conversations.contactId, id)),
    )
    .where(
      and(
        eq(waNumbers.workspaceId, c.workspaceId),
        eq(waNumbers.desiredState, 'running'),
        eq(waNumbers.status, 'connected'),
      ),
    )
    .orderBy(sql`${conversations.lastMessageAt} desc nulls last`, desc(waNumbers.createdAt))
    .limit(1);
  if (!number) return null;
  await tx.update(contacts).set({ photoCheckedAt: new Date() }).where(eq(contacts.id, id));
  return { workspaceId: c.workspaceId, contactId: id, numberId: number.id, jid };
}

/**
 * What came of the question. `remove` is a stored object nothing shows any more: the contact went
 * away or changed person meanwhile, WhatsApp says there is no photo now
 * (criterion 15), or the key of a contact is another one since.
 */
export async function savePhoto(
  tx: Tx,
  asked: PhotoAsk,
  key: string,
  photo: 'stored' | 'none' | 'failed',
): Promise<{ changed: ContactChanged | null; remove: string | null }> {
  const [c] = await tx
    .select()
    .from(contacts)
    .where(eq(contacts.id, asked.contactId))
    .for('update');
  if (!c || (c.jid !== asked.jid && c.lid !== asked.jid)) {
    return { changed: null, remove: photo === 'stored' && !c?.photoKey ? key : null };
  }
  const now = Date.now();
  await tx
    .update(contacts)
    .set({
      photoCheckedAt: new Date(photo === 'failed' ? now - PHOTO_CHECK_MS + PHOTO_RETRY_MS : now),
      ...(photo === 'stored' ? { photoKey: key } : photo === 'none' ? { photoKey: null } : {}),
    })
    .where(eq(contacts.id, c.id));
  return {
    changed:
      photo === 'stored' || (photo === 'none' && c.photoKey)
        ? { workspaceId: c.workspaceId, contactId: c.id }
        : null,
    remove: photo === 'none' || (photo === 'stored' && c.photoKey !== key) ? c.photoKey : null,
  };
}

/** The object to serve, for who sees the contact (criterion 14). */
export async function photoObject(tx: Tx, actor: Actor, id: string): Promise<string> {
  const [c] = await tx
    .select({ workspaceId: contacts.workspaceId, photoKey: contacts.photoKey })
    .from(contacts)
    .where(eq(contacts.id, id));
  if (!c?.photoKey || !actor.roleIn(c.workspaceId)) throw new InboxError(404, 'not_found');
  return c.photoKey;
}
