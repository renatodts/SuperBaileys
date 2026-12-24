import { and, eq, exists, inArray, ne, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { type Actor, type Changed, changed, history, InboxError } from './inbox.js';
import { contactsByWaIds, movedTo } from './merged.js';
import { jidDigits, phoneKey, phoneVariants } from './phone.js';
import { contacts, contactWaIds, conversations, messages, waNumbers } from './schema.js';
import { isKept } from './wa.js';

// A conversation started from a contact (61-crm-tools S1, AD-080). Nothing is sent: the attendant
// writes the first message. A contact with only a phone is looked up on WhatsApp by the api
// between two transactions, so what the first one read is checked again in the second.

type Contact = typeof contacts.$inferSelect;

/** What WhatsApp said about a phone; `jid` null = it has no account. */
export interface FoundAccount {
  jid: string | null;
  lid: string | null;
}

export type StartResult =
  | { kind: 'done'; id: string; created: boolean; changed: Changed | null }
  /** Ask WhatsApp for this phone, then call `startConversation` again with the answer. */
  | { kind: 'ask'; phone: string; workspaceId: string };

/** A conversation with something said or noted in it; the lines of the system do not count. */
const spokenIn = (contactId: string) =>
  and(eq(conversations.contactId, contactId), ne(messages.kind, 'event'));

/**
 * The ids of this contact came from asking about a typed phone and nobody exchanged a message
 * yet, so the phone may still be a mistake (criterion 5a).
 */
export async function idsAreLoose(tx: Tx, c: Contact): Promise<boolean> {
  if (!c.waIdAsked) return false;
  const [row] = await tx
    .select({
      spoken: exists(
        tx
          .select({ one: sql`1` })
          .from(messages)
          .innerJoin(conversations, eq(conversations.id, messages.conversationId))
          .where(spokenIn(c.id)),
      ),
      shown: exists(
        tx
          .select({ one: sql`1` })
          .from(contactWaIds)
          .where(and(eq(contactWaIds.contactId, c.id), eq(contactWaIds.seen, true))),
      ),
    })
    .from(contacts)
    .where(eq(contacts.id, c.id));
  return !!row && !row.spoken && !row.shown;
}

/** Forgets the ids that were asked for, with the conversations nobody used (criterion 5a). */
/**
 * Taken before the contact's row, as the inbox and the merge do: a message being written is seen by
 * `idsAreLoose` instead of being erased with its conversation (review finding 1).
 */
export async function lockConversations(tx: Tx, contactId: string): Promise<void> {
  await tx
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.contactId, contactId))
    .orderBy(conversations.id)
    .for('update');
}
export async function dropLooseIds(tx: Tx, contactId: string): Promise<void> {
  await tx.delete(conversations).where(eq(conversations.contactId, contactId));
  await tx
    .update(contacts)
    .set({
      jid: null,
      lid: null,
      waIdAsked: false,
      photoKey: null,
      photoCheckedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(contacts.id, contactId));
}

/** Another contact that answers to one of these ids, also through a merge (criterion 5). */
export async function holderOf(tx: Tx, c: Contact, jid: string, lid: string | null) {
  const digits = jidDigits(jid);
  const jids = digits ? phoneVariants(digits).map((d) => `${d}@s.whatsapp.net`) : [jid];
  const [hit] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, c.workspaceId),
        ne(contacts.id, c.id),
        or(inArray(contacts.jid, jids), lid ? eq(contacts.lid, lid) : undefined),
      ),
    )
    .limit(1);
  if (hit) return hit.id;
  const merged = await contactsByWaIds(tx, c.workspaceId, [...jids, ...(lid ? [lid] : [])]);
  return merged.find((m) => m.contact.id !== c.id)?.contact.id ?? null;
}

/** Writes the ids WhatsApp gave for the phone this contact still has. */
export async function saveFound(tx: Tx, c: Contact, asked: string, found: FoundAccount) {
  if (!found.jid) throw new InboxError(409, 'not_on_whatsapp');
  if (c.phone !== asked) throw new InboxError(409, 'contact_changed');
  const other = await holderOf(tx, c, found.jid, found.lid);
  if (other) throw new InboxError(409, 'contact_exists', { contactId: other });
  const digits = jidDigits(found.jid);
  const same = !digits || phoneKey(digits) === phoneKey(asked);
  await tx
    .delete(contactWaIds)
    .where(
      and(
        eq(contactWaIds.contactId, c.id),
        inArray(contactWaIds.waId, [found.jid, ...(found.lid ? [found.lid] : [])]),
      ),
    );
  await tx
    .update(contacts)
    .set({
      jid: found.jid,
      lid: found.lid,
      waIdAsked: true,
      // WhatsApp writes some countries' numbers in another form: that one is the address
      ...(same ? {} : { phone: digits }),
      updatedAt: new Date(),
    })
    .where(eq(contacts.id, c.id));
}

/**
 * Opens the contact's conversation on this number, or creates it, open and owned by the caller
 * (criteria 1-5, 7). `answer` is what WhatsApp said about the phone an `ask` result named.
 */
export async function startConversation(
  tx: Tx,
  actor: Actor,
  contactId: string,
  numberId: string,
  answer?: { phone: string; found: FoundAccount },
): Promise<StartResult> {
  const [before] = await tx
    .select({ workspaceId: contacts.workspaceId })
    .from(contacts)
    .where(eq(contacts.id, contactId));
  if (!before) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', contactId));
  if (!actor.roleIn(before.workspaceId)) throw new InboxError(404, 'not_found');
  // the lock of the import, "New contact", the merge and a phone edit
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`contacts:${before.workspaceId}`}))`,
  );
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, contactId)).for('update');
  if (!c) throw new InboxError(404, 'not_found', await movedTo(tx, 'contact', contactId));
  const [number] = await tx
    .select()
    .from(waNumbers)
    .where(and(eq(waNumbers.id, numberId), isKept));
  if (!number) throw new InboxError(404, 'not_found');
  if (number.workspaceId !== c.workspaceId) throw new InboxError(409, 'number_off');

  const existing = async () => {
    const [conv] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.waNumberId, numberId), eq(conversations.contactId, contactId)));
    return conv?.id;
  };
  const open = await existing();
  if (open) return { kind: 'done', id: open, created: false, changed: null };
  if (number.desiredState !== 'running' || number.status !== 'connected') {
    throw new InboxError(409, 'number_off');
  }
  if (!c.jid && !c.lid) {
    if (!c.phone) throw new InboxError(422, 'invalid_phone');
    if (!answer) {
      return { kind: 'ask', phone: c.phone, workspaceId: c.workspaceId };
    }
    await saveFound(tx, c, answer.phone, answer.found);
  }
  const [created] = await tx
    .insert(conversations)
    .values({
      workspaceId: c.workspaceId,
      waNumberId: numberId,
      contactId,
      status: 'open',
      ownerType: 'user',
      ownerUserId: actor.id,
      // as when a person takes a conversation: the bot stays out until it is released
      botHold: true,
      departmentId: number.departmentId,
    })
    .onConflictDoNothing()
    .returning();
  if (!created) {
    const id = await existing();
    if (!id) throw new Error('conversation vanished during start');
    return { kind: 'done', id, created: false, changed: null };
  }
  await history(tx, created, actor, 'start');
  await audit(tx, actor, {
    workspaceId: c.workspaceId,
    action: 'conversation.start',
    targetType: 'conversation',
    targetId: created.id,
    detail: { contact: c.name ?? c.phone, number: number.label },
  });
  return { kind: 'done', id: created.id, created: true, changed: changed(created) };
}
