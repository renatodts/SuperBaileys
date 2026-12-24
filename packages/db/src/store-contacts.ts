import type { ContactData, ContactEvent } from '@superbaileys/store/contract';
import { and, asc, eq, lte, or, type SQL, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { contacts, storeContacts, stores } from './schema.js';
import { noteWaiting } from './store-events.js';
import {
  CONTACTS,
  failMessage,
  LEASE_MS,
  later,
  type SaleFailure,
  saleBackoffMs,
  unsettled,
} from './store-outbox.js';
import type { StoreToRead } from './stores.js';

// The contacts who bought, as the workspace's store must know them (72-store-contacts, AD-092). The SQL
// function `track_store_contact` starts a row and writes its versions; here one is taken, sent and
// settled. A row holds no contact data: it is read when it leaves.

/** Contacts of one store in one sweep (criterion 11). */
export const CONTACTS_A_SWEEP = 20;
/** Somebody is changing this contact right now: looked at again soon. */
const BUSY_MS = 5000;
/** Refused contacts the store page names (criterion 12). */
const REFUSED_SHOWN = 5;

/** What decides how the store sees a contact, of its row in `stores`. */
export type StoreEyes = Pick<typeof stores.$inferSelect, 'emailField' | 'panelOrigin'>;
/** The address is left out while there is none, so what was told before it existed keeps its hash. */
type ContactView = Omit<ContactData, 'conversationUrl'> & { conversationUrl?: string };

/** What the store gets of a contact, read from the row `contacts` of the query. */
export const contactView = (s: StoreEyes) =>
  sql<ContactView>`store_contact_view(${contacts}, ${s.emailField}::text, ${s.panelOrigin}::text)`;

/** A contact in the form it leaves in. */
export const contactData = (view: ContactView): ContactData => ({
  name: view.name,
  whatsapp: view.whatsapp,
  email: view.email,
  conversationUrl: view.conversationUrl ?? null,
});

/** The hash of what leaves now of the row's contact, so the next change is compared with it. */
export const shapeNow = (s: StoreEyes) =>
  sql`(select md5(store_contact_view(c, ${s.emailField}::text, ${s.panelOrigin}::text)::text)
    from contacts c where c.id = contact_id)`;

/**
 * The store may know them, or they fit now (criteria 1, 10): a row whose person never left and no longer
 * fits waits without being sent, listed or counted.
 */
export const mayLeave: SQL = sql`(${storeContacts.triedAt} is not null
  or (not ${storeContacts.deleted} and store_contact_fits(${storeContacts.contactId}, ${storeContacts.storeId})))`;

/** Rows of the store as it is now, not of one at another address before (criterion 4). */
export const ofPresentStore: SQL = sql`${storeContacts.startedAt} >= (
  select s.site_since from stores s where s.id = ${storeContacts.storeId})`;

export const contactEvent = (
  r: Pick<typeof storeContacts.$inferSelect, 'contactId' | 'version' | 'deleted'>,
  view: ContactView | null,
): ContactEvent => {
  const id = { id: r.contactId, version: r.version };
  if (r.deleted) return { type: 'contact.deleted', data: id };
  if (!view) throw new Error('contact of the store without its data');
  return { type: 'contact.changed', data: { ...id, ...contactData(view) } };
};

/** One version of one contact, taken to be sent. */
export interface ContactTicket {
  contactId: string;
  version: number;
  messageId: string;
  event: ContactEvent;
}

/**
 * Takes the next contact of a store for one attempt; `busy` when it is being changed at this moment, null
 * when nothing is due or the store changed since the sweep began. It waits for no lock.
 */
export async function claimContact(
  tx: Tx,
  store: StoreToRead,
): Promise<ContactTicket | 'busy' | null> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(
      and(
        eq(stores.id, store.id),
        eq(stores.revision, store.revision),
        eq(stores.active, true),
        eq(stores.sending, true),
        sql`(${stores.contactsHoldUntil} is null or ${stores.contactsHoldUntil} <= clock_timestamp())`,
      ),
    )
    .for('share');
  if (!s) return null;
  const [r] = await tx
    .select()
    .from(storeContacts)
    .where(
      and(
        eq(storeContacts.storeId, s.id),
        unsettled(storeContacts),
        lte(storeContacts.nextAt, sql`clock_timestamp()`),
        ofPresentStore,
        mayLeave,
      ),
    )
    .orderBy(asc(storeContacts.nextAt), asc(storeContacts.contactId))
    .limit(1)
    .for('update', { skipLocked: true });
  if (!r) return null;
  const mine = eq(storeContacts.contactId, r.contactId);
  let view: ContactView | null = null;
  if (!r.deleted) {
    // a change under way may not have seen this row, and would then leave no version: what it writes
    // is waited for, so it is in what leaves (criterion 8)
    const [c] = await tx
      .select({ view: contactView(s) })
      .from(contacts)
      .where(eq(contacts.id, r.contactId))
      .for('share', { skipLocked: true });
    if (!c) {
      await tx
        .update(storeContacts)
        .set({ nextAt: later(BUSY_MS) })
        .where(mine);
      return 'busy';
    }
    view = c.view;
  }
  await tx
    .update(storeContacts)
    .set({
      triedAt: sql`coalesce(${storeContacts.triedAt}, clock_timestamp())`,
      nextAt: later(LEASE_MS),
      ...(view ? { shape: shapeNow(s) } : {}),
    })
    .where(mine);
  const { contactId, version, messageId } = r;
  return { contactId, version, messageId, event: contactEvent(r, view) };
}

/** The store took it, or already had it: both are done. */
export async function settleContact(tx: Tx, t: ContactTicket): Promise<void> {
  await tx
    .update(storeContacts)
    .set({
      settledVersion: t.version,
      acceptedVersion: t.version,
      attempts: 0,
      failingSince: null,
      code: null,
      field: null,
    })
    .where(
      and(
        eq(storeContacts.contactId, t.contactId),
        eq(storeContacts.version, t.version),
        eq(storeContacts.messageId, t.messageId),
      ),
    );
}

export const failContact = (tx: Tx, t: ContactTicket, f: SaleFailure): Promise<void> =>
  failMessage(tx, CONTACTS, { ...t, id: t.contactId }, f);

/** Only the contacts wait: a sale is worth more than all of them (criterion 11). */
export async function holdContacts(tx: Tx, store: StoreToRead, code: string): Promise<void> {
  const [s] = await tx
    .select({ count: stores.contactsHoldCount })
    .from(stores)
    .where(and(eq(stores.id, store.id), eq(stores.revision, store.revision)))
    .for('no key update');
  if (!s) return;
  const count = s.count + 1;
  await tx
    .update(stores)
    .set({
      contactsHoldCount: count,
      contactsHoldCode: code,
      contactsHoldUntil: later(saleBackoffMs(count)),
    })
    .where(eq(stores.id, store.id));
  await noteWaiting(tx, store, code, 'contacts');
}

/** A contact arrived: the next failure starts from one minute again. */
export async function releaseContacts(tx: Tx, storeId: string): Promise<void> {
  await tx
    .update(stores)
    .set({ contactsHoldUntil: null, contactsHoldCount: 0, contactsHoldCode: null })
    .where(and(eq(stores.id, storeId), sql`${stores.contactsHoldCount} > 0`));
}

/**
 * A new choice of the e-mail field, or a new domain, changes what the store sees of whoever has an e-mail
 * or a conversation (criterion 5): those are told again.
 */
export async function retellContacts(tx: Tx, storeId: string, workspaceId: string): Promise<void> {
  // joining and importing contacts change several of these rows at once: one of them at a time
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${workspaceId}`}))`);
  // a contact changed meanwhile by somebody who still sees the old choice is waited for, and one that
  // comes later waits for this one and sees the new choice
  await tx
    .select({ id: storeContacts.contactId })
    .from(storeContacts)
    .where(eq(storeContacts.storeId, storeId))
    .orderBy(asc(storeContacts.contactId))
    .for('update');
  await tx.execute(sql`
    update store_contacts t set
      version = t.version + 1, shape = n.shape, message_id = gen_random_uuid(), attempts = 0,
      next_at = clock_timestamp(), failing_since = null, code = null, field = null
    from stores s
      cross join lateral (
        select c.id, md5(store_contact_view(c, s.email_field, s.panel_origin)::text) as shape
        from contacts c where c.workspace_id = s.workspace_id
      ) n
    where s.id = ${storeId}::uuid and t.store_id = s.id and t.contact_id = n.id
      and t.started_at >= s.site_since and t.shape <> n.shape`);
}

/**
 * The store called us at this address, with a good signature: the conversations it is given open there
 * (77-store-conversation-link criterion 3). A call with this platform's API key counts only while no message came.
 */
export async function hearPanel(
  tx: Tx,
  storeId: string,
  origin: string,
  by: 'message' | 'reading',
): Promise<void> {
  // whoever holds the store is changing it: the next call teaches, this one never waits
  const [s] = await tx
    .select({ heard: stores.panelHeard })
    .from(stores)
    .where(eq(stores.id, storeId))
    .for('no key update', { skipLocked: true });
  if (!s || s.heard === origin || (by === 'reading' && s.heard !== null)) return;
  await tx.update(stores).set({ panelHeard: origin }).where(eq(stores.id, storeId));
}

/** How long a new domain waits for who is changing contacts, before the next sweep tries again. */
const RETELL_WAIT = '3s';

/**
 * Tells again, with the domain the store calls now, the contacts who have a conversation. Only the
 * sender does it, so a sender of the version before never settles an address it does not know. False
 * while somebody works on many contacts: an order must not wait for the store that is held here.
 */
export async function applyPanel(tx: Tx, storeId: string, workspaceId: string): Promise<boolean> {
  await tx.execute(sql`select set_config('lock_timeout', ${RETELL_WAIT}, true)`);
  await tx
    .select({ id: stores.id })
    .from(stores)
    .where(eq(stores.id, storeId))
    .for('no key update');
  const [free] = await tx.execute<{ ok: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtext(${`contacts:${workspaceId}`})) as ok`,
  );
  if (!free?.ok) return false;
  await tx
    .update(stores)
    .set({ panelOrigin: sql`${stores.panelHeard}` })
    .where(eq(stores.id, storeId));
  await retellContacts(tx, storeId, workspaceId);
  return true;
}

export interface StoreContacts {
  /** Whom the store has, as far as is known here. */
  told: number;
  /** To be told, now or when sending is turned on. */
  waiting: number;
  givenUp: number;
  refused: number;
  /** The first of the refused ones; a deleted contact has no page to open. */
  refusedContacts: { id: string; name: string | null }[];
  hold: { until: string; code: string } | null;
  /** When the store last read what changed (criterion 18). */
  readAt: string | null;
}

/** What the store page says of the contacts (criterion 12). */
export async function contactsOfStore(tx: Tx, storeId: string): Promise<StoreContacts> {
  const open = unsettled(storeContacts);
  const mine = and(eq(storeContacts.storeId, storeId), ofPresentStore);
  const refused = sql`(not ${open} and ${storeContacts.code} is not null)`;
  const count = (test: SQL | undefined) => sql<number>`(count(*) filter (where ${test}))::int`;
  const [n] = await tx
    .select({
      told: count(sql`${storeContacts.acceptedVersion} > 0 and not ${storeContacts.deleted}`),
      waiting: count(and(open, sql`${storeContacts.nextAt} is not null`)),
      givenUp: count(and(open, sql`${storeContacts.nextAt} is null`)),
      refused: count(refused),
    })
    .from(storeContacts)
    .where(and(mine, or(sql`not ${open}`, mayLeave)));
  const refusedContacts = await tx
    .select({ id: contacts.id, name: contacts.name })
    .from(storeContacts)
    .innerJoin(contacts, eq(contacts.id, storeContacts.contactId))
    .where(and(mine, refused))
    .orderBy(asc(storeContacts.changedAt), asc(contacts.id))
    .limit(REFUSED_SHOWN);
  const [s] = await tx
    .select({
      until: stores.contactsHoldUntil,
      code: stores.contactsHoldCode,
      readAt: stores.feedReadAt,
    })
    .from(stores)
    .where(eq(stores.id, storeId));
  return {
    told: n?.told ?? 0,
    waiting: n?.waiting ?? 0,
    givenUp: n?.givenUp ?? 0,
    refused: n?.refused ?? 0,
    refusedContacts,
    hold: s?.until && s.code ? { until: s.until.toISOString(), code: s.code } : null,
    readAt: s?.readAt?.toISOString() ?? null,
  };
}
