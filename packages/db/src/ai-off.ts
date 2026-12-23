import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { contacts, contactWaIds, conversations } from './schema.js';

// "Don't send to AI" (93-privacy criterion 30): who objects is read by no agent, no transcription and no filling
// of fields. Asked before each of them, so that a switch turned on now counts for what is already queued.

/** Whether the person of a chat, or who wrote in a group (by any of their ids), is out of the AI. */
export async function aiIsOff(
  tx: Tx,
  companyId: string,
  who: { contactId: string | null } | { waIds: string[] },
): Promise<boolean> {
  if ('contactId' in who ? !who.contactId : who.waIds.length === 0) return false;
  const [row] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.companyId, companyId),
        contacts.aiOff,
        'contactId' in who
          ? eq(contacts.id, who.contactId as string)
          : or(
              inArray(contacts.jid, who.waIds),
              inArray(contacts.lid, who.waIds),
              sql`${contacts.phone} || '@s.whatsapp.net' = any(${sql.param(who.waIds)}::text[])`,
              inArray(
                contacts.id,
                tx
                  .select({ id: contactWaIds.contactId })
                  .from(contactWaIds)
                  .where(
                    and(
                      eq(contactWaIds.companyId, companyId),
                      inArray(contactWaIds.waId, who.waIds),
                    ),
                  ),
              ),
            ),
      ),
    )
    .limit(1);
  return !!row;
}

/** The same, of a stored message. */
export async function aiIsOffFor(
  tx: Tx,
  m: { companyId: string; conversationId: string; payload: unknown },
): Promise<boolean> {
  const [c] = await tx
    .select({ contactId: conversations.contactId })
    .from(conversations)
    .where(eq(conversations.id, m.conversationId));
  if (c?.contactId) return aiIsOff(tx, m.companyId, { contactId: c.contactId });
  const { sender } = m.payload as { sender?: { jid?: string; altJid?: string } };
  return aiIsOff(tx, m.companyId, {
    waIds: [sender?.jid, sender?.altJid].filter((v): v is string => !!v),
  });
}
