import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { FIELD_LABEL_MAX } from './contacts.js';
import { parseFieldValue } from './field-values.js';
import { contactsByWaIds, movedTo } from './merged.js';
import { normalizePhone, phoneVariants } from './phone.js';
import { contacts, customFields, stores } from './schema.js';

// Who a store talks about (71-store-orders criteria 10, 11; 78-store-messages): the contact of an order
// or of a request, found or made. The caller holds the contacts of the workspace.

type StoreRow = typeof stores.$inferSelect;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The lock of the import, "New contact", the merge and a phone edit. */
export const lockContacts = (tx: Tx, workspaceId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${workspaceId}`}))`);

/** The contact a store names, also one joined to another since. */
export async function contactById(
  tx: Tx,
  workspaceId: string,
  id: string | null,
): Promise<string | null> {
  if (!id || !UUID.test(id)) return null;
  const to = (await movedTo(tx, 'contact', id))?.movedTo ?? id;
  const [c] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, to), eq(contacts.workspaceId, workspaceId)));
  return c?.id ?? null;
}

/** Its digits carry the country code, so a foreign number is never read as a Brazilian one. */
export const storePhone = (whatsapp: string | null) =>
  normalizePhone(`+${(whatsapp ?? '').replace(/\D/g, '')}`);

export async function contactByPhone(
  tx: Tx,
  workspaceId: string,
  phone: string,
): Promise<string | null> {
  const phones = phoneVariants(phone);
  const jids = phones.map((p) => `${p}@s.whatsapp.net`);
  const rows = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        or(inArray(contacts.phone, phones), inArray(contacts.jid, jids)),
      ),
    );
  const merged = (await contactsByWaIds(tx, workspaceId, jids)).map((m) => m.contact);
  const onWhatsApp = (c: { jid: string | null; lid: string | null }) => (c.jid || c.lid ? 0 : 1);
  const [first] = [...rows, ...merged].sort(
    (a, b) =>
      onWhatsApp(a) - onWhatsApp(b) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return first?.id ?? null;
}

/** Up to two with this e-mail in the field the workspace chose. */
export async function contactsByEmail(
  tx: Tx,
  s: Pick<StoreRow, 'workspaceId' | 'emailField'>,
  email: string | null,
): Promise<string[]> {
  if (!email || !s.emailField) return [];
  const rows = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, s.workspaceId),
        sql`lower(${contacts.customFields} ->> ${s.emailField}) = lower(${email})`,
      ),
    )
    .orderBy(asc(contacts.id))
    .limit(2);
  return rows.map((r) => r.id);
}

/**
 * The same for a buyer who may have nothing but the address (93-store-email-buyer criterion 1): when nobody
 * has it in the chosen field, whoever has it in any other e-mail field of the workspace.
 */
export async function buyersByEmail(
  tx: Tx,
  s: Pick<StoreRow, 'workspaceId' | 'emailField'>,
  email: string | null,
): Promise<string[]> {
  const chosen = await contactsByEmail(tx, s, email);
  if (!email || chosen.length) return chosen;
  const rows = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, s.workspaceId),
        sql`exists (select 1 from custom_fields f where f.workspace_id = ${s.workspaceId}::uuid
          and f.type = 'email' and lower(${contacts.customFields} ->> f.key) = lower(${email}))`,
      ),
    )
    .orderBy(asc(contacts.id))
    .limit(2);
  return rows.map((r) => r.id);
}

/** The field made for the buyers a store knows only by their e-mail. */
const STORE_EMAIL_FIELD = 'store_email';

/**
 * The store with a field that keeps the e-mail of its buyers (93-store-email-buyer criterion 2). With none
 * chosen its own field is, never another one the workspace has: those may hold addresses nobody chose to
 * send. Null when its key is a field of another type. The caller holds the store for no key update, and the
 * contacts; `reused` asks it to tell the contacts again once the buyer is written.
 */
export async function withEmailField(
  tx: Tx,
  s: StoreRow,
): Promise<{ store: StoreRow; reused: boolean } | null> {
  const typeOf = async (key: string) => {
    const [field] = await tx
      .select({ type: customFields.type })
      .from(customFields)
      .where(and(eq(customFields.workspaceId, s.workspaceId), eq(customFields.key, key)));
    return field?.type;
  };
  if (s.emailField && (await typeOf(s.emailField)) === 'email') return { store: s, reused: false };
  // the lock of whoever makes a field in the panel
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`fields:${s.workspaceId}`}))`);
  const there = await typeOf(STORE_EMAIL_FIELD);
  if (there && there !== 'email') return null;
  const of = { workspaceId: s.workspaceId };
  const by = { id: null, name: storeLabel(s) };
  if (!there) {
    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${customFields.position}), -1)::int` })
      .from(customFields)
      .where(eq(customFields.workspaceId, s.workspaceId));
    const label = `E-mail (${storeLabel(s)})`.slice(0, FIELD_LABEL_MAX);
    const [field] = await tx
      .insert(customFields)
      .values({
        ...of,
        key: STORE_EMAIL_FIELD,
        label,
        type: 'email',
        position: (last?.position ?? -1) + 1,
      })
      .returning({ id: customFields.id });
    if (!field) throw new Error('field insert returned nothing');
    await audit(tx, by, {
      ...of,
      action: 'custom_field.create',
      targetType: 'custom_field',
      targetId: field.id,
      detail: { key: STORE_EMAIL_FIELD, label, type: 'email' },
    });
  }
  const [store] = await tx
    .update(stores)
    .set({ emailField: STORE_EMAIL_FIELD, updatedAt: new Date() })
    .where(eq(stores.id, s.id))
    .returning();
  if (!store) throw new Error('store update returned nothing');
  await audit(tx, by, {
    ...of,
    action: 'store.rules',
    targetType: 'store',
    targetId: s.id,
    detail: { changes: { emailField: { from: s.emailField, to: STORE_EMAIL_FIELD } } },
  });
  return { store, reused: there !== undefined };
}

/** Somebody nobody knew (71-store-orders criterion 11). */
export async function createBuyer(
  tx: Tx,
  s: StoreRow,
  who: { name: string | null; phone: string | null; email: string | null },
): Promise<string> {
  const of = { workspaceId: s.workspaceId };
  const [c] = await tx
    .insert(contacts)
    .values({
      ...of,
      name: who.name,
      phone: who.phone,
      source: 'store',
      customFields: await emailFields(tx, s, who.email),
    })
    .returning({ id: contacts.id });
  if (!c) throw new Error('contact insert returned nothing');
  await audit(
    tx,
    { id: null, name: storeLabel(s) },
    {
      ...of,
      action: 'contact.create',
      targetType: 'contact',
      targetId: c.id,
      detail: { source: 'store' },
    },
  );
  return c.id;
}

/** Writes only what is empty (79-store-sales criterion 3); the caller holds the contacts. */
export async function fillContact(
  tx: Tx,
  s: StoreRow,
  id: string,
  who: { name: string | null; phone: string | null; email: string | null },
): Promise<void> {
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!c) return;
  const set: Partial<typeof contacts.$inferInsert> = {};
  if (!c.name && who.name) set.name = who.name;
  // an account that WhatsApp already gave has its own number
  if (!c.phone && !c.jid && !c.lid && who.phone) {
    if (!(await contactByPhone(tx, s.workspaceId, who.phone))) set.phone = who.phone;
  }
  const fields = c.customFields as Record<string, unknown>;
  if (s.emailField && !fields[s.emailField]) {
    const email = await emailFields(tx, s, who.email);
    if (Object.keys(email).length) set.customFields = { ...fields, ...email };
  }
  if (Object.keys(set).length === 0) return;
  await tx
    .update(contacts)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(contacts.id, id));
}

export const storeLabel = (s: StoreRow) => s.storeName ?? new URL(s.baseUrl).hostname;

/** The buyer's e-mail in the field the workspace chose, when it is still there and takes it. */
export async function emailFields(tx: Tx, s: StoreRow, email: string | null) {
  if (!email || !s.emailField) return {};
  const [field] = await tx
    .select({ type: customFields.type })
    .from(customFields)
    .where(and(eq(customFields.workspaceId, s.workspaceId), eq(customFields.key, s.emailField)));
  if (field?.type !== 'email') return {};
  const value = emailValue(email);
  return value === null ? {} : { [s.emailField]: value };
}

/** The address as an e-mail field keeps it; null when it is not one. */
export function emailValue(email: string | null) {
  const parsed = parseFieldValue({ type: 'email' }, email);
  return parsed.ok ? parsed.value : null;
}
