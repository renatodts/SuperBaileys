import type { StoreOrder } from '@superbaileys/store/contract';
import { and, asc, count, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import { assertMember } from './contacts.js';
import { parseFieldValue } from './field-values.js';
import { type Actor, InboxError, type InboxTenant } from './inbox.js';
import { contactsByWaIds, movedTo } from './merged.js';
import { normalizePhone, phoneVariants } from './phone.js';
import { contacts, customFields, deals, storeOrders, stores } from './schema.js';
import { openReceiveSecret } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// Orders of the company's store (71-store-orders, AD-090): what a signed message writes, whose order it
// is, and what the screens read. An order never changes a deal. Locks, in this order: the store
// (shared), the contacts of the company, the order.

export const ORDER_PAGE = 20;
/** The longest wait for the contacts, which an import may hold (criterion 8). */
const LOCK_WAIT = '5s';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = typeof storeOrders.$inferSelect;
type StoreRow = typeof stores.$inferSelect;
export type OrderVia = 'contact' | 'sale' | 'phone' | 'email' | 'created' | 'person';

// ------------------------------------------------------------------ receiving

/** Whose store a message is for; null for an unknown one or a suspended tenant (criterion 3). */
export async function storeForCall(db: Db, id: string): Promise<InboxTenant | null> {
  if (!UUID.test(id)) return null;
  const [r] = await db.execute<{ agency_id: string; company_id: string }>(
    sql`select agency_id, company_id from store_for_call(${id}::uuid)`,
  );
  return r ? { agencyId: r.agency_id, companyId: r.company_id } : null;
}

/** The connection a message was checked against. */
export interface StoreToReceive {
  id: string;
  revision: number;
  active: boolean;
  /** Null when there is none, or it can no longer be opened. */
  receiveSecret: string | null;
  /** The domain it called last. */
  panelHeard: string | null;
}

export async function storeToReceive(
  tx: Tx,
  cipher: AuthCipher,
  id: string,
): Promise<StoreToReceive | null> {
  const [s] = await tx.select().from(stores).where(eq(stores.id, id));
  if (!s) return null;
  const receiveSecret = openReceiveSecret(cipher, s);
  const { revision, active, panelHeard } = s;
  return { id: s.id, revision, active, receiveSecret, panelHeard };
}

/** The last message that was not accepted, for the store page (criterion 6). */
export async function noteStoreRefusal(tx: Tx, storeId: string, code: string): Promise<void> {
  await tx
    .update(stores)
    .set({ refusedAt: sql`clock_timestamp()`, refusedCode: code })
    .where(eq(stores.id, storeId));
}

export interface OrderChanged extends InboxTenant {
  contactId?: string;
  /** The deal of its sale, when it is one of the company. */
  dealId?: string;
  /** A contact was made for it. */
  created?: boolean;
}

/** Keeps the newest version of an order (criteria 5, 8-12); null when there is nothing to do. */
export async function receiveOrder(
  tx: Tx,
  seen: StoreToReceive,
  order: StoreOrder,
  o: { byCheck?: boolean } = {},
): Promise<OrderChanged | null> {
  await tx.execute(sql`select set_config('lock_timeout', ${LOCK_WAIT}, true)`);
  const [s] = await tx.select().from(stores).where(eq(stores.id, seen.id)).for('share');
  // another address or secret since the signature was checked: the store tries again
  if (!s?.active || s.revision !== seen.revision) throw new InboxError(503, 'store_changed');
  await lockContacts(tx, s.companyId);
  const origin = new URL(s.baseUrl).origin;
  const same = and(eq(storeOrders.storeId, s.id), eq(storeOrders.number, order.number));
  const [here] = await tx
    .select()
    .from(storeOrders)
    .where(and(same, eq(storeOrders.origin, origin)))
    .for('update');
  // the store moved to another address: its order is the one made at the same instant
  const [moved] = here
    ? []
    : await tx
        .select()
        .from(storeOrders)
        .where(and(same, eq(storeOrders.orderedAt, new Date(order.createdAt))))
        .orderBy(desc(storeOrders.version))
        .limit(1)
        .for('update');
  const old = here ?? moved;
  if (old && old.version >= order.version) {
    // it is of the store as it is now, and so is who bought it (73-store-check criterion 4)
    if (moved) {
      await tx
        .update(storeOrders)
        .set({ origin, receivedAt: sql`clock_timestamp()` })
        .where(eq(storeOrders.id, moved.id));
    }
    return null;
  }
  const link = await contactFor(tx, s, order, old, !!o.byCheck);
  const { number, version, status, createdAt, saleId, contactId: _, ...data } = order;
  const set = {
    origin,
    version,
    status,
    saleId: saleId?.toLowerCase() ?? null,
    contactId: link.contactId,
    contactVia: link.via,
    withdrawalAskedAt: order.withdrawalAskedAt ? new Date(order.withdrawalAskedAt) : null,
    wasPaid:
      !!old?.wasPaid ||
      status === 'paid' ||
      order.paidAt !== null ||
      order.refund !== null ||
      order.payment === 'outside',
    orderedAt: new Date(createdAt),
    data,
    receivedAt: sql`clock_timestamp()`,
  };
  if (old) await tx.update(storeOrders).set(set).where(eq(storeOrders.id, old.id));
  else {
    await tx.insert(storeOrders).values({
      agencyId: s.agencyId,
      companyId: s.companyId,
      storeId: s.id,
      number,
      ...set,
    });
  }
  const dealId = await dealIdOf(tx, s.companyId, saleId);
  return {
    agencyId: s.agencyId,
    companyId: s.companyId,
    ...(link.contactId ? { contactId: link.contactId } : {}),
    ...(dealId ? { dealId } : {}),
    ...(link.via === 'created' && !old?.contactVia ? { created: true } : {}),
  };
}

const lockContacts = (tx: Tx, companyId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${companyId}`}))`);

async function dealIdOf(tx: Tx, companyId: string, saleId: string | null) {
  if (!saleId || !UUID.test(saleId)) return null;
  const [d] = await tx
    .select({ id: deals.id })
    .from(deals)
    .where(and(eq(deals.id, saleId), eq(deals.companyId, companyId)));
  return d?.id ?? null;
}

// ------------------------------------------------------------------ whose order it is

interface Link {
  contactId: string | null;
  via: OrderVia | null;
}

async function contactFor(
  tx: Tx,
  s: StoreRow,
  order: StoreOrder,
  old: Row | undefined,
  byCheck: boolean,
): Promise<Link> {
  const before: Link = {
    contactId: old?.contactId ?? null,
    via: (old?.contactVia ?? null) as OrderVia | null,
  };
  // what it had stays, and a person's choice even when that contact is gone (criteria 12, 13)
  if (before.contactId || before.via === 'person') return before;
  const found = await knownContact(tx, s, order);
  if (found) return found;
  // it had a contact, or names one that no longer exists: nobody is made again
  if (before.via || order.contactId) return before;
  // a check reads years of orders: whoever was deleted here since then stays deleted
  if (byCheck && (await buyerWasDeleted(tx, s, order))) return before;
  const created = await createBuyer(tx, s, order);
  return created ? { contactId: created, via: 'created' } : before;
}

/** The first match wins (criterion 10). The caller holds the contacts. */
async function knownContact(tx: Tx, s: StoreRow, order: StoreOrder): Promise<Link | null> {
  const { companyId } = s;
  const inCompany = async (id: string) => {
    const [c] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.companyId, companyId)));
    return c?.id ?? null;
  };
  if (order.contactId && UUID.test(order.contactId)) {
    const to = (await movedTo(tx, 'contact', order.contactId))?.movedTo ?? order.contactId;
    const contactId = await inCompany(to);
    if (contactId) return { contactId, via: 'contact' };
  }
  if (order.saleId && UUID.test(order.saleId)) {
    const [d] = await tx
      .select({ contactId: deals.contactId })
      .from(deals)
      .where(and(eq(deals.id, order.saleId), eq(deals.companyId, companyId)));
    if (d) return { contactId: d.contactId, via: 'sale' };
  }
  const phone = buyerPhone(order);
  if (phone) {
    const contactId = await contactByPhone(tx, companyId, phone);
    if (contactId) return { contactId, via: 'phone' };
  }
  const { email } = order.customer;
  if (email && s.emailField) {
    const rows = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.companyId, companyId),
          sql`lower(${contacts.customFields} ->> ${s.emailField}) = lower(${email})`,
        ),
      )
      .limit(2);
    // two people may share an address: neither is chosen
    if (rows.length === 1 && rows[0]) return { contactId: rows[0].id, via: 'email' };
  }
  return null;
}

/** Its digits carry the country code, so a foreign number is never read as a Brazilian one. */
const buyerPhone = (order: StoreOrder) =>
  normalizePhone(`+${(order.customer.whatsapp ?? '').replace(/\D/g, '')}`);

async function contactByPhone(tx: Tx, companyId: string, phone: string): Promise<string | null> {
  const phones = phoneVariants(phone);
  const jids = phones.map((p) => `${p}@s.whatsapp.net`);
  const rows = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.companyId, companyId),
        or(inArray(contacts.phone, phones), inArray(contacts.jid, jids)),
      ),
    );
  const merged = (await contactsByWaIds(tx, companyId, jids)).map((m) => m.contact);
  const onWhatsApp = (c: { jid: string | null; lid: string | null }) => (c.jid || c.lid ? 0 : 1);
  const [first] = [...rows, ...merged].sort(
    (a, b) =>
      onWhatsApp(a) - onWhatsApp(b) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return first?.id ?? null;
}

/**
 * Another order of the same buyer has no contact. An order whose buyer has a phone always gets one, so
 * that contact was deleted, or the order names one that was (73-store-check criterion 2a).
 */
async function buyerWasDeleted(tx: Tx, s: StoreRow, order: StoreOrder): Promise<boolean> {
  const phone = buyerPhone(order);
  const { email } = order.customer;
  const customer = (key: string) => sql`${storeOrders.data} -> 'customer' ->> ${key}`;
  const same = or(
    ...(phone
      ? [
          inArray(
            sql<string>`regexp_replace(${customer('whatsapp')}, '[^0-9]', '', 'g')`,
            phoneVariants(phone),
          ),
        ]
      : []),
    ...(email ? [sql`lower(${customer('email')}) = lower(${email})`] : []),
  );
  if (!same) return false;
  const [r] = await tx
    .select({ id: storeOrders.id })
    .from(storeOrders)
    .where(
      and(
        eq(storeOrders.companyId, s.companyId),
        isNull(storeOrders.contactId),
        // one without a phone never had a contact, and says nothing of who shares its e-mail
        sql`length(regexp_replace(${customer('whatsapp')}, '[^0-9]', '', 'g')) between 8 and 15`,
        same,
      ),
    )
    .limit(1);
  return !!r;
}

/** A buyer nobody knew (criterion 11); null without a phone that WhatsApp could have. */
async function createBuyer(tx: Tx, s: StoreRow, order: StoreOrder): Promise<string | null> {
  const phone = buyerPhone(order);
  if (!phone) return null;
  const of = { agencyId: s.agencyId, companyId: s.companyId };
  const [c] = await tx
    .insert(contacts)
    .values({
      ...of,
      name: order.customer.name,
      phone,
      source: 'store',
      customFields: await emailFields(tx, s, order.customer.email),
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

const storeLabel = (s: StoreRow) => s.storeName ?? new URL(s.baseUrl).hostname;

/** The buyer's e-mail in the field the company chose, when it is still there and takes it. */
async function emailFields(tx: Tx, s: StoreRow, email: string | null) {
  if (!email || !s.emailField) return {};
  const [field] = await tx
    .select({ type: customFields.type })
    .from(customFields)
    .where(and(eq(customFields.companyId, s.companyId), eq(customFields.key, s.emailField)));
  if (field?.type !== 'email') return {};
  const parsed = parseFieldValue({ type: 'email', options: [] }, email);
  return parsed.ok && parsed.value !== null ? { [s.emailField]: parsed.value } : {};
}

// ------------------------------------------------------------------ reading

export interface OrderView {
  id: string;
  number: number;
  status: string;
  stage: string | null;
  /** Paid, and somebody gave up: it shows as being canceled (criterion 17). */
  canceling: boolean;
  test: boolean;
  orderedAt: string;
  items: { name: string | null; variant: string | null; quantity: number | null }[];
  totalCents: number | null;
  payment: string | null;
  delivery: string | null;
  tracking: StoreOrder['tracking'];
  refund: StoreOrder['refund'];
  panelUrl: string | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
  via: OrderVia | null;
  /** Who bought, as the store knows them. */
  buyer: StoreOrder['customer'];
  /** The deal of its sale, while it exists. */
  dealId: string | null;
}

export interface OrderPage {
  /** The company's store, on or off; its name is null until a good read of it. */
  store: { name: string | null } | null;
  items: OrderView[];
  total: number;
  /** Orders of the same scope that are still going on (criterion 15). */
  active: number;
  /** Of the whole company (criterion 20). */
  unlinked: number;
  page: number;
  pageSize: number;
}

const goingOn = sql`(${storeOrders.status} = 'awaiting_payment'
  or (${storeOrders.status} = 'paid' and coalesce(${storeOrders.data} ->> 'stage', '') <> 'delivered'))`;

/** Which order of a sale speaks for it (criterion 21): the first in this order. */
const saleRank = sql`case
  when o.status = 'paid' then 0
  when o.status = 'awaiting_payment' then 1
  when o.status = 'canceled' and o.was_paid then 2
  else 3 end, o.ordered_at desc, o.number desc`;

/**
 * The orders of a deal's sale since it began in its present store: one that starts over in another
 * store leaves the old one's orders behind.
 */
const ofSale = (deal: SQL, company: SQL) => sql`
  o.company_id = ${company} and o.sale_id = ${deal}::text
  and o.received_at >= coalesce(
    (select r.started_at from deal_sales r where r.deal_id = ${deal}), '-infinity')`;

/** Whether a company has a store, which is what shows orders and their filters (criteria 20, 26). */
export async function companyStore(tx: Tx, companyId: string): Promise<OrderPage['store']> {
  const [s] = await tx
    .select({ name: stores.storeName })
    .from(stores)
    .where(eq(stores.companyId, companyId));
  return s ?? null;
}

export type OrderScope =
  { contactId: string } | { dealId: string } | { companyId: string; unlinked?: boolean };

export async function listOrders(
  tx: Tx,
  actor: Actor,
  scope: OrderScope,
  pageNumber = 1,
): Promise<OrderPage> {
  const page = Math.max(1, Math.floor(pageNumber));
  const { companyId, where } = await scopeOf(tx, actor, scope);
  const [n] = await tx
    .select({ total: count(), active: sql<number>`(count(*) filter (where ${goingOn}))::int` })
    .from(storeOrders)
    .where(where);
  const [u] = await tx
    .select({ n: count() })
    .from(storeOrders)
    .where(and(eq(storeOrders.companyId, companyId), isNull(storeOrders.contactId)));
  const rows = await tx
    .select({
      o: storeOrders,
      contact: { id: contacts.id, name: contacts.name, phone: contacts.phone },
      dealId: deals.id,
    })
    .from(storeOrders)
    .leftJoin(contacts, eq(contacts.id, storeOrders.contactId))
    .leftJoin(
      deals,
      and(
        eq(sql`${deals.id}::text`, storeOrders.saleId),
        eq(deals.companyId, storeOrders.companyId),
      ),
    )
    .where(where)
    .orderBy(desc(storeOrders.orderedAt), desc(storeOrders.number), asc(storeOrders.id))
    .limit(ORDER_PAGE)
    .offset((page - 1) * ORDER_PAGE);
  return {
    store: await companyStore(tx, companyId),
    items: rows.map((r) => toView(r.o, r.contact, r.dealId)),
    total: n?.total ?? 0,
    active: n?.active ?? 0,
    unlinked: u?.n ?? 0,
    page,
    pageSize: ORDER_PAGE,
  };
}

async function scopeOf(tx: Tx, actor: Actor, scope: OrderScope) {
  if ('companyId' in scope) {
    assertMember(actor, scope.companyId);
    const where = and(
      eq(storeOrders.companyId, scope.companyId),
      ...(scope.unlinked ? [isNull(storeOrders.contactId)] : []),
    );
    return { companyId: scope.companyId, where };
  }
  const [r] =
    'contactId' in scope
      ? await tx
          .select({ companyId: contacts.companyId })
          .from(contacts)
          .where(eq(contacts.id, scope.contactId))
      : await tx
          .select({ companyId: deals.companyId })
          .from(deals)
          .where(eq(deals.id, scope.dealId));
  if (!r) throw new InboxError(404, 'not_found');
  assertMember(actor, r.companyId);
  const { companyId } = r;
  const where =
    'contactId' in scope
      ? and(eq(storeOrders.companyId, companyId), eq(storeOrders.contactId, scope.contactId))
      : sql`${storeOrders.id} = (select o.id from store_orders o
          where ${ofSale(sql`${scope.dealId}::uuid`, sql`${companyId}::uuid`)}
          order by ${saleRank} limit 1)`;
  return { companyId, where };
}

function toView(o: Row, contact: OrderView['contact'], dealId: string | null): OrderView {
  const data = o.data as StoreOrder;
  return {
    id: o.id,
    number: o.number,
    status: o.status,
    stage: data.stage,
    canceling: o.status === 'paid' && o.withdrawalAskedAt !== null,
    test: data.test,
    orderedAt: o.orderedAt.toISOString(),
    items: data.items.map(({ name, variant, quantity }) => ({ name, variant, quantity })),
    totalCents: data.totalCents,
    payment: data.payment,
    delivery: data.delivery,
    tracking: data.tracking,
    refund: data.refund,
    panelUrl: data.panelUrl,
    contact: contact?.id ? contact : null,
    via: o.contactVia as OrderVia | null,
    buyer: data.customer,
    dealId,
  };
}

/** What the store page says of the orders (criterion 6). */
export interface OrdersStatus {
  receivedAt: string | null;
  /** Only while it is newer than the last order. */
  refused: { at: string; code: string } | null;
}

export async function ordersStatus(
  tx: Tx,
  a: AiActor,
  companyId: string,
): Promise<OrdersStatus | null> {
  if (a.roleIn(companyId) !== 'admin') throw new InboxError(403, 'forbidden');
  const [s] = await tx.select().from(stores).where(eq(stores.companyId, companyId));
  if (!s) return null;
  // of a message, never of a check: a wrong secret must not look right because the check works
  const { refusedAt, refusedCode, heardAt } = s;
  const news = refusedAt && refusedCode && (!heardAt || refusedAt > heardAt);
  return {
    receivedAt: heardAt?.toISOString() ?? null,
    refused: news ? { at: refusedAt.toISOString(), code: refusedCode } : null,
  };
}

// ------------------------------------------------------------------ linking by hand

/** `PUT /store-orders/:id/contact` (criterion 13). */
export async function linkOrder(
  tx: Tx,
  actor: Actor,
  id: string,
  contactId: string,
): Promise<OrderChanged & { before: string | null }> {
  const [seen] = await tx
    .select({ companyId: storeOrders.companyId })
    .from(storeOrders)
    .where(eq(storeOrders.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertMember(actor, seen.companyId);
  await lockContacts(tx, seen.companyId);
  const [o] = await tx.select().from(storeOrders).where(eq(storeOrders.id, id)).for('update');
  const [c] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.companyId, seen.companyId)));
  if (!o || !c) throw new InboxError(404, 'not_found');
  await tx
    .update(storeOrders)
    .set({ contactId: c.id, contactVia: 'person' })
    .where(eq(storeOrders.id, id));
  const of = { agencyId: o.agencyId, companyId: o.companyId };
  if (o.contactId !== c.id) {
    await audit(tx, actor, {
      ...of,
      action: 'store_order.link',
      targetType: 'contact',
      targetId: c.id,
      detail: { number: o.number },
    });
  }
  const dealId = await dealIdOf(tx, o.companyId, o.saleId);
  return { ...of, contactId: c.id, before: o.contactId, ...(dealId ? { dealId } : {}) };
}

// ------------------------------------------------------------------ won and not paid (criteria 23-25)

export type DealPayment = 'unpaid' | 'canceled';

/** The filter of the board over `deals d`. */
export function paymentSql(payment: DealPayment): SQL {
  const best = (test: SQL) => sql`exists (select 1 from (
      select o.status, o.was_paid from store_orders o
      where ${ofSale(sql`d.id`, sql`d.company_id`)}
      order by ${saleRank} limit 1
    ) best where ${test})`;
  const canceled = sql`best.status = 'canceled' and best.was_paid`;
  if (payment === 'canceled') return sql`(d.status = 'won' and ${best(canceled)})`;
  return sql`(d.status = 'won' and d.received_cents is null
    and exists (select 1 from deal_sales r where r.deal_id = d.id and r.won
      and coalesce(r.state, '') <> 'ordered')
    and not ${best(sql`best.status = 'paid' or (${canceled})`)})`;
}
