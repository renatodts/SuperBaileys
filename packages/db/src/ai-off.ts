import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { phoneVariants } from './phone.js';
import { contacts, contactWaIds, conversations } from './schema.js';

// "Don't send to AI" (93-privacy criterion 30): who objects is read by no agent, no transcription and no filling
// of fields. Asked before each of them, so that a switch turned on now counts for what is already queued.

const PHONE_JID = '@s.whatsapp.net';

/** Whether the person of a chat, or who wrote in a group (by any of their ids), is out of the AI. */
export async function aiIsOff(
  tx: Tx,
  workspaceId: string,
  who: { contactId: string | null } | { waIds: string[] },
): Promise<boolean> {
  if ('contactId' in who ? !who.contactId : who.waIds.length === 0) return false;
  const waIds = 'contactId' in who ? [] : await everyId(tx, workspaceId, who.waIds);
  const [row] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        contacts.aiOff,
        'contactId' in who
          ? eq(contacts.id, who.contactId as string)
          : or(
              inArray(contacts.jid, waIds),
              inArray(contacts.lid, waIds),
              sql`${contacts.phone} || '@s.whatsapp.net' = any(${sql.param(waIds)}::text[])`,
              inArray(
                contacts.id,
                tx
                  .select({ id: contactWaIds.contactId })
                  .from(contactWaIds)
                  .where(
                    and(
                      eq(contactWaIds.workspaceId, workspaceId),
                      inArray(contactWaIds.waId, waIds),
                    ),
                  ),
              ),
            ),
      ),
    )
    .limit(1);
  return !!row;
}

/** With the other id WhatsApp has for the same person, and both forms of a Brazilian mobile. */
async function everyId(tx: Tx, workspaceId: string, ids: string[]): Promise<string[]> {
  const list = sql`${sql.param(ids)}::text[]`;
  const pairs = await tx.execute<{ a: string; b: string }>(sql`
    select jid as a, alt_jid as b from wa_group_participants
      where workspace_id = ${workspaceId}::uuid and alt_jid is not null
        and (jid = any(${list}) or alt_jid = any(${list}))
    union
    select wa_id, alt_id from wa_contact_names
      where workspace_id = ${workspaceId}::uuid and alt_id is not null
        and (wa_id = any(${list}) or alt_id = any(${list}))`);
  const all = [...ids, ...pairs.flatMap((p) => [p.a, p.b])];
  return [
    ...new Set([
      ...all,
      ...all
        .filter((v) => v.endsWith(PHONE_JID))
        .flatMap((v) => phoneVariants(v.slice(0, -PHONE_JID.length)).map((d) => d + PHONE_JID)),
    ]),
  ];
}

/** The same, of a stored message. */
export async function aiIsOffFor(
  tx: Tx,
  m: { workspaceId: string; conversationId: string; payload: unknown },
): Promise<boolean> {
  const [c] = await tx
    .select({ contactId: conversations.contactId })
    .from(conversations)
    .where(eq(conversations.id, m.conversationId));
  if (c?.contactId) return aiIsOff(tx, m.workspaceId, { contactId: c.contactId });
  const { sender } = m.payload as { sender?: { jid?: string; altJid?: string } };
  return aiIsOff(tx, m.workspaceId, {
    waIds: [sender?.jid, sender?.altJid].filter((v): v is string => !!v),
  });
}
