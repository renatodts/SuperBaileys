import { randomUUID } from 'node:crypto';
import { DEAL_VALUE_MAX } from '@superbaileys/bot-engine';
import type {
  LossRequest,
  SaleRequest,
  SaleWon,
  StoreLossRequest,
  StoreSaleRequest,
} from '@superbaileys/store/contract';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { createWonDeal, type SoldItem, titleOfItems } from './deal-create.js';
import { changesOf, HISTORY_ITEMS, type StoreSnapshot } from './deal-items.js';
import { saleEvent } from './deal-sales.js';
import {
  currentSale,
  type DealTerms,
  maxDiscount,
  saleValue,
  sumOfItems,
  termChanges,
  termsOf,
} from './deal-terms.js';
import { LOST_REASON_MAX } from './deals.js';
import { InboxError } from './inbox.js';
import { jidDigits, phoneKey } from './phone.js';
import type { DealChanged } from './pipelines.js';
import {
  contacts,
  dealItems,
  dealSales,
  deals,
  storeContacts,
  storeRequests,
  stores,
} from './schema.js';
import { retellContacts } from './store-contacts.js';
import { type StoreToReceive, saleOrderState } from './store-orders.js';
import { patience, TRY_NOW } from './store-outbox.js';
import { sellerOf } from './store-panel-users.js';
import {
  buyersByEmail,
  contactById,
  contactByPhone,
  createBuyer,
  emailValue,
  fillContact,
  lockContacts,
  storeLabel,
  storePhone,
  withEmailField,
} from './store-people.js';
import { activeStore, type StoreToRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// A sale that the store's panel asks for, and the end of one (79-store-sales, AD-099). Each comes from
// somebody's click: one `requestId` is applied once. Locks, in this order: the store (shared, or alone for a
// buyer with only an e-mail), the contacts of the workspace, the deal, its sale. Nothing here logs.

type StoreRow = typeof stores.$inferSelect;
type DealRow = typeof deals.$inferSelect;
type ItemRow = typeof dealItems.$inferSelect;
type Kind = 'create' | 'change' | 'loss';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What was asked, done: `known` when it had been before. */
export interface AppliedSale {
  kind: 'done';
  known: boolean;
  dealId: string;
  sale: SaleWon;
  /** What the screens must hear; null when nothing was written. */
  changed: DealChanged | null;
  createdContact: boolean;
}

/** `product` is for the words of the refusal: the person who clicked reads them. */
export interface RefusedSale {
  kind: 'refused';
  code: string;
  field?: string | undefined;
  product?: string | undefined;
}

const refused = (code: string, field?: string, product?: string) =>
  new InboxError(422, code, { ...(field ? { field } : {}), ...(product ? { product } : {}) });

// ------------------------------------------------------------------ what was asked before

async function knownRequest(tx: Tx, storeId: string, requestId: string) {
  const [r] = await tx
    .select({ kind: storeRequests.kind, dealId: storeRequests.dealId })
    .from(storeRequests)
    .where(and(eq(storeRequests.storeId, storeId), eq(storeRequests.requestId, requestId)));
  return (r as { kind: Kind; dealId: string } | undefined) ?? null;
}

/** The sale a request made or changed, as it is now (criterion 2). */
async function knownSale(tx: Tx, s: StoreRow, requestId: string): Promise<AppliedSale | null> {
  const r = await knownRequest(tx, s.id, requestId);
  if (!r) return null;
  if (r.kind === 'loss') throw refused('invalid', 'data.requestId');
  const sale = await saleNow(tx, s, r.dealId);
  if (!sale) throw refused('sale_not_won');
  return {
    kind: 'done',
    known: true,
    dealId: r.dealId,
    sale,
    changed: null,
    createdContact: false,
  };
}

/**
 * The sale as `sale.won` tells it; null when it is not won. The store learns the contact from it, so it has
 * to hear if that one is deleted (72-store-contacts criterion 10a).
 */
async function saleNow(tx: Tx, s: StoreRow, dealId: string): Promise<SaleWon | null> {
  const r = await currentSale(tx, dealId);
  if (!r?.won) return null;
  const event = await saleEvent(tx, r, s);
  if (event.type !== 'sale.won') return null;
  await tx
    .update(storeContacts)
    .set({ triedAt: sql`clock_timestamp()` })
    .where(and(eq(storeContacts.contactId, event.data.contact.id), isNull(storeContacts.triedAt)));
  return event.data;
}

/**
 * Every request holds the store as its signature was checked against. One that may choose the e-mail field
 * holds it `alone` from the start: two that share it could not change it.
 */
async function holdStore(tx: Tx, seen: StoreToReceive, alone = false): Promise<StoreRow> {
  const [s] = await tx
    .select()
    .from(stores)
    .where(eq(stores.id, seen.id))
    .for(alone ? 'no key update' : 'share');
  if (!s?.active || s.revision !== seen.revision) throw new InboxError(503, 'store_changed');
  return s;
}

const assertSending = (s: StoreRow) => {
  // nothing here would ever reach the store
  if (!s.sending) throw new InboxError(503, 'store_off');
};

/**
 * The first look at a request, which holds nothing: the answer of one that was applied, else the store to
 * read before `applySale`. What can be refused without the store is refused here.
 */
export async function planSale(
  tx: Tx,
  cipher: AuthCipher,
  seen: StoreToReceive,
  { data }: StoreSaleRequest,
  o: { until: number },
): Promise<AppliedSale | { kind: 'read'; store: StoreToRead }> {
  await patience(tx, o.until);
  const [s] = await tx.select().from(stores).where(eq(stores.id, seen.id));
  if (!s?.active || s.revision !== seen.revision) throw new InboxError(503, 'store_changed');
  const known = await knownSale(tx, s, data.requestId);
  if (known) return known;
  assertSending(s);
  if (data.saleId !== null) {
    const { d, r } = await saleOf(tx, s, data.saleId);
    await assertChangeable(tx, d, r);
  } else if (!data.contact.id) checkPerson(data.contact);
  const store = await activeStore(tx, cipher, s.workspaceId);
  if (!store) throw new InboxError(503, 'store_changed');
  return { kind: 'read', store };
}

/** The sale of a request, written or found (criteria 2 to 7). `snap` is the read `planSale` asked for. */
export async function applySale(
  tx: Tx,
  seen: StoreToReceive,
  { data }: StoreSaleRequest,
  snap: StoreSnapshot,
  o: { until: number },
): Promise<AppliedSale | RefusedSale> {
  const wait = () => patience(tx, o.until);
  await wait();
  const { email, whatsapp } = data.contact;
  let s = await holdStore(tx, seen, data.saleId === null && !!email && !whatsapp);
  await wait();
  await lockContacts(tx, s.workspaceId);
  await wait();
  const known = await knownSale(tx, s, data.requestId);
  if (known) return known;
  assertSending(s);
  if (snap.store.revision !== s.revision) throw new InboxError(503, 'store_changed');
  const by = askedBy(s, data);
  let dealId: string;
  let changed: DealChanged;
  let createdContact = false;
  if (data.saleId === null) {
    const items = priced([], data, snap);
    const terms = termsFor(items, data, snap);
    const who = await buyerOf(tx, s, data.contact);
    createdContact = who.created;
    s = who.store;
    await wait();
    const { workspaceId } = s;
    const made = await createWonDeal(tx, by, {
      workspaceId,
      contactId: who.id,
      title: titleOfItems(items),
      items,
      terms,
      ownerUserId: await sellerOf(tx, s, data.requestedById),
    });
    dealId = made.dealId;
    changed = made;
    await wait();
    await writeVersion(tx);
    await tx
      .update(dealSales)
      // it is told by the answer, so the store must also hear of its loss (criterion 8)
      .set({ requestId: data.requestId, triedAt: sql`clock_timestamp()` })
      .where(eq(dealSales.dealId, dealId));
  } else {
    const { d, r } = await saleOf(tx, s, data.saleId, wait);
    const deal = await assertChangeable(tx, d, r);
    const version = data.saleVersion ?? 0;
    if (version > r.version) {
      // this database is older than what the store has (a restored backup): ours goes above it, and the
      // store reads it before anybody clicks again
      const above = version + 1;
      await tx
        .update(dealSales)
        .set({
          ...TRY_NOW,
          version: above,
          changedVersion: above,
          messageId: randomUUID(),
          triedAt: r.triedAt ?? sql`clock_timestamp()`,
        })
        .where(eq(dealSales.dealId, r.dealId));
      return { kind: 'refused', code: 'sale_changed' };
    }
    if (version < r.changedVersion) throw refused('sale_changed');
    const rows = await itemRows(tx, deal.id);
    const items = priced(rows, data, snap);
    const terms = termsFor(items, data, snap);
    await wait();
    await fillBuyer(tx, s, deal, data.contact);
    await changeDeal(tx, by, deal, rows, items, terms);
    await wait();
    await writeVersion(tx);
    const [now] = await tx.select().from(dealSales).where(eq(dealSales.dealId, deal.id));
    await tx
      .update(dealSales)
      .set({
        // the store's sum was of the products and prices before
        itemsCents: null,
        requestId: data.requestId,
        renewedAt: sql`clock_timestamp()`,
        triedAt: r.triedAt ?? sql`clock_timestamp()`,
        // the same sale again is news too: it asks for a new link
        ...(now?.version === r.version
          ? { ...TRY_NOW, version: r.version + 1, messageId: randomUUID() }
          : {}),
      })
      .where(eq(dealSales.dealId, deal.id));
    dealId = deal.id;
    changed = changedOf(deal);
  }
  await keepRequest(tx, s, data, data.saleId === null ? 'create' : 'change', dealId);
  const sale = await saleNow(tx, s, dealId);
  if (!sale) throw new Error('sale of a request not written');
  return { kind: 'done', known: false, dealId, sale, changed, createdContact };
}

/** Runs what waits for the commit, so the version of the sale is known before the answer. */
const writeVersion = (tx: Tx) => tx.execute(sql`set constraints all immediate`);

export interface AppliedLoss {
  known: boolean;
  dealId: string;
  /** Null when there was nothing to change. */
  changed: DealChanged | null;
}

/** The end of a sale (criterion 8). A deal that is open again is somebody's work here, and stays. */
export async function applyLoss(
  tx: Tx,
  seen: StoreToReceive,
  { data }: StoreLossRequest,
  o: { until: number },
): Promise<AppliedLoss> {
  await patience(tx, o.until);
  const s = await holdStore(tx, seen);
  const known = async () => {
    const r = await knownRequest(tx, s.id, data.requestId);
    if (r && r.kind !== 'loss') throw refused('invalid', 'data.requestId');
    return r && { known: true, dealId: r.dealId, changed: null };
  };
  const before = await known();
  if (before) return before;
  assertSending(s);
  // an order of this sale waits for them too, so one that is being paid is seen
  await patience(tx, o.until);
  await lockContacts(tx, s.workspaceId);
  const meanwhile = await known();
  if (meanwhile) return meanwhile;
  const { d, r } = await saleOf(tx, s, data.saleId, () => patience(tx, o.until));
  await keepRequest(tx, s, data, 'loss', r.dealId);
  if (!d || d.status === 'lost') return { known: false, dealId: r.dealId, changed: null };
  const by = askedBy(s, data);
  const of = {
    workspaceId: d.workspaceId,
    targetType: 'deal',
    targetId: d.id,
  };
  if (d.status === 'open') {
    await audit(tx, by, { ...of, action: 'deal.store_loss' });
    return { known: false, dealId: d.id, changed: changedOf(d) };
  }
  if (await isPaid(tx, r)) throw refused('sale_already_paid');
  const reason = `A loja desistiu da venda, por ${data.requestedBy}`.slice(0, LOST_REASON_MAX);
  const rows = await itemRows(tx, d.id);
  await tx
    .update(dealSales)
    // whoever asks knows the sale, also when its first message never left
    .set({ itemsCents: null, triedAt: r.triedAt ?? sql`clock_timestamp()` })
    .where(eq(dealSales.dealId, d.id));
  await tx
    .update(deals)
    .set({
      status: 'lost',
      // the time of the request's row: the page tells this end from a later one (criterion 10)
      closedAt: sql`now()`,
      lostReason: reason,
      ...(rows.length ? { valueCents: saleValue(sumOfItems(rows), d) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(deals.id, d.id));
  await audit(tx, by, {
    ...of,
    action: 'deal.status',
    detail: { from: 'won', to: 'lost', reason },
  });
  return { known: false, dealId: d.id, changed: changedOf(d) };
}

// ------------------------------------------------------------------ the sale that is named

const changedOf = (d: DealRow): DealChanged => ({
  workspaceId: d.workspaceId,
  dealId: d.id,
  contactId: d.contactId,
});

/** The person in the history. Their name in the store, and which store it is. */
const askedBy = (s: StoreRow, data: { requestedBy: string }) => ({
  id: null,
  name: `${data.requestedBy} (${storeLabel(s)})`,
});

/** `lock` runs before each lock; absent, the sale is only looked at. */
async function saleOf(tx: Tx, s: StoreRow, saleId: string, lock?: () => Promise<void>) {
  if (!UUID.test(saleId)) throw refused('sale_not_found', 'data.saleId');
  const deal = tx
    .select()
    .from(deals)
    .where(and(eq(deals.id, saleId), eq(deals.workspaceId, s.workspaceId)));
  await lock?.();
  const [d] = lock ? await deal.for('update') : await deal;
  if (lock) {
    await lock();
    await tx
      .select({ id: dealSales.dealId })
      .from(dealSales)
      .where(eq(dealSales.dealId, saleId))
      .for('update');
  }
  const r = await currentSale(tx, saleId);
  if (!r || r.storeId !== s.id) throw refused('sale_not_found', 'data.saleId');
  return { d: d ?? null, r };
}

type SaleRow = NonNullable<Awaited<ReturnType<typeof currentSale>>>;

async function assertChangeable(tx: Tx, d: DealRow | null, r: SaleRow): Promise<DealRow> {
  if (d?.status !== 'won' || !r.won) throw refused('sale_not_won');
  if (await isPaid(tx, r)) throw refused('sale_already_paid');
  return d;
}

/** Money came in and was not given back: what the order says, or the sale when no order arrived (7). */
async function isPaid(tx: Tx, r: SaleRow): Promise<boolean> {
  const order = await saleOrderState(tx, r);
  if (order === 'paid') return true;
  return order !== 'given_back' && r.state === 'ordered' && r.orderNumber !== null;
}

async function keepRequest(
  tx: Tx,
  s: StoreRow,
  data: SaleRequest | LossRequest,
  kind: Kind,
  dealId: string,
) {
  const { requestId, requestedBy, requestedById } = data;
  await tx.insert(storeRequests).values({
    workspaceId: s.workspaceId,
    storeId: s.id,
    requestId,
    kind,
    dealId,
    requestedBy,
    requestedById,
  });
}

// ------------------------------------------------------------------ products and terms

const itemRows = (tx: Tx, dealId: string) =>
  tx
    .select()
    .from(dealItems)
    .where(eq(dealItems.dealId, dealId))
    .orderBy(asc(dealItems.position), asc(dealItems.id));

/** Names and prices of what is asked (criteria 1, 4, 5); `rows` are the products the sale has. */
function priced(rows: ItemRow[], data: SaleRequest, snap: StoreSnapshot): SoldItem[] {
  const { limits, products } = snap;
  if (data.items.length > limits.maxItems) throw refused('invalid', 'data.items');
  const had = new Map(rows.map((r) => [r.variantId, r]));
  const sold = new Map(products.map((p) => [p.variantId, p]));
  const choosing = data.saleId === null && !data.received;
  return data.items.map(({ variantId, quantity }, position) => {
    const at = `data.items.${position}`;
    if (quantity > limits.maxQuantity) throw refused('invalid', `${at}.quantity`);
    const old = had.get(variantId);
    const p = sold.get(variantId);
    // money that came in was for the prices of then
    if (old && (data.received || !p)) {
      const { storeId, name, variant, priceCents, pricedAt } = old;
      return { storeId, variantId, name, variant, priceCents, quantity, position, pricedAt };
    }
    if (!p) throw refused('unknown_variant', `${at}.variantId`);
    const { name, variant, priceCents } = p;
    if (choosing) {
      const label = variant ? `${name} (${variant})` : name;
      if (p.status === 'off') throw refused('not_for_sale', `${at}.variantId`, label);
      if (p.status === 'sold_out' || (p.available !== null && p.available < quantity)) {
        throw refused('sold_out', `${at}.quantity`, label);
      }
    }
    return { storeId: snap.store.id, variantId, name, variant, priceCents, quantity, position };
  });
}

function termsFor(items: SoldItem[], data: SaleRequest, snap: StoreSnapshot): DealTerms {
  const terms = termsOf(data);
  const sum = sumOfItems(items as { priceCents: number; quantity: number }[]);
  const total = saleValue(sum, terms);
  if (!Number.isSafeInteger(sum) || Math.max(sum, total) > DEAL_VALUE_MAX) {
    throw refused('invalid', 'data.items');
  }
  if (terms.discountCents > maxDiscount(sum, snap.limits.maxDiscountPercent)) {
    throw refused('discount_too_high', 'data.discountCents');
  }
  return terms;
}

async function changeDeal(
  tx: Tx,
  by: { id: null; name: string },
  d: DealRow,
  rows: ItemRow[],
  items: SoldItem[],
  terms: DealTerms,
): Promise<void> {
  const { workspaceId } = d;
  const valueCents = saleValue(sumOfItems(items as ItemRow[]), terms);
  await tx.delete(dealItems).where(eq(dealItems.dealId, d.id));
  await tx.insert(dealItems).values(
    items.map((i) => ({
      ...i,
      workspaceId,
      dealId: d.id,
      pricedAt: i.pricedAt ?? sql`clock_timestamp()`,
    })),
  );
  await tx
    .update(deals)
    .set({ ...terms, valueCents, updatedAt: new Date() })
    .where(eq(deals.id, d.id));
  const of = { workspaceId, targetType: 'deal', targetId: d.id };
  const products = changesOf(rows, items as Parameters<typeof changesOf>[1]);
  const changes = termChanges(termsOf(d), terms);
  const value = { from: d.valueCents, to: valueCents };
  if (products.length) {
    const more = products.length - HISTORY_ITEMS;
    await audit(tx, by, {
      ...of,
      action: 'deal.items',
      detail: {
        products: products.slice(0, HISTORY_ITEMS),
        ...(more > 0 ? { more } : {}),
        valueCents: value,
      },
    });
  }
  if (Object.keys(changes).length) {
    await audit(tx, by, { ...of, action: 'deal.terms', detail: { changes, valueCents: value } });
  }
  // nothing else changed: they asked for a new link
  if (!products.length && !Object.keys(changes).length) {
    await audit(tx, by, { ...of, action: 'deal.link_renew' });
  }
}

// ------------------------------------------------------------------ who bought

type Person = SaleRequest['contact'];

/** Whether anybody can be found or made with this: a name alone says nobody (93-store-email-buyer). */
function checkPerson(c: Person): void {
  if (c.whatsapp) {
    if (!storePhone(c.whatsapp)) throw refused('invalid', 'data.contact.whatsapp');
  } else if (!c.email) throw refused('invalid', 'data.contact');
  else if (emailValue(c.email) === null) throw refused('invalid', 'data.contact.email');
}

/**
 * The contact of a new sale, found or made, and the store as it is then; the caller holds the contacts of
 * the workspace, and the store alone when an e-mail comes without a phone.
 */
async function buyerOf(
  tx: Tx,
  s: StoreRow,
  c: Person,
): Promise<{ id: string; created: boolean; store: StoreRow }> {
  const phone = storePhone(c.whatsapp);
  let id = await contactById(tx, s.workspaceId, c.id);
  let store = s;
  let retell = false;
  if (!id) {
    checkPerson(c);
    if (phone) id = await contactByPhone(tx, s.workspaceId, phone);
    if (!id) {
      const [one, two] = await buyersByEmail(tx, s, c.email);
      // two people with this address: a phone tells that it is neither of them
      if (two && !phone) throw refused('ambiguous_contact', 'data.contact.email');
      if (one && !two) id = one;
    }
  }
  if (!phone && emailValue(c.email) !== null) {
    // the address is all the store has of them, so it needs a field that keeps it
    const kept = await withEmailField(tx, s);
    if (!kept && !id) throw refused('invalid', 'data.contact.email');
    store = kept?.store ?? s;
    retell = kept?.reused ?? false;
  }
  const created = !id;
  if (id) await fillContact(tx, store, id, { ...c, phone });
  else id = await createBuyer(tx, store, { ...c, phone });
  if (retell) await retellContacts(tx, store.id, store.workspaceId);
  return { id, created, store };
}

/** The buyer of a sale never changes; what the request says of somebody else is not written on them. */
async function fillBuyer(tx: Tx, s: StoreRow, d: DealRow, c: Person): Promise<void> {
  const phone = storePhone(c.whatsapp);
  if (c.id) {
    if ((await contactById(tx, s.workspaceId, c.id)) !== d.contactId) return;
  } else if (phone) {
    const [buyer] = await tx.select().from(contacts).where(eq(contacts.id, d.contactId));
    const theirs = buyer?.phone ?? jidDigits(buyer?.jid);
    if (theirs && phoneKey(theirs) !== phoneKey(phone)) return;
    const holder = await contactByPhone(tx, s.workspaceId, phone);
    if (holder && holder !== d.contactId) return;
  }
  await fillContact(tx, s, d.contactId, { ...c, phone });
}
