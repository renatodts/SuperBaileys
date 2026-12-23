import { randomUUID } from 'node:crypto';
import type { SaleEvent, StoreLimits, StoreSale } from '@superbaileys/store/contract';
import { and, asc, desc, eq, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Db, Tx } from './client.js';
import { assertMember } from './contacts.js';
import { currentSale, saleValue } from './deal-terms.js';
import { checkConversation } from './deals.js';
import {
  type Actor,
  canAct,
  InboxError,
  ownerName,
  type PostResult,
  postMessage,
} from './inbox.js';
import type { DealChanged } from './pipelines.js';
import {
  auditLog,
  contacts,
  conversations,
  dealItems,
  dealSales,
  deals,
  messages,
  storeContacts,
  storeMessages,
  storeRequests,
  stores,
} from './schema.js';
import { type ContactTicket, contactData, contactView, type StoreEyes } from './store-contacts.js';
import { noteWaiting } from './store-events.js';
import { addressesOf, hashOfLink, type MessageTicket } from './store-messages.js';
import { saleReturned } from './store-orders.js';
import {
  CONTACTS,
  failMessage,
  givesUp,
  LEASE_MS,
  later,
  MESSAGES,
  SALES,
  type SaleFailure,
  saleBackoffMs,
  TRY_NOW,
  unsettled,
} from './store-outbox.js';
import {
  activeStore,
  lockOwnStore,
  NO_HOLD,
  openLink,
  type StoreToRead,
  type StoreToSend,
  sealLink,
  toSend,
} from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// A won deal in the company's store (70-store-sale-link S3 and S4, AD-089). The trigger
// `track_deal_sale` writes what must be told; here it is taken, sent, answered and shown. Locks: the
// deal, then its sale; the store, shared, before both or between them.
// The link is a key: only `dealSale` and `sendSaleLink` open it, and nothing here logs it.

type SaleRow = typeof dealSales.$inferSelect;

const givesUpSale = givesUp(dealSales);
const unsettledSale = unsettled(dealSales);

// ------------------------------------------------------------------ the queue

export interface StoreRef {
  agencyId: string;
  companyId: string;
  storeId: string;
}

/** Stores with something to send now, over every tenant; ids only. */
export async function storesToSend(db: Db): Promise<StoreRef[]> {
  const rows = await db.execute<{ agency_id: string; company_id: string; store_id: string }>(
    sql`select agency_id, company_id, store_id from stores_to_send()`,
  );
  return [...rows].map((r) => ({
    agencyId: r.agency_id,
    companyId: r.company_id,
    storeId: r.store_id,
  }));
}

/** Whether a deal of the company may be news for its store: only then is a sweep asked for. */
export async function sendsSales(tx: Tx, companyId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: stores.id })
    .from(stores)
    .where(and(eq(stores.companyId, companyId), eq(stores.active, true), eq(stores.sending, true)));
  return rows.length > 0;
}

/** The connection a sweep sends with; null when the store is off or waiting. */
export async function storeForSweep(
  tx: Tx,
  cipher: AuthCipher,
  storeId: string,
): Promise<StoreToSend | null> {
  const [row] = await tx
    .select()
    .from(stores)
    .where(
      and(
        eq(stores.id, storeId),
        eq(stores.active, true),
        // what became of the store's own messages goes also while won deals do not (AD-098)
        sql`(${stores.sending} or ${stores.tellMessagesSince} is not null)`,
        sql`(${stores.holdUntil} is null or ${stores.holdUntil} <= clock_timestamp())`,
      ),
    );
  return row ? toSend(cipher, row) : null;
}

/** Keeps the limits a sweep read, for the discount of the deals (criterion 4). */
export async function saveStoreLimits(
  tx: Tx,
  store: StoreToRead,
  info: { name: string; limits: StoreLimits },
): Promise<void> {
  await tx
    .update(stores)
    .set({ limits: info.limits, storeName: info.name })
    .where(
      and(
        eq(stores.id, store.id),
        eq(stores.revision, store.revision),
        sql`(${stores.limits} is distinct from ${JSON.stringify(info.limits)}::jsonb
          or ${stores.storeName} is distinct from ${info.name})`,
      ),
    );
}

/** One version of one sale, taken to be sent. */
export interface SaleTicket {
  dealId: string;
  version: number;
  messageId: string;
  startedAt: Date;
  event: SaleEvent;
}

/** The message of a sale as it is now. */
export async function saleEvent(tx: Tx, r: SaleRow, s: StoreEyes): Promise<SaleEvent> {
  if (!r.won) return { type: 'sale.lost', data: { id: r.dealId, version: r.version } };
  const [found] = await tx
    .select({ deal: deals, view: contactView(s) })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .where(eq(deals.id, r.dealId));
  if (!found) throw new Error('won sale without its deal');
  const { deal: d, view } = found;
  const items = await saleItems(tx, r.dealId);
  return {
    type: 'sale.won',
    data: {
      id: r.dealId,
      version: r.version,
      contact: { id: d.contactId, ...contactData(view) },
      items: items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
      discountCents: d.discountCents,
      ...(d.shippingCents !== null ? { shippingCents: d.shippingCents } : {}),
      received: d.receivedCents !== null,
      ...(d.receivedCents !== null ? { receivedCents: d.receivedCents } : {}),
      ...(r.requestId ? { requestId: r.requestId } : {}),
      renewedAt: r.renewedAt?.toISOString() ?? null,
      linkSentAt: r.linkSentAt?.toISOString() ?? null,
    },
  };
}

/** The products in the order the store gets them, which is how it names a wrong one. */
const saleItems = (tx: Tx, dealId: string) =>
  tx
    .select()
    .from(dealItems)
    .where(eq(dealItems.dealId, dealId))
    .orderBy(asc(dealItems.position), asc(dealItems.id));

/**
 * A sale takes its contact's data with it, so the store may know that person from then on
 * (72-store-contacts criterion 10a). The contact is marked before its sale is locked, and a sale whose
 * contact could not be marked waits for the next look: a merge locks both in the other order.
 */
async function markBuyer(tx: Tx, storeId: string): Promise<void> {
  await tx.execute(sql`
    update store_contacts set tried_at = clock_timestamp()
    where contact_id = (
      select t.contact_id from deal_sales r
        join deals d on d.id = r.deal_id
        join stores s on s.id = r.store_id
        join store_contacts t on t.contact_id = d.contact_id
      where r.store_id = ${storeId}::uuid and r.won and r.settled_version < r.version
        and r.next_at <= clock_timestamp() and r.started_at >= s.site_since and t.tried_at is null
      order by r.tried_at asc nulls first, r.next_at
      limit 1 for update of t skip locked)`);
}
export const buyerMarked = sql`(not ${dealSales.won} or not exists (
  select 1 from deals d join store_contacts t on t.contact_id = d.contact_id
  where d.id = ${dealSales.dealId} and t.tried_at is null))`;

/**
 * Takes the next sale of a store for one attempt (criteria 11, 16): its newest version, with the
 * message id every attempt of that version has. Another worker skips it until the lease ends. Null
 * when nothing is due, or the store changed since the sweep began.
 */
export async function claimSale(tx: Tx, store: StoreToRead): Promise<SaleTicket | null> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(
      and(
        eq(stores.id, store.id),
        eq(stores.revision, store.revision),
        eq(stores.active, true),
        eq(stores.sending, true),
      ),
    )
    .for('share');
  if (!s) return null;
  // one that was lost before it ever left: the store has nothing to hear
  await tx
    .update(dealSales)
    .set({ settledVersion: dealSales.version })
    .where(
      and(
        inArray(
          dealSales.dealId,
          tx
            .select({ id: dealSales.dealId })
            .from(dealSales)
            .where(
              and(
                eq(dealSales.storeId, s.id),
                unsettledSale,
                eq(dealSales.won, false),
                isNull(dealSales.triedAt),
              ),
            )
            .for('update', { skipLocked: true }),
        ),
      ),
    );
  await markBuyer(tx, s.id);
  const [r] = await tx
    .select()
    .from(dealSales)
    .where(
      and(
        eq(dealSales.storeId, s.id),
        buyerMarked,
        unsettledSale,
        lte(dealSales.nextAt, sql`clock_timestamp()`),
        sql`${dealSales.startedAt} >= ${stores.siteSince}`,
        eq(stores.id, s.id),
      ),
    )
    .innerJoin(stores, eq(stores.id, dealSales.storeId))
    .orderBy(sql`${dealSales.triedAt} asc nulls first`, asc(dealSales.nextAt))
    .limit(1)
    .for('update', { of: dealSales, skipLocked: true })
    .then((rows) => rows.map((x) => x.deal_sales));
  if (!r) return null;
  // read after the lock: a change of the deal waits for it to write its version
  const event = await saleEvent(tx, r, s);
  await tx
    .update(dealSales)
    .set({ triedAt: sql`clock_timestamp()`, nextAt: later(LEASE_MS) })
    .where(eq(dealSales.dealId, r.dealId));
  return {
    dealId: r.dealId,
    version: r.version,
    messageId: r.messageId,
    startedAt: r.startedAt,
    event,
  };
}

/**
 * What the store answered (criteria 18, 25): `sent` is the ticket of an event, null for a read. The
 * deal's value follows the store's prices only while this is the sale as it stands here. Null when
 * the answer is of another moment and nothing was written.
 */
export async function applySaleAnswer(
  tx: Tx,
  cipher: AuthCipher,
  o: {
    dealId: string;
    sent: SaleTicket | null;
    sale: StoreSale | null;
    /** When the request began: an answer that began before the last one is old. */
    askedAt: Date;
  },
): Promise<DealChanged | null> {
  const [d] = await tx.select().from(deals).where(eq(deals.id, o.dealId)).for('update');
  const [r] = await tx.select().from(dealSales).where(eq(dealSales.dealId, o.dealId)).for('update');
  if (!r) return null;
  // the deal began again in the store of another address
  if (o.sent && o.sent.startedAt.getTime() !== r.startedAt.getTime()) return null;
  const { sale, sent } = o;
  const ch: DealChanged = {
    agencyId: r.agencyId,
    companyId: r.companyId,
    dealId: r.dealId,
    ...(d ? { contactId: d.contactId } : {}),
  };
  if (sale && sale.version > r.version) {
    // the store knows a newer one than this database (a restored backup): ours goes above it
    const attempts = r.attempts + 1;
    await tx
      .update(dealSales)
      .set({
        version: sale.version + 1,
        // whoever clicked over that newer one has not seen what is here (79-store-sales criterion 5)
        changedVersion: sale.version + 1,
        messageId: randomUUID(),
        attempts,
        nextAt: r.attempts === 0 ? sql`clock_timestamp()` : later(saleBackoffMs(attempts)),
        failingSince: sql`coalesce(${dealSales.failingSince}, clock_timestamp())`,
        triedAt: r.triedAt ?? sql`clock_timestamp()`,
        code: null,
        field: null,
      })
      .where(eq(dealSales.dealId, r.dealId));
    return ch;
  }
  const newest = sent?.version === r.version;
  const settles = newest
    ? {
        settledVersion: r.version,
        attempts: 0,
        nextAt: sql`clock_timestamp()`,
        failingSince: null,
        code: null,
        field: null,
      }
    : {};
  const old =
    (r.answeredAt !== null && o.askedAt < r.answeredAt) ||
    (sale !== null && sale.version < r.acceptedVersion);
  const answer = old
    ? {}
    : sale
      ? {
          acceptedVersion: sale.version,
          state: sale.state,
          problem: sale.problem,
          pending: sale.pending,
          orderNumber: sale.order,
          // what the store charges for the products as they are here, or nothing: a change of them
          // clears it, and only the answer to the newest version says it again
          itemsCents: !r.won
            ? null
            : sale.version === r.version && !sale.pending
              ? sale.itemsCents
              : r.itemsCents,
          link: sale.link === null ? null : sealLink(cipher, r.dealId, sale.link),
          // the last one stays known, so a conversation that has it still hides it
          ...(sale.link === null ? {} : { linkHash: hashOfLink(sale.link) }),
          answeredAt: o.askedAt,
        }
      : {
          acceptedVersion: sent?.version ?? r.acceptedVersion,
          state: 'canceled',
          problem: null,
          pending: false,
          orderNumber: null,
          itemsCents: null,
          link: null,
          answeredAt: o.askedAt,
        };
  const set = { ...settles, ...answer };
  if (Object.keys(set).length === 0) return null;
  await tx.update(dealSales).set(set).where(eq(dealSales.dealId, r.dealId));
  if (d && !old && sale) await followPrices(tx, d, r, sale);
  return ch;
}

/** The store charges its own prices, so the deal is worth what they give (criterion 18). */
async function followPrices(
  tx: Tx,
  d: typeof deals.$inferSelect,
  r: SaleRow,
  sale: StoreSale,
): Promise<void> {
  if (d.status !== 'won' || !r.won || sale.pending || sale.version !== r.version) return;
  const valueCents = saleValue(sale.itemsCents, d);
  if (valueCents < 0 || valueCents === d.valueCents) return;
  await tx.update(deals).set({ valueCents, updatedAt: new Date() }).where(eq(deals.id, d.id));
  const [store] = await tx
    .select({ name: stores.storeName, baseUrl: stores.baseUrl })
    .from(stores)
    .where(eq(stores.id, r.storeId));
  await audit(
    tx,
    { id: null, name: store?.name ?? new URL(store?.baseUrl ?? 'https://store').hostname },
    {
      agencyId: d.agencyId,
      companyId: d.companyId,
      action: 'deal.update',
      targetType: 'deal',
      targetId: d.id,
      detail: { changes: { valueCents: { from: d.valueCents, to: valueCents } } },
    },
  );
}

export const failSale = (tx: Tx, t: SaleTicket, f: SaleFailure): Promise<void> =>
  failMessage(tx, SALES, { ...t, id: t.dealId }, f);

/**
 * The store itself is the problem (criteria 13, 14): nothing goes to it for a while, and every sale
 * that was due shows why. `t` is the attempt that found out: it is due again with the others.
 */
export async function holdStore(
  tx: Tx,
  store: StoreToRead,
  code: string,
  t?: SaleTicket | ContactTicket | MessageTicket,
): Promise<void> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(and(eq(stores.id, store.id), eq(stores.revision, store.revision)))
    .for('update');
  // edited meanwhile: what failed is no longer the connection
  if (!s) return;
  const count = s.holdCount + 1;
  await tx
    .update(stores)
    .set({ holdCount: count, holdCode: code, holdUntil: later(saleBackoffMs(count)) })
    .where(eq(stores.id, s.id));
  const due = async (m: NonNullable<typeof t>) => {
    const [{ table, key }, id] =
      'dealId' in m
        ? [SALES, m.dealId]
        : 'contactId' in m
          ? [CONTACTS, m.contactId]
          : [MESSAGES, m.id];
    await tx
      .update(table)
      .set({ nextAt: sql`clock_timestamp()` })
      .where(and(eq(key, id), eq(table.messageId, m.messageId), unsettled(table)));
  };
  // the sales before the rest, as a message that leaves takes them (81-store-link-sent)
  if (t && 'dealId' in t) await due(t);
  await noteWaiting(tx, s, code, 'sales');
  await tx
    .update(dealSales)
    .set({
      code,
      field: null,
      failingSince: sql`coalesce(${dealSales.failingSince}, clock_timestamp())`,
      nextAt: sql`case when ${givesUpSale} then null else ${dealSales.nextAt} end`,
    })
    .where(
      and(
        eq(dealSales.storeId, s.id),
        unsettledSale,
        lte(dealSales.nextAt, sql`clock_timestamp()`),
      ),
    );
  if (t && !('dealId' in t)) await due(t);
  await noteWaiting(tx, s, code, 'contacts');
  await noteWaiting(tx, s, code, 'messages');
}

/** The store answered well: the next failure starts from one minute again. */
export async function releaseStore(tx: Tx, storeId: string): Promise<void> {
  await tx
    .update(stores)
    .set({ holdUntil: null, holdCount: 0, holdCode: null })
    .where(and(eq(stores.id, storeId), sql`${stores.holdCount} > 0`));
}

export interface StoreQueue {
  /** Sales the store has not heard of in their newest version, given up or not. */
  waiting: number;
  givenUp: number;
  /** Waiting only because nobody asked the store yet since then; null when it is not held. */
  hold: { until: string; code: string } | null;
}

/** What the store page says of the queue (criteria 2, 28). */
export async function storeQueue(tx: Tx, storeId: string): Promise<StoreQueue> {
  const [n] = await tx
    .select({
      waiting: sql<number>`(count(*) filter (where ${dealSales.nextAt} is not null))::int`,
      givenUp: sql<number>`(count(*) filter (where ${dealSales.nextAt} is null))::int`,
    })
    .from(dealSales)
    .innerJoin(stores, eq(stores.id, dealSales.storeId))
    .where(
      and(
        eq(dealSales.storeId, storeId),
        unsettledSale,
        sql`(${dealSales.won} or ${dealSales.triedAt} is not null)`,
        sql`${dealSales.startedAt} >= ${stores.siteSince}`,
      ),
    );
  const [s] = await tx
    .select({ until: stores.holdUntil, code: stores.holdCode })
    .from(stores)
    .where(eq(stores.id, storeId));
  return {
    waiting: n?.waiting ?? 0,
    givenUp: n?.givenUp ?? 0,
    hold: s?.until && s.code ? { until: s.until.toISOString(), code: s.code } : null,
  };
}

/** "Try again" of the store page: every sale that waits, those of deleted deals too (28). */
export async function retryStoreSales(tx: Tx, a: AiActor, storeId: string): Promise<StoreRef> {
  const s = await lockOwnStore(tx, a, storeId);
  await tx.update(stores).set(NO_HOLD).where(eq(stores.id, s.id));
  await tx
    .update(dealSales)
    .set(TRY_NOW)
    .where(and(eq(dealSales.storeId, s.id), unsettledSale));
  await tx
    .update(storeContacts)
    .set(TRY_NOW)
    .where(and(eq(storeContacts.storeId, s.id), unsettled(storeContacts)));
  await tx
    .update(storeMessages)
    .set(TRY_NOW)
    .where(and(eq(storeMessages.storeId, s.id), unsettled(storeMessages)));
  return { agencyId: s.agencyId, companyId: s.companyId, storeId: s.id };
}

// ------------------------------------------------------------------ the deal page

export type SaleStatus =
  /** On its way: never tried, or changed and not told yet. */
  | 'sending'
  /** Tried and it will be again. */
  | 'waiting'
  | 'given_up'
  | 'refused'
  /** The answer below is of the sale as it stands. */
  | 'settled'
  /** There is something to tell and sending is off. */
  | 'off';

export interface DealSaleView {
  won: boolean;
  status: SaleStatus;
  /** Why it waits, was given up or was refused. */
  code: string | null;
  field: string | null;
  /** The product a refusal points at. */
  product: string | null;
  nextAt: string | null;
  state: string | null;
  problem: string | null;
  pending: boolean;
  orderNumber: string | null;
  itemsCents: number | null;
  /** Only while a customer can use it (criterion 25). */
  link: string | null;
  /** The store gave it a link once: the same address works again when the deal is won again (111). */
  hadLink: boolean;
  /** Its order was canceled after it was paid, with nothing left to give back (111). */
  returned: boolean;
  answeredAt: string | null;
  can: { renew: boolean; retry: boolean; refresh: boolean };
  /** Who the link goes to; `conversationId` null when there is no conversation with them. */
  to: {
    name: string | null;
    phone: string | null;
    conversationId: string | null;
    /** Somebody else answers that conversation, so this person cannot send the link (85-deal-page). */
    heldBy: string | null;
    /** The contact has no address on WhatsApp, so nothing can be sent there (88-chat-sales-panel). */
    noWhatsapp: boolean;
  };
  /** Who sent the link last; `store` when it was somebody in the store's panel (81-store-link-sent). */
  sent: {
    by: string;
    at: string;
    conversationId: string | null;
    store: boolean;
    /** Before the link was renewed or the deal won again: the customer should hear of it (85-deal-page). */
    old: boolean;
  } | null;
  /** Who in the store's panel asked for the sale, and who gave it up (79-store-sales criterion 10). */
  asked: { created: string | null; lost: string | null };
}

async function dealOf(tx: Tx, actor: Actor, dealId: string) {
  const [d] = await tx.select().from(deals).where(eq(deals.id, dealId));
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.companyId);
  return d;
}

const settledOf = (r: SaleRow) => r.settledVersion >= r.version;
const refusedOf = (r: SaleRow) => settledOf(r) && r.code !== null;
/** What the store said is of the sale as it stands: only a send of its link may be news (81-store-link-sent). */
const answered = (r: SaleRow) => settledOf(r) || r.quietVersion === r.version;

/** Whether the customer can finish the purchase with the link right now (criterion 25). */
const usable = (r: SaleRow) =>
  r.won &&
  answered(r) &&
  !refusedOf(r) &&
  !r.pending &&
  r.problem === null &&
  (r.state === 'waiting' || r.state === 'paying') &&
  r.link !== null;

const expired = (r: SaleRow) =>
  r.won &&
  answered(r) &&
  !refusedOf(r) &&
  !r.pending &&
  r.state === 'waiting' &&
  r.problem === 'link_expired' &&
  r.orderNumber === null;

/**
 * The conversation the person has on screen, which must be of the deal's contact; without one, that of
 * the deal, or the contact's latest (criterion 24).
 */
async function conversationOf(tx: Tx, d: typeof deals.$inferSelect, asked?: string) {
  if (asked) await checkConversation(tx, d.contactId, asked);
  const rows = await tx
    .select({
      id: conversations.id,
      status: conversations.status,
      ownerType: conversations.ownerType,
      ownerUserId: conversations.ownerUserId,
    })
    .from(conversations)
    .where(eq(conversations.contactId, d.contactId))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id));
  return rows.find((r) => r.id === (asked ?? d.conversationId)) ?? rows[0] ?? null;
}

/** `data.items.2.variantId` -> the third product. */
async function productAt(tx: Tx, r: SaleRow): Promise<string | null> {
  const n = /^(?:data\.)?items\.(\d{1,4})(?:\.|$)/.exec(r.field ?? '')?.[1];
  if (n === undefined || !refusedOf(r)) return null;
  const item = (await saleItems(tx, r.dealId))[Number(n)];
  return item ? (item.variant ? `${item.name} (${item.variant})` : item.name) : null;
}

/** The last send of the link that did not fail, from here or from the store's panel (81-store-link-sent). */
async function lastSend(
  tx: Tx,
  d: typeof deals.$inferSelect,
): Promise<Omit<NonNullable<DealSaleView['sent']>, 'old'> | null> {
  const [ours] = await tx
    .select({ by: auditLog.actorName, at: auditLog.createdAt, detail: auditLog.detail })
    .from(auditLog)
    // one sent before this was kept names no message
    .leftJoin(messages, sql`${messages.id} = (${auditLog.detail}->>'messageId')::uuid`)
    .where(
      and(
        eq(auditLog.targetType, 'deal'),
        eq(auditLog.targetId, d.id),
        eq(auditLog.action, 'deal.link_send'),
        sql`${messages.status} is distinct from 'failed'`,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(1);
  const [theirs] = await tx
    .select({
      by: storeMessages.requestedBy,
      at: messages.createdAt,
      conversationId: messages.conversationId,
    })
    .from(storeMessages)
    .innerJoin(messages, eq(messages.id, storeMessages.chatMessageId))
    .where(
      and(
        eq(storeMessages.companyId, d.companyId),
        eq(storeMessages.saleId, d.id),
        eq(storeMessages.purpose, 'sale_link'),
        eq(storeMessages.status, 'sent'),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (theirs && (!ours || theirs.at > ours.at)) {
    return { ...theirs, at: theirs.at.toISOString(), store: true };
  }
  if (!ours) return null;
  const { conversationId } = ours.detail as { conversationId?: string };
  return {
    by: ours.by,
    at: ours.at.toISOString(),
    conversationId: conversationId ?? null,
    store: false,
  };
}

/** `GET /deals/:id/sale` (criteria 19, 25, 26): the only view that carries the link. */
export async function dealSale(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  dealId: string,
  conversationId?: string,
): Promise<DealSaleView | null> {
  const d = await dealOf(tx, actor, dealId);
  const r = await currentSale(tx, dealId);
  if (!r || !(r.won || r.triedAt)) return null;
  const [s] = await tx
    .select({
      on: sql<boolean>`${stores.active} and ${stores.sending}`,
      holdUntil: stores.holdUntil,
      holdCode: stores.holdCode,
    })
    .from(stores)
    .where(eq(stores.id, r.storeId));
  const [c] = await tx.select().from(contacts).where(eq(contacts.id, d.contactId));
  const sent = await lastSend(tx, d);
  const news = Math.max(r.renewedAt?.getTime() ?? 0, d.closedAt?.getTime() ?? 0);
  const chat = await conversationOf(tx, d, conversationId);
  const role = actor.roleIn(d.companyId);
  const held = !!chat && !!role && !canAct(chat, actor.id, role).reply;
  const asked = await tx
    .select({ kind: storeRequests.kind, by: storeRequests.requestedBy })
    .from(storeRequests)
    .innerJoin(deals, eq(deals.id, storeRequests.dealId))
    .where(
      and(
        eq(storeRequests.dealId, dealId),
        // the request that ended it is of the same moment; another end is somebody else's
        sql`(${storeRequests.kind} = 'create' or (${storeRequests.kind} = 'loss'
          and ${deals.status} = 'lost' and ${deals.closedAt} = ${storeRequests.createdAt}))`,
      ),
    );
  const [end] = await tx.execute<{ returned: boolean }>(
    sql`select ${saleReturned(sql`${dealId}::uuid`, sql`${d.companyId}::uuid`)} as returned`,
  );
  const returned = end?.returned === true;
  const askedTo = (kind: string) => asked.find((a) => a.kind === kind)?.by ?? null;
  // a sale the store was never asked about waits like the others while the store is held (19)
  const waits = !settledOf(r) && !!s?.holdUntil && s.holdUntil > new Date();
  const code = r.code ?? (waits ? (s?.holdCode ?? null) : null);
  const status: SaleStatus = refusedOf(r)
    ? 'refused'
    : settledOf(r) || (answered(r) && !code)
      ? 'settled'
      : !s?.on
        ? 'off'
        : r.nextAt === null
          ? 'given_up'
          : code
            ? 'waiting'
            : 'sending';
  const next =
    status === 'waiting' && r.nextAt
      ? new Date(Math.max(r.nextAt.getTime(), s?.holdUntil?.getTime() ?? 0))
      : null;
  return {
    won: r.won,
    asked: { created: askedTo('create'), lost: askedTo('loss') },
    status,
    code,
    field: r.field,
    product: await productAt(tx, r),
    nextAt: next?.toISOString() ?? null,
    state: r.state,
    problem: returned && r.problem === 'changed_after_order' ? null : r.problem,
    pending: r.pending,
    orderNumber: r.orderNumber,
    itemsCents: r.itemsCents,
    link: usable(r) && r.link ? openLink(cipher, dealId, r.link) : null,
    hadLink: r.linkHash !== null && r.acceptedVersion > 0,
    returned,
    answeredAt: r.answeredAt?.toISOString() ?? null,
    can: {
      renew: !!s?.on && expired(r),
      retry: status === 'given_up',
      refresh: answered(r) && r.acceptedVersion > 0,
    },
    to: {
      // what the panel calls the contact: this is for the attendant, not for the customer
      name: c?.name ?? null,
      phone: c?.phone ?? null,
      conversationId: chat?.id ?? null,
      heldBy: held && chat ? ((await ownerName(tx, chat.ownerUserId)) ?? '') : null,
      noWhatsapp: !(c?.jid ?? c?.lid),
    },
    sent: sent && { ...sent, old: Date.parse(sent.at) < news },
  };
}

/** The store `POST /deals/:id/sale/refresh` reads (criterion 21); null when there is no need. */
export async function saleToRefresh(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  dealId: string,
): Promise<StoreToRead | null> {
  const d = await dealOf(tx, actor, dealId);
  const r = await currentSale(tx, dealId);
  if (!r || !answered(r) || r.acceptedVersion === 0) return null;
  const store = await activeStore(tx, cipher, d.companyId);
  if (!store) throw new InboxError(409, 'store_off');
  return store;
}

async function lockSale(tx: Tx, actor: Actor, dealId: string) {
  const [d] = await tx.select().from(deals).where(eq(deals.id, dealId)).for('update');
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.companyId);
  const [r] = await tx.select().from(dealSales).where(eq(dealSales.dealId, dealId)).for('update');
  const current = r && (await currentSale(tx, dealId)) ? r : null;
  return { d, r: current };
}

const changedOf = (d: typeof deals.$inferSelect): DealChanged => ({
  agencyId: d.agencyId,
  companyId: d.companyId,
  dealId: d.id,
  contactId: d.contactId,
});

/** "Renew link" (criterion 22): the same sale in a new version, which the store answers anew. */
export async function renewSale(tx: Tx, actor: Actor, dealId: string): Promise<DealChanged> {
  const { d, r } = await lockSale(tx, actor, dealId);
  const [s] = r
    ? await tx
        .select({ on: sql<boolean>`${stores.active} and ${stores.sending}` })
        .from(stores)
        .where(eq(stores.id, r.storeId))
    : [];
  if (!r || !s?.on || !expired(r)) throw new InboxError(409, 'cannot_renew');
  await tx
    .update(dealSales)
    .set({
      ...TRY_NOW,
      version: r.version + 1,
      messageId: randomUUID(),
      renewedAt: sql`clock_timestamp()`,
    })
    .where(eq(dealSales.dealId, dealId));
  await audit(tx, actor, {
    agencyId: d.agencyId,
    companyId: d.companyId,
    action: 'deal.link_renew',
    targetType: 'deal',
    targetId: dealId,
  });
  return changedOf(d);
}

/**
 * The store of a deal stops being waited for. In a transaction of its own, before `retrySale`: a deal may be
 * locked before its store, or after it (79-store-sales), only while nobody changes the store.
 */
export async function stopWaiting(tx: Tx, actor: Actor, dealId: string): Promise<void> {
  const { companyId } = await dealOf(tx, actor, dealId);
  await tx.update(stores).set(NO_HOLD).where(eq(stores.companyId, companyId));
}

/** "Try again" of a deal that was given up (criterion 14), after `stopWaiting`. */
export async function retrySale(tx: Tx, actor: Actor, dealId: string): Promise<DealChanged> {
  const { d, r } = await lockSale(tx, actor, dealId);
  if (!r || settledOf(r) || r.nextAt !== null) throw new InboxError(409, 'cannot_retry');
  await tx.update(dealSales).set(TRY_NOW).where(eq(dealSales.dealId, dealId));
  return changedOf(d);
}

/** Never says "pay": the customer may only have to fill in where it goes. */
export const saleLinkText = (link: string) =>
  `Olá! Aqui está o link para concluir a sua compra: ${link}`;

/**
 * "Send on WhatsApp" (criterion 24): one ordinary message of the person who clicked, by the same
 * rules as answering that conversation.
 */
export async function sendSaleLink(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  dealId: string,
  clientMessageId: string,
  asked?: string,
): Promise<PostResult & { conversationId: string }> {
  const d = await dealOf(tx, actor, dealId);
  const [before] = await tx
    .select({ conversationId: messages.conversationId })
    .from(messages)
    .where(eq(messages.clientMessageId, clientMessageId));
  const r = await currentSale(tx, dealId);
  const link = r && d.status === 'won' && usable(r) && r.link && openLink(cipher, dealId, r.link);
  if (!link) throw new InboxError(409, 'no_link');
  const conversationId = before?.conversationId ?? (await conversationOf(tx, d, asked))?.id;
  if (!conversationId) throw new InboxError(409, 'no_conversation');
  const post = await postMessage(tx, conversationId, actor, {
    text: saleLinkText(link),
    clientMessageId,
  });
  if (!before) {
    // its sale is told when the message leaves (81-store-link-sent)
    await tx
      .update(messages)
      .set({ payload: sql`${messages.payload} || ${JSON.stringify({ sale: dealId })}::jsonb` })
      .where(eq(messages.id, post.messageId));
    await audit(tx, actor, {
      agencyId: d.agencyId,
      companyId: d.companyId,
      action: 'deal.link_send',
      targetType: 'deal',
      targetId: dealId,
      detail: { conversationId, messageId: post.messageId },
    });
  }
  return { ...post, conversationId };
}

// ------------------------------------------------------------------ what a model reads (criterion 27)

export const HIDDEN_LINK = '[link de compra]';
/** Replaces the company's purchase links, and those its store sent, in every text of `value`, whoever wrote them there. */
export async function hideSaleLinks<T>(tx: Tx, companyId: string, value: T): Promise<T> {
  const found = new Map<string, Set<string>>();
  const walk = (v: unknown, change: (s: string) => string): unknown => {
    if (typeof v === 'string') return change(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, change));
    if (v === null || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) {
      return v;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, change)]));
  };
  walk(value, (s) => {
    for (const reading of addressesOf(s)) {
      const hash = hashOfLink(reading);
      found.set(hash, (found.get(hash) ?? new Set()).add(reading));
    }
    return s;
  });
  if (found.size === 0) return value;
  const known = await tx
    .select({ hash: dealSales.linkHash })
    .from(dealSales)
    .where(and(eq(dealSales.companyId, companyId), inArray(dealSales.linkHash, [...found.keys()])));
  // those of the messages the store asked for (78-store-messages criterion 9)
  const asked = await tx
    .select({ hash: sql<string>`h.hash` })
    .from(storeMessages)
    .innerJoin(sql`unnest(${storeMessages.linkHashes}) as h(hash)`, sql`true`)
    .where(
      and(
        eq(storeMessages.companyId, companyId),
        sql`${storeMessages.linkHashes} <> '{}'`,
        inArray(sql`h.hash`, [...found.keys()]),
      ),
    );
  const links = [...known, ...asked]
    .flatMap((k) => [...(found.get(k.hash ?? '') ?? [])])
    .sort((a, b) => b.length - a.length);
  if (links.length === 0) return value;
  return walk(value, (s) => links.reduce((out, l) => out.replaceAll(l, HIDDEN_LINK), s)) as T;
}
