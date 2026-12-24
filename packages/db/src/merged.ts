import { and, eq, inArray, notInArray } from 'drizzle-orm';
import type { Tx } from './client.js';
import { phoneVariants } from './phone.js';
import { contacts, contactWaIds, mergedRecords } from './schema.js';

// What a merge left behind (60-contact-merge, AD-079): the other WhatsApp ids of a contact, and
// where a removed contact or conversation went. Read by ingest, groups, webhooks and old links.

/** The contacts that answer to these WhatsApp ids through a merge, by id. */
export async function contactsByWaIds(tx: Tx, workspaceId: string, waIds: string[]) {
  if (waIds.length === 0) return [];
  return tx
    .select({ waId: contactWaIds.waId, seen: contactWaIds.seen, contact: contacts })
    .from(contactWaIds)
    .innerJoin(contacts, eq(contacts.id, contactWaIds.contactId))
    .where(and(eq(contactWaIds.workspaceId, workspaceId), inArray(contactWaIds.waId, waIds)));
}

/** Forgets the ids made from a typed phone, except those of `phone` (criterion 22). */
export async function dropTypedIds(tx: Tx, contactId: string, phone: string | null) {
  const keep = phone ? phoneVariants(phone).map((p) => `${p}@s.whatsapp.net`) : [];
  await tx
    .delete(contactWaIds)
    .where(
      and(
        eq(contactWaIds.contactId, contactId),
        eq(contactWaIds.seen, false),
        ...(keep.length ? [notInArray(contactWaIds.waId, keep)] : []),
      ),
    );
}

/** The record a merged id lives on in now, for the 404 of the old one (criterion 11). */
export async function movedTo(
  tx: Tx,
  kind: 'contact' | 'conversation',
  oldId: string,
): Promise<{ movedTo: string } | undefined> {
  const [m] = await tx
    .select({ id: mergedRecords.newId })
    .from(mergedRecords)
    .where(and(eq(mergedRecords.oldId, oldId), eq(mergedRecords.kind, kind)));
  return m ? { movedTo: m.id } : undefined;
}
