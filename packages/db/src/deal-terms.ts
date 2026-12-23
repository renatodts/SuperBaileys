import { DEAL_VALUE_MAX } from '@superbaileys/bot-engine';
import { and, eq, gte, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertMember } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import type { DealChanged } from './pipelines.js';
import { dealItems, dealSales, deals, stores } from './schema.js';
import { limitsOf } from './stores.js';

// Discount, agreed shipping and money already received of a deal with products (70-store-sale-link
// S2, AD-089). A paid sale has one amount: products - discount + agreed shipping.

export interface DealTerms {
  discountCents: number;
  /** Null: none agreed, the customer chooses it in the store; 0: free. */
  shippingCents: number | null;
  /** Null: not received. */
  receivedCents: number | null;
}

type DealRow = typeof deals.$inferSelect;
type StoreRow = typeof stores.$inferSelect;

export const termsOf = (d: DealTerms): DealTerms => ({
  discountCents: d.discountCents,
  shippingCents: d.shippingCents,
  receivedCents: d.receivedCents,
});

export const NO_TERMS: DealTerms = {
  discountCents: 0,
  shippingCents: null,
  receivedCents: null,
};

/** What the sale is worth, for a sum of its products. */
export const saleValue = (itemsCents: number, t: DealTerms) =>
  itemsCents - t.discountCents + (t.shippingCents ?? 0);

export const sumOfItems = (items: readonly { priceCents: number; quantity: number }[]) =>
  items.reduce((sum, i) => sum + i.priceCents * i.quantity, 0);

/** What a person may do to the terms (criteria 5, 6). */
export interface TermsPower {
  discountPercent: number;
  receive: boolean;
}

export async function termsPower(tx: Tx, actor: Actor, companyId: string): Promise<TermsPower> {
  const [store] = await tx.select().from(stores).where(eq(stores.companyId, companyId));
  return powerIn(store, actor.roleIn(companyId) === 'admin');
}

function powerIn(store: StoreRow | undefined, admin: boolean): TermsPower {
  const most = (store && limitsOf(store)?.maxDiscountPercent) ?? 100;
  if (admin) return { discountPercent: most, receive: true };
  return {
    discountPercent: Math.min(store?.agentDiscountPercent ?? 0, most),
    receive: store?.agentsMarkReceived ?? false,
  };
}

export const maxDiscount = (itemsCents: number, percent: number) =>
  Math.floor((itemsCents * percent) / 100);

/** The deal's row in the store of today; null when it was never told, or to another store. */
export async function currentSale(tx: Tx, dealId: string) {
  const [row] = await tx
    .select({ sale: dealSales })
    .from(dealSales)
    .innerJoin(
      stores,
      and(eq(stores.id, dealSales.storeId), gte(dealSales.startedAt, stores.siteSince)),
    )
    .where(eq(dealSales.dealId, dealId));
  return row?.sale ?? null;
}

/**
 * What the products of a deal add up to: the store's own sum while it is known for the products as
 * they are, since that is what it charges and what money received is compared with (18).
 */
export function itemsSum(
  d: Pick<DealRow, 'status'>,
  items: readonly { priceCents: number; quantity: number }[],
  sale: typeof dealSales.$inferSelect | null,
): number {
  return (d.status === 'won' && sale?.won ? sale.itemsCents : null) ?? sumOfItems(items);
}

/** With a paid order the store no longer takes a change (criterion 7). */
export async function assertNotOrdered(tx: Tx, dealId: string): Promise<void> {
  const sale = await currentSale(tx, dealId);
  if (sale?.orderNumber && sale.state === 'ordered') throw new InboxError(409, 'sale_ordered');
}

/** While money is marked as received, only who may mark it changes the sale (criterion 6). */
export function assertUnlocked(d: Pick<DealRow, 'receivedCents'>, power: TermsPower): void {
  if (d.receivedCents !== null && !power.receive) throw new InboxError(403, 'received_locked');
}

/**
 * What a new list of products does to the terms (criterion 7): none are left without products, and a
 * discount above the person's limit passes only when its share of the sum did not grow.
 */
export function termsAfterItems(
  d: DealRow,
  before: number,
  after: number,
  hasItems: boolean,
  power: TermsPower,
): DealTerms {
  if (!hasItems) return NO_TERMS;
  const max = maxDiscount(after, power.discountPercent);
  const grew = d.discountCents * before > d.discountCents * after;
  if (d.discountCents > max && (grew || d.discountCents > after)) {
    throw new InboxError(422, 'invalid_items', { reason: 'discount_too_high', max });
  }
  return termsOf(d);
}

const invalid = (reason: string, detail: Record<string, unknown> = {}) =>
  new InboxError(422, 'invalid_terms', { reason, ...detail });
const isCents = (v: number | null) =>
  v === null || (Number.isSafeInteger(v) && v >= 0 && v <= DEAL_VALUE_MAX);

/** The terms that changed, for the deal's history. */
export const termChanges = (from: DealTerms, to: DealTerms) =>
  Object.fromEntries(
    (Object.keys(from) as (keyof DealTerms)[])
      .filter((k) => from[k] !== to[k])
      .map((k) => [k, { from: from[k], to: to[k] }]),
  );

/** What a sale of these products is worth with these terms, or why this person may not set them. */
export function checkTerms(
  sum: number,
  next: DealTerms,
  now: DealTerms,
  power: TermsPower,
): number {
  if (next.receivedCents !== now.receivedCents && !power.receive) {
    throw new InboxError(403, 'received_locked');
  }
  for (const key of ['discountCents', 'shippingCents', 'receivedCents'] as const) {
    if (!isCents(next[key])) throw invalid('amount');
  }
  const max = maxDiscount(sum, power.discountPercent);
  if (next.discountCents > max && next.discountCents !== now.discountCents) {
    throw invalid('discount_too_high', { max });
  }
  const valueCents = saleValue(sum, next);
  if (valueCents > DEAL_VALUE_MAX) throw invalid('amount');
  return valueCents;
}

/** `PUT /deals/:id/terms` (criteria 5-7). Null when nothing changed. */
export async function setDealTerms(
  tx: Tx,
  actor: Actor,
  dealId: string,
  input: { base: DealTerms; terms: DealTerms },
): Promise<DealChanged | null> {
  const [d] = await tx.select().from(deals).where(eq(deals.id, dealId)).for('update');
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.companyId);
  if (d.status === 'lost') throw new InboxError(409, 'deal_closed');
  const items = await tx.select().from(dealItems).where(eq(dealItems.dealId, dealId));
  if (items.length === 0) throw new InboxError(409, 'no_products');
  await assertNotOrdered(tx, dealId);
  const now = termsOf(d);
  if (Object.keys(termChanges(now, input.base)).length) throw new InboxError(409, 'terms_changed');
  const next = termsOf(input.terms);
  const changes = termChanges(now, next);
  if (Object.keys(changes).length === 0) return null;
  const power = await termsPower(tx, actor, d.companyId);
  assertUnlocked(d, power);
  const sum = itemsSum(d, items, await currentSale(tx, dealId));
  const valueCents = checkTerms(sum, next, now, power);
  await tx
    .update(deals)
    .set({ ...next, valueCents, updatedAt: new Date() })
    .where(eq(deals.id, dealId));
  await audit(tx, actor, {
    agencyId: d.agencyId,
    companyId: d.companyId,
    action: 'deal.terms',
    targetType: 'deal',
    targetId: dealId,
    detail: { changes, valueCents: { from: d.valueCents, to: valueCents } },
  });
  return { agencyId: d.agencyId, companyId: d.companyId, dealId, contactId: d.contactId };
}

/**
 * What a change of status does to a deal with products (criteria 6, 10, 18), under the deal's lock:
 * winning refuses products of another store while deals are sent; reopening takes the value back to
 * what the products here say, and a lost deal loses the mark of received money.
 */
export async function termsOnStatus(
  tx: Tx,
  d: DealRow,
  to: DealRow['status'],
): Promise<(Partial<DealTerms> & { valueCents: number | null }) | null> {
  const items = await tx.select().from(dealItems).where(eq(dealItems.dealId, d.id));
  const [first] = items;
  if (!first) return null;
  if (to === 'won') {
    // held until the commit, so the store's address cannot change under this sale
    const [store] = await tx
      .select({
        sending: sql<boolean>`${stores.sending} and ${stores.active}`,
        siteSince: stores.siteSince,
      })
      .from(stores)
      .where(eq(stores.id, first.storeId))
      .for('share');
    const old = items.find((i) => store && i.pricedAt < store.siteSince);
    if (store?.sending && old) {
      throw new InboxError(409, 'products_of_other_store', { name: old.name });
    }
    return null;
  }
  if (to === 'lost' && d.status !== 'won') return null;
  // the store's sum was of the sale that ends here: the deal is worth its own products again
  await tx.update(dealSales).set({ itemsCents: null }).where(eq(dealSales.dealId, d.id));
  const terms: DealTerms = {
    ...termsOf(d),
    ...(d.status === 'lost' ? { receivedCents: null } : {}),
  };
  return { ...terms, valueCents: saleValue(sumOfItems(items), terms) };
}
