import type { StoreOrder } from '@superbaileys/store/contract';
import { and, asc, count, desc, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import { assertMember } from './contacts.js';
import { type Actor, InboxError, type InboxTenant } from './inbox.js';
import { erasedUntil, type PersonKeys } from './person-keys.js';
import { phoneVariants } from './phone.js';
import { contacts, deals, erasures, storeOrders, stores } from './schema.js';
import {
  contactById,
  contactByPhone,
  contactsByEmail,
  createBuyer,
  lockContacts,
  storePhone,
} from './store-people.js';
import { openReceiveSecret } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// Orders of the workspace's store (71-store-orders, AD-090): what a signed message writes, whose order it
// is, and what the screens read. An order never changes a deal. Locks, in this order: the store
// (shared), the contacts of the workspace, the order.

export const ORDER_PAGE = 20;
/** The longest wait for the contacts, which an import may hold (criterion 8). */
const LOCK_WAIT = '5s';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = typeof storeOrders.$inferSelect;
type StoreRow = typeof stores.$inferSelect;
export type OrderVia = 'contact' | 'sale' | 'phone' | 'email' | 'created' | 'person' | 'erased';

/** What an order keeps of a buyer who was erased (93-privacy criterion 7, AD-113): nothing. */
export const NO_BUYER = {
  customer: { name: null, whatsapp: null, email: null },
  tracking: null,
} satisfies Partial<StoreOrder>;

// ------------------------------------------------------------------ receiving

/** Whose store a message is for; null for an unknown one or a suspended tenant (criterion 3). */
export async function storeForCall(db: Db, id: string): Promise<InboxTenant | null> {
  if (!UUID.test(id)) return null;
  const [r] = await db.execute<{ workspace_id: string }>(
    sql`select workspace_id from store_for_call(${id}::uuid)`,
  );
  return r ? { workspaceId: r.workspace_id } : null;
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
  /** The deal of its sale, when it is one of the workspace. */
  dealId?: string;
  /** A contact was made for it. */
  created?: boolean;
}

/** Keeps the newest version of an order (criteria 5, 8-12); null when there is nothing to do. */
export async function receiveOrder(
  tx: Tx,
  seen: StoreToReceive,
  order: StoreOrder,
  o: { byCheck?: boolean; personKeys?: PersonKeys | undefined } = {},
): Promise<OrderChanged | null> {
  await tx.execute(sql`select set_config('lock_timeout', ${LOCK_WAIT}, true)`);
  // before the store: an erasure ends the sales of a deal, which reads the store
  const erased = await erasedBuyer(tx, seen.id, order, o.personKeys);
  const [s] = await tx.select().from(stores).where(eq(stores.id, seen.id)).for('share');
  // another address or secret since the signature was checked: the store tries again
  if (!s?.active || s.revision !== seen.revision) throw new InboxError(503, 'store_changed');
  await lockContacts(tx, s.workspaceId);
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
  const link = await contactFor(tx, s, order, old, !!o.byCheck, erased);
  const { number, version, status, createdAt, saleId, contactId: _, ...told } = order;
  const sent = { ...told, currency: order.currency ?? (old ? currencyOf(old) : s.currency) };
  const data = link.via === 'erased' ? { ...sent, ...NO_BUYER } : sent;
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
      workspaceId: s.workspaceId,
      storeId: s.id,
      number,
      ...set,
    });
  }
  const dealId = await dealIdOf(tx, s.workspaceId, saleId);
  return {
    workspaceId: s.workspaceId,
    ...(link.contactId ? { contactId: link.contactId } : {}),
    ...(dealId ? { dealId } : {}),
    ...(link.via === 'created' && !old?.contactVia ? { created: true } : {}),
  };
}

/** What the amounts of an order are in: one kept before it was written is in reais (AD-147). */
export const currencyOf = (o: Pick<Row, 'data'>): string =>
  (o.data as Partial<StoreOrder>).currency ?? 'BRL';

/** Whether the buyer was erased, at their request, after placing this order (93-privacy criterion 12). */
async function erasedBuyer(
  tx: Tx,
  storeId: string,
  order: StoreOrder,
  personKeys: PersonKeys | undefined,
): Promise<boolean> {
  const [s] = await tx
    .select({ workspaceId: stores.workspaceId })
    .from(stores)
    .where(eq(stores.id, storeId));
  if (!s) return false;
  const phone = buyerPhone(order);
  const until = await erasedUntil(tx, s.workspaceId, personKeys, [
    ...(phone ? phoneVariants(phone).map((p) => `${p}@s.whatsapp.net`) : []),
    order.customer.email,
  ]);
  const placed = Date.parse(order.createdAt);
  if ([...until.values()].some((at) => placed <= at.getTime())) return true;
  if (!order.contactId || !UUID.test(order.contactId)) return false;
  const [named] = await tx
    .select({ at: erasures.erasedAt })
    .from(erasures)
    .where(
      and(
        eq(erasures.workspaceId, s.workspaceId),
        eq(erasures.contactId, order.contactId),
        eq(erasures.kind, 'request'),
      ),
    );
  return !!named && placed <= named.at.getTime();
}

async function dealIdOf(tx: Tx, workspaceId: string, saleId: string | null) {
  if (!saleId || !UUID.test(saleId)) return null;
  const [d] = await tx
    .select({ id: deals.id })
    .from(deals)
    .where(and(eq(deals.id, saleId), eq(deals.workspaceId, workspaceId)));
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
  erased: boolean,
): Promise<Link> {
  const before: Link = {
    contactId: old?.contactId ?? null,
    via: (old?.contactVia ?? null) as OrderVia | null,
  };
  // a later version of it does not bring the buyer back
  if (before.via === 'erased') return before;
  // what it had stays, and a person's choice even when that contact is gone (criteria 12, 13)
  if (before.contactId || before.via === 'person') return before;
  const found = await knownContact(tx, s, order);
  if (found) return found;
  if (erased) return { contactId: null, via: 'erased' };
  // it had a contact, or names one that no longer exists: nobody is made again
  if (before.via || order.contactId) return before;
  // a check reads years of orders: whoever was deleted here since then stays deleted
  if (byCheck && (await buyerWasDeleted(tx, s, order))) return before;
  const phone = buyerPhone(order);
  // nobody is made without a phone that WhatsApp could have
  const created = phone && (await createBuyer(tx, s, { ...order.customer, phone }));
  return created ? { contactId: created, via: 'created' } : before;
}

/** The first match wins (criterion 10). The caller holds the contacts. */
async function knownContact(tx: Tx, s: StoreRow, order: StoreOrder): Promise<Link | null> {
  const { workspaceId } = s;
  const named = await contactById(tx, workspaceId, order.contactId);
  if (named) return { contactId: named, via: 'contact' };
  if (order.saleId && UUID.test(order.saleId)) {
    const [d] = await tx
      .select({ contactId: deals.contactId })
      .from(deals)
      .where(and(eq(deals.id, order.saleId), eq(deals.workspaceId, workspaceId)));
    if (d) return { contactId: d.contactId, via: 'sale' };
  }
  const phone = buyerPhone(order);
  if (phone) {
    const contactId = await contactByPhone(tx, workspaceId, phone);
    if (contactId) return { contactId, via: 'phone' };
  }
  // two people may share an address: neither is chosen
  const [one, two] = await contactsByEmail(tx, s, order.customer.email);
  return one && !two ? { contactId: one, via: 'email' } : null;
}

const buyerPhone = (order: StoreOrder) => storePhone(order.customer.whatsapp);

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
        eq(storeOrders.workspaceId, s.workspaceId),
        isNull(storeOrders.contactId),
        // one without a phone never had a contact, and says nothing of who shares its e-mail
        sql`length(regexp_replace(${customer('whatsapp')}, '[^0-9]', '', 'g')) between 8 and 15`,
        same,
      ),
    )
    .limit(1);
  return !!r;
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
  /** What its amounts are in. */
  currency: string;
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
  /** The workspace's store, on or off; its name is null until a good read of it. */
  store: { name: string | null } | null;
  items: OrderView[];
  total: number;
  /** Orders of the same scope that are still going on (criterion 15). */
  active: number;
  /** Of the whole workspace (criterion 20). */
  unlinked: number;
  page: number;
  pageSize: number;
}

/** Over `store_orders` by its own name. */
export const goingOn = sql`(${storeOrders.status} = 'awaiting_payment'
  or (${storeOrders.status} = 'paid' and coalesce(${storeOrders.data} ->> 'stage', '') <> 'delivered'))`;

/** Which order of a sale speaks for it (criterion 21): the first in this order. */
export const saleRank = sql`case
  when o.status = 'paid' then 0
  when o.status = 'awaiting_payment' then 1
  when o.status = 'canceled' and o.was_paid then 2
  else 3 end, o.ordered_at desc, o.number desc`;

/**
 * The orders of a deal's sale since it began in its present store: one that starts over in another
 * store leaves the old one's orders behind.
 */
export const ofSale = (deal: SQL, workspace: SQL) => sql`
  o.workspace_id = ${workspace} and o.sale_id = ${deal}::text
  and o.received_at >= coalesce(
    (select r.started_at from deal_sales r where r.deal_id = ${deal}), '-infinity')`;

/**
 * The order of a deal's sale was canceled after it was paid, and no money is left to give back: nothing is
 * open between them any more (111-deal-actions criterion 9). Money received outside the store is given back
 * by hand, so only the store's word closes it. The store may stop naming the order by then.
 */
export const saleReturned = (deal: SQL, workspace: SQL) => sql`exists (
  select 1 from deal_sales q join store_orders o on ${ofSale(deal, workspace)}
  where q.deal_id = ${deal} and q.state in ('ordered', 'canceled')
    and (o.number::text = q.order_number or (q.order_number is null and q.state = 'canceled'))
    and o.status = 'canceled' and o.was_paid
    and coalesce(o.data -> 'refund' ->> 'state', case when jsonb_typeof(o.data -> 'refund') = 'object'
      or o.data ->> 'payment' = 'outside' then 'unknown' else 'done' end) = 'done')`;

/** What the order that speaks for a sale says of its money; null when none arrived (79-store-sales). */
export async function saleOrderState(
  tx: Tx,
  sale: { dealId: string; workspaceId: string },
): Promise<'paid' | 'given_back' | null> {
  const [o] = await tx.execute<{ status: string; was_paid: boolean }>(sql`
    select o.status, o.was_paid from store_orders o
    where ${ofSale(sql`${sale.dealId}::uuid`, sql`${sale.workspaceId}::uuid`)}
    order by ${saleRank} limit 1`);
  if (o?.status === 'paid') return 'paid';
  return o?.status === 'canceled' && o.was_paid ? 'given_back' : null;
}

/** Whether a workspace has a store, which is what shows orders and their filters (criteria 20, 26). */
export async function workspaceStore(tx: Tx, workspaceId: string): Promise<OrderPage['store']> {
  const [s] = await tx
    .select({ name: stores.storeName })
    .from(stores)
    .where(eq(stores.workspaceId, workspaceId));
  return s ?? null;
}

export type OrderScope =
  { contactId: string } | { dealId: string } | { workspaceId: string; unlinked?: boolean };

export async function listOrders(
  tx: Tx,
  actor: Actor,
  scope: OrderScope,
  pageNumber = 1,
): Promise<OrderPage> {
  const page = Math.max(1, Math.floor(pageNumber));
  const { workspaceId, where } = await scopeOf(tx, actor, scope);
  const [n] = await tx
    .select({ total: count(), active: sql<number>`(count(*) filter (where ${goingOn}))::int` })
    .from(storeOrders)
    .where(where);
  const [u] = await tx
    .select({ n: count() })
    .from(storeOrders)
    .where(and(eq(storeOrders.workspaceId, workspaceId), nobodyYet));
  const items = await orderViews(tx, where, {
    limit: ORDER_PAGE,
    offset: (page - 1) * ORDER_PAGE,
  });
  return {
    store: await workspaceStore(tx, workspaceId),
    items,
    total: n?.total ?? 0,
    active: n?.active ?? 0,
    unlinked: u?.n ?? 0,
    page,
    pageSize: ORDER_PAGE,
  };
}

/** `GET /store-orders/:id`: one order, for a screen that has it open (92-sales-tabs criterion 9). */
export async function readOrder(tx: Tx, actor: Actor, id: string): Promise<OrderView> {
  const [o] = await tx
    .select({ workspaceId: storeOrders.workspaceId })
    .from(storeOrders)
    .where(eq(storeOrders.id, id));
  if (!o) throw new InboxError(404, 'not_found');
  assertMember(actor, o.workspaceId);
  const [view] = await orderViews(tx, eq(storeOrders.id, id));
  if (!view) throw new InboxError(404, 'not_found');
  return view;
}

/** Orders as the screens show them, newest first. */
export async function orderViews(
  tx: Tx,
  where: SQL | undefined,
  of?: { limit: number; offset: number },
): Promise<OrderView[]> {
  const query = tx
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
        eq(deals.workspaceId, storeOrders.workspaceId),
      ),
    )
    .where(where)
    .orderBy(desc(storeOrders.orderedAt), desc(storeOrders.number), asc(storeOrders.id))
    .$dynamic();
  const rows = await (of ? query.limit(of.limit).offset(of.offset) : query);
  return rows.map((r) => toView(r.o, r.contact, r.dealId));
}

/** Without a contact, and somebody could give it one: not when its buyer was erased. */
const nobodyYet = and(
  isNull(storeOrders.contactId),
  sql`${storeOrders.contactVia} is distinct from 'erased'`,
);

async function scopeOf(tx: Tx, actor: Actor, scope: OrderScope) {
  if ('workspaceId' in scope) {
    assertMember(actor, scope.workspaceId);
    const where = and(
      eq(storeOrders.workspaceId, scope.workspaceId),
      ...(scope.unlinked ? [nobodyYet] : []),
    );
    return { workspaceId: scope.workspaceId, where };
  }
  const [r] =
    'contactId' in scope
      ? await tx
          .select({ workspaceId: contacts.workspaceId })
          .from(contacts)
          .where(eq(contacts.id, scope.contactId))
      : await tx
          .select({ workspaceId: deals.workspaceId })
          .from(deals)
          .where(eq(deals.id, scope.dealId));
  if (!r) throw new InboxError(404, 'not_found');
  assertMember(actor, r.workspaceId);
  const { workspaceId } = r;
  const where =
    'contactId' in scope
      ? and(eq(storeOrders.workspaceId, workspaceId), eq(storeOrders.contactId, scope.contactId))
      : sql`${storeOrders.id} = (select o.id from store_orders o
          where ${ofSale(sql`${scope.dealId}::uuid`, sql`${workspaceId}::uuid`)}
          order by ${saleRank} limit 1)`;
  return { workspaceId, where };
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
    currency: currencyOf(o),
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
  workspaceId: string,
): Promise<OrdersStatus | null> {
  if (a.roleIn(workspaceId) !== 'admin') throw new InboxError(403, 'forbidden');
  const [s] = await tx.select().from(stores).where(eq(stores.workspaceId, workspaceId));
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
    .select({ workspaceId: storeOrders.workspaceId })
    .from(storeOrders)
    .where(eq(storeOrders.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  assertMember(actor, seen.workspaceId);
  await lockContacts(tx, seen.workspaceId);
  const [o] = await tx.select().from(storeOrders).where(eq(storeOrders.id, id)).for('update');
  const [c] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, seen.workspaceId)));
  if (!o || !c) throw new InboxError(404, 'not_found');
  // who bought was erased: nobody is put there again (93-privacy criterion 7)
  if (o.contactVia === 'erased') throw new InboxError(409, 'order_erased');
  await tx
    .update(storeOrders)
    .set({ contactId: c.id, contactVia: 'person' })
    .where(eq(storeOrders.id, id));
  const of = { workspaceId: o.workspaceId };
  if (o.contactId !== c.id) {
    await audit(tx, actor, {
      ...of,
      action: 'store_order.link',
      targetType: 'contact',
      targetId: c.id,
      detail: { number: o.number },
    });
  }
  const dealId = await dealIdOf(tx, o.workspaceId, o.saleId);
  return { ...of, contactId: c.id, before: o.contactId, ...(dealId ? { dealId } : {}) };
}
