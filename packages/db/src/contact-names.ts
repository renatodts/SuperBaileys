import type { WaContactName, WaContactNames } from '@superbaileys/shared';
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { contactsByWaIds, dropTypedIds } from './merged.js';
import { erasedUntil, type PersonKeys } from './person-keys.js';
import { jidDigits, phoneKey, phoneVariants } from './phone.js';
import { contacts, contactWaIds, conversations, waContactNames, waNumbers } from './schema.js';
import { type TenantContext, withTenant } from './tenant.js';
import { isKept } from './wa.js';

// Names and phones WhatsApp gives apart from messages (68-contact-names, AD-087): what is stored
// of them, how a contact is completed from them, and which name may be said to the customer.

type Contact = typeof contacts.$inferSelect;

/** One of the two ids of a person: the phone's or the anonymous one (LID). */
export type Form = { col: 'jid' | 'lid'; value: string };

export function formOf(j: string | null | undefined): Form | null {
  if (!j) return null;
  if (/^\d+@s\.whatsapp\.net$/.test(j)) return { col: 'jid', value: j };
  if (/^\d+@lid$/.test(j)) return { col: 'lid', value: j };
  return null;
}

export const phoneOf = jidDigits;
export const lidIn = (forms: (Form | null)[]) => forms.find((f) => f?.col === 'lid')?.value;
export const idsOf = (c: Pick<Contact, 'jid' | 'lid'>) =>
  [c.jid, c.lid].filter((v): v is string => !!v);

export async function contactBy(tx: Tx, workspaceId: string, f: Form): Promise<Contact | null> {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts[f.col], f.value)));
  return row ?? null;
}

/**
 * The contact a merge gave this id to (60-contact-merge criteria 8, 21). An id made from a typed
 * phone is believed only while the message brings no LID that is another person's.
 */
async function contactByMerge(tx: Tx, workspaceId: string, f: Form, lid: string | undefined) {
  const [hit] = await contactsByWaIds(tx, workspaceId, [f.value]);
  if (!hit) return null;
  if (hit.seen || !lid || lid === hit.contact.lid) return hit.contact;
  const [other] = await contactsByWaIds(tx, workspaceId, [lid]);
  return other?.contact.id === hit.contact.id ? hit.contact : null;
}

/** Who holds this id, on the contact itself or through a merge. */
export const contactByForm = async (tx: Tx, workspaceId: string, f: Form, lid?: string) =>
  (await contactBy(tx, workspaceId, f)) ?? (await contactByMerge(tx, workspaceId, f, lid));

/**
 * Gives a contact the ids it lacks, each only when no other contact of the workspace holds it. A
 * phone id somebody else holds is only shown as the phone, so the duplicates tab offers the pair.
 */
export async function fillForms(
  tx: Tx,
  contact: Contact,
  forms: (Form | null)[],
): Promise<Contact> {
  let known = contact;
  const lid = lidIn(forms) ?? known.lid ?? undefined;
  for (const f of forms) {
    if (!f || known[f.col]) continue;
    const digits = f.col === 'jid' ? phoneOf(f.value) : null;
    const holder = await contactByForm(tx, known.workspaceId, f, lid);
    let filled: Partial<Contact>;
    if (holder && holder.id !== known.id) {
      if (!digits || known.phone) continue;
      filled = { phone: digits, updatedAt: new Date() };
    } else {
      // the id a merge kept beside the contact becomes its own
      if (holder) {
        await tx
          .delete(contactWaIds)
          .where(
            and(eq(contactWaIds.workspaceId, known.workspaceId), eq(contactWaIds.waId, f.value)),
          );
      }
      // WhatsApp showed the number: a typed phone that is another one stops being an id
      if (digits) await dropTypedIds(tx, known.id, digits);
      filled = {
        [f.col]: f.value,
        // a typed phone stays only in the form of the number WhatsApp shows (60 criterion 19)
        ...(digits && (!known.phone || phoneKey(known.phone) !== phoneKey(digits))
          ? { phone: digits }
          : {}),
        updatedAt: new Date(),
      };
    }
    await tx.update(contacts).set(filled).where(eq(contacts.id, known.id));
    // the caller may address the person by what was just learned (51-http-integrations)
    known = { ...known, ...filled };
  }
  return known;
}

export interface KnownNames {
  saved: string | null;
  push: string | null;
  ids: string[];
  /** The person's id in the form `f` is not. */
  other(f: Form): Form | null;
}

/** What the workspace's numbers know about a person, by any of their ids; the newest value wins. */
export async function knownNames(tx: Tx, workspaceId: string, ids: string[]): Promise<KnownNames> {
  const mine = eq(waContactNames.workspaceId, workspaceId);
  const read = (list: string[]) =>
    tx
      .select()
      .from(waContactNames)
      .where(and(mine, or(inArray(waContactNames.waId, list), inArray(waContactNames.altId, list))))
      .orderBy(desc(waContactNames.updatedAt), waContactNames.waId);
  let rows = ids.length > 0 ? await read(ids) : [];
  const all = () => [
    ...new Set([...ids, ...rows.flatMap((r) => [r.waId, r.altId])].filter((v) => v !== null)),
  ];
  // the pair and the name may be in different rows: once more by the ids just learned
  if (all().length > ids.length) rows = await read(all());
  return {
    saved: rows.find((r) => r.savedName)?.savedName ?? null,
    push: rows.find((r) => r.pushName)?.pushName ?? null,
    ids: all(),
    other: (f) => {
      for (const r of rows) {
        const pair = r.waId === f.value ? r.altId : r.altId === f.value ? r.waId : null;
        const form = formOf(pair);
        if (form && form.col !== f.col) return form;
      }
      return null;
    },
  };
}

/** The name of a contact without one: typed, saved on the phone, the message's, then stored. */
export function nameFrom(
  now: { given?: string | null | undefined; push?: string | null | undefined },
  known: Pick<KnownNames, 'saved' | 'push'>,
): Pick<Contact, 'name' | 'savedName' | 'pushName'> {
  const pushName = now.push || known.push;
  if (now.given) return { name: now.given, savedName: null, pushName };
  return { name: known.saved ?? pushName, savedName: known.saved, pushName };
}

/**
 * What the customer, the AI and other systems may read as the contact's name (criterion 9): never
 * the one the business saved on its phone, which can be a private note.
 */
export function customerName(c: Pick<Contact, 'name' | 'savedName' | 'pushName'>): string | null {
  return c.savedName && c.name === c.savedName ? c.pushName : c.name;
}

const lockKey = (workspaceId: string) =>
  sql`hashtextextended(${`contact-names:${workspaceId}`}, 0)`;

/**
 * Taken before reading the names for a contact without one, until the commit: a batch being
 * stored is seen, or waits and then sees the contact (criterion 4).
 */
export async function waitForNames(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock_shared(${lockKey(workspaceId)})`);
}

const ctxOf = (t: { workspaceId: string }): TenantContext => ({
  workspaceIds: [t.workspaceId],
});

/** One entry per id: a repeated id would fail the insert. */
function byId(entries: WaContactName[]): WaContactName[] {
  const out = new Map<string, WaContactName>();
  for (const e of entries) out.set(e.waId, { ...out.get(e.waId), ...e });
  return [...out.values()];
}

/** Nobody who was erased is stored again while they are not a contact (93-privacy criterion 11). */
async function withoutErased(
  tx: Tx,
  workspaceId: string,
  entries: WaContactName[],
  personKeys: PersonKeys | undefined,
): Promise<WaContactName[]> {
  const idsOfEntry = (e: WaContactName) => (e.altId ? [e.waId, e.altId] : [e.waId]);
  const erased = await erasedUntil(tx, workspaceId, personKeys, entries.flatMap(idsOfEntry));
  if (erased.size === 0) return entries;
  const back = await idsOfOthers(tx, workspaceId, [...erased.keys()], null);
  return entries.filter(
    (e) => idsOfEntry(e).every((v) => !erased.has(v)) || idsOfEntry(e).some((v) => back.has(v)),
  );
}

/**
 * Of these WhatsApp ids, the ones a contact of the workspace answers to, by the id, by a merge or by the phone;
 * `except` is a contact that does not count.
 */
export async function idsOfOthers(
  tx: Tx,
  workspaceId: string,
  ids: string[],
  except: string | null,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const phonesOf = (v: string) => {
    const digits = phoneOf(v);
    return digits ? phoneVariants(digits) : [];
  };
  const phones = ids.flatMap(phonesOf);
  const rows = await tx
    .select({ jid: contacts.jid, lid: contacts.lid, phone: contacts.phone })
    .from(contacts)
    .where(
      and(
        eq(contacts.workspaceId, workspaceId),
        except ? ne(contacts.id, except) : undefined,
        or(
          inArray(contacts.jid, ids),
          inArray(contacts.lid, ids),
          phones.length ? inArray(contacts.phone, phones) : undefined,
        ),
      ),
    );
  const merged = await tx
    .select({ waId: contactWaIds.waId })
    .from(contactWaIds)
    .where(
      and(
        eq(contactWaIds.workspaceId, workspaceId),
        inArray(contactWaIds.waId, ids),
        except ? ne(contactWaIds.contactId, except) : undefined,
      ),
    );
  const held = new Set([...merged.map((m) => m.waId), ...rows.flatMap((r) => [r.jid, r.lid])]);
  const heldPhones = new Set(rows.map((r) => r.phone));
  return new Set(ids.filter((v) => held.has(v) || phonesOf(v).some((p) => heldPhones.has(p))));
}

/**
 * Stores what WhatsApp says about people and completes the contacts it is about (criteria 2, 3, 5).
 * Creates no contact. Each contact is completed in a transaction of its own, so two workers never
 * wait for each other's list. Idempotent; returns how many contacts changed.
 */
export async function applyContactNames(
  appDb: Db,
  batch: WaContactNames,
  options: { personKeys?: PersonKeys | undefined } = {},
): Promise<number> {
  const { workspaceId, numberId } = batch;
  let entries = byId(batch.entries);
  const stored = await withTenant(appDb, ctxOf(batch), async (tx) => {
    entries = await withoutErased(tx, workspaceId, entries, options.personKeys);
    if (entries.length === 0) return false;
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(workspaceId)})`);
    const [number] = await tx
      .select({ forgottenAt: waNumbers.namesForgottenAt })
      .from(waNumbers)
      .where(and(eq(waNumbers.id, numberId), isKept));
    if (!number) return false;
    // a batch of the link that ended, still in the queue (criterion 10)
    if (number.forgottenAt && new Date(batch.at) <= number.forgottenAt) return false;
    const next = (col: 'alt_id' | 'saved_name' | 'push_name') =>
      sql`coalesce(excluded.${sql.identifier(col)}, ${waContactNames}.${sql.identifier(col)})`;
    await tx
      .insert(waContactNames)
      .values(
        entries.map((e) => ({
          numberId,
          workspaceId,
          waId: e.waId,
          altId: e.altId ?? null,
          savedName: e.saved ?? null,
          pushName: e.push ?? null,
        })),
      )
      .onConflictDoUpdate({
        target: [waContactNames.numberId, waContactNames.waId],
        set: {
          altId: next('alt_id'),
          savedName: next('saved_name'),
          pushName: next('push_name'),
          updatedAt: new Date(),
        },
        setWhere: sql`(${waContactNames.altId}, ${waContactNames.savedName}, ${waContactNames.pushName}) is distinct from (${next('alt_id')}, ${next('saved_name')}, ${next('push_name')})`,
      });
    return true;
  });
  if (!stored) return 0;

  const lacking = await withTenant(appDb, ctxOf(batch), async (tx) => {
    const { ids } = await knownNames(tx, workspaceId, [
      ...new Set(entries.flatMap((e) => (e.altId ? [e.waId, e.altId] : [e.waId]))),
    ]);
    const merged = tx
      .select({ id: contactWaIds.contactId })
      .from(contactWaIds)
      .where(
        and(
          eq(contactWaIds.workspaceId, workspaceId),
          eq(contactWaIds.seen, true),
          inArray(contactWaIds.waId, ids),
        ),
      );
    return tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.workspaceId, workspaceId),
          or(inArray(contacts.jid, ids), inArray(contacts.lid, ids), inArray(contacts.id, merged)),
          or(
            sql`coalesce(btrim(${contacts.name}), '') = ''`,
            isNull(contacts.jid),
            isNull(contacts.lid),
            isNull(contacts.pushName),
          ),
        ),
      )
      .orderBy(contacts.id);
  });
  let changed = 0;
  for (const { id } of lacking) {
    if (await withTenant(appDb, ctxOf(batch), (tx) => completeContact(tx, id))) changed += 1;
  }
  return changed;
}

/** Fills what one contact lacks from the names known; false when there was nothing to fill. */
async function completeContact(tx: Tx, id: string): Promise<boolean> {
  const [contact] = await tx.select().from(contacts).where(eq(contacts.id, id)).for('update');
  if (!contact) return false;
  const merged = await tx
    .select({ waId: contactWaIds.waId })
    .from(contactWaIds)
    .where(and(eq(contactWaIds.contactId, id), eq(contactWaIds.seen, true)));
  const known = await knownNames(tx, contact.workspaceId, [
    ...idsOf(contact),
    ...merged.map((m) => m.waId),
  ]);
  const pair = [contact.jid, contact.lid].map(formOf).flatMap((f) => (f ? [known.other(f)] : []));
  const full = await fillForms(tx, contact, pair);
  const set: Partial<Contact> = {};
  if (!full.name?.trim()) {
    const next = nameFrom({ push: full.pushName }, known);
    if (next.name) Object.assign(set, next, { updatedAt: new Date() });
  } else if (!full.pushName && known.push) {
    set.pushName = known.push;
  }
  if (Object.keys(set).length > 0) {
    await tx.update(contacts).set(set).where(eq(contacts.id, id));
  }
  return full !== contact || Object.keys(set).length > 0;
}

type NumberRef = { id: string; workspaceId: string };

/** Whether the phone's address book was never read for this number (criterion 6). */
export async function lacksContactNames(appDb: Db, n: NumberRef): Promise<boolean> {
  return withTenant(appDb, ctxOf(n), async (tx) => {
    const [row] = await tx
      .select({ at: waNumbers.contactsReadAt })
      .from(waNumbers)
      .where(eq(waNumbers.id, n.id));
    return !!row && row.at === null;
  });
}

export async function markContactNamesRead(appDb: Db, n: NumberRef): Promise<void> {
  await withTenant(appDb, ctxOf(n), (tx) =>
    tx.update(waNumbers).set({ contactsReadAt: new Date() }).where(eq(waNumbers.id, n.id)),
  );
}

/** The LIDs of the number's contacts whose phone id is unknown (criterion 7). */
export async function lidsWithoutPhone(appDb: Db, n: NumberRef): Promise<string[]> {
  return withTenant(appDb, ctxOf(n), async (tx) => {
    const rows = await tx
      .selectDistinct({ lid: contacts.lid })
      .from(contacts)
      .innerJoin(conversations, eq(conversations.contactId, contacts.id))
      .where(
        and(eq(conversations.waNumberId, n.id), isNull(contacts.jid), isNotNull(contacts.lid)),
      );
    return rows.flatMap((r) => (r.lid ? [r.lid] : []));
  });
}

/** The number was unlinked: its names go, and the next phone's address book is read (criterion 10). */
export async function forgetContactNames(tx: Tx, n: NumberRef): Promise<void> {
  // a batch being stored ends first, a later one sees the time
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(n.workspaceId)})`);
  await tx.delete(waContactNames).where(eq(waContactNames.numberId, n.id));
  await tx
    .update(waNumbers)
    .set({ contactsReadAt: null, namesForgottenAt: new Date() })
    .where(eq(waNumbers.id, n.id));
}
