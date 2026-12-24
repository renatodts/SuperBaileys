import { DEAL_VALUE_MAX } from '@superbaileys/bot-engine';
import type { StoreLimits, StoreProduct } from '@superbaileys/store/contract';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertMember } from './contacts.js';
import {
  assertNotOrdered,
  assertUnlocked,
  checkTerms,
  currentSale,
  type DealTerms,
  itemsSum,
  NO_TERMS,
  saleValue,
  setDealTerms,
  sumOfItems,
  type TermsPower,
  termChanges,
  termsAfterItems,
  termsOf,
  termsPower,
} from './deal-terms.js';
import { type Actor, InboxError } from './inbox.js';
import type { DealChanged } from './pipelines.js';
import { dealItems, dealSales, deals, stores } from './schema.js';
import { activeStore, type StoreToRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// The store's products on a deal (69-store-products S3, AD-088). Name and price always come from a
// read of the store made for that save; the price a person saw is only compared. The deal's value is
// written with its products, under the deal's lock.

/** Products of one save that the history names; the rest are counted. */
export const HISTORY_ITEMS = 20;

export interface DealProduct {
  variantId: string;
  name: string;
  variant: string;
  priceCents: number;
  quantity: number;
  pricedAt: string;
  /** Of the store of now: after its address moved, the same `variantId` may be another product. */
  current: boolean;
}

/** What the deal page needs without reading the store (criteria 12, 20). */
export interface DealProducts {
  /** The workspace's store when it is on. */
  store: { name: string | null } | null;
  items: DealProduct[];
  /** What the store charges for these products, while it is known and not what they say here. */
  storeCents: number | null;
  /** 70-store-sale-link: discount, shipping, received, and what this person may do to them. */
  terms: DealTerms;
  can: TermsPower;
  /** Won deals are sent to the store. */
  sending: boolean;
  /** The store was told about this deal, so its section shows. */
  hasSale: boolean;
}

export interface DealItemsInput {
  /** The products as the person's screen opened them (criterion 16). */
  base: { variantId: string; quantity: number; priceCents: number }[];
  items: {
    variantId: string;
    quantity: number;
    /** The price on the screen of a product that takes the store's price (criterion 14). */
    seenPriceCents?: number | undefined;
  }[];
  /** "Update prices": every product still in the store takes its price of now. */
  refresh?: boolean | undefined;
  /** Discount, shipping and money received changed in the same save (85-deal-page criterion 1). */
  terms?: { base: DealTerms; terms: DealTerms } | undefined;
}

/** A read of the store, for `setDealItems`. */
export interface StoreSnapshot {
  store: StoreToRead;
  limits: StoreLimits;
  products: StoreProduct[];
}

type ItemRow = typeof dealItems.$inferSelect;
export type NewItem = Omit<typeof dealItems.$inferInsert, 'id' | 'workspaceId' | 'dealId'>;

const refused = (reason: string, detail: Record<string, unknown> = {}) =>
  new InboxError(422, 'invalid_items', { reason, ...detail });

/** `T-shirt (M)`. */
const labelOf = (p: { name: string; variant: string }) =>
  p.variant ? `${p.name} (${p.variant})` : p.name;

const itemRows = (tx: Tx, dealId: string) =>
  tx
    .select()
    .from(dealItems)
    .where(eq(dealItems.dealId, dealId))
    .orderBy(asc(dealItems.position), asc(dealItems.id));

export async function dealProducts(
  tx: Tx,
  actor: Actor,
  deal: { id: string; workspaceId: string; status: 'open' | 'won' | 'lost' } & DealTerms,
): Promise<DealProducts> {
  const { id: dealId, workspaceId } = deal;
  const [store] = await tx
    .select({
      id: stores.id,
      name: stores.storeName,
      sending: stores.sending,
      siteSince: stores.siteSince,
    })
    .from(stores)
    .where(and(eq(stores.workspaceId, workspaceId), eq(stores.active, true)));
  const sale = await currentSale(tx, dealId);
  const rows = await itemRows(tx, dealId);
  const sum = itemsSum(deal, rows, sale);
  return {
    store: store ? { name: store.name } : null,
    storeCents: sum === sumOfItems(rows) ? null : sum,
    terms: termsOf(deal),
    can: await termsPower(tx, actor, workspaceId),
    sending: store?.sending ?? false,
    // one that was lost before it ever left was never a sale of the store
    hasSale: !!sale && (sale.won || sale.triedAt !== null),
    items: rows.map((r) => ({
      variantId: r.variantId,
      name: r.name,
      variant: r.variant,
      priceCents: r.priceCents,
      quantity: r.quantity,
      pricedAt: r.pricedAt.toISOString(),
      current: !!store && r.storeId === store.id && r.pricedAt >= store.siteSince,
    })),
  };
}

/** While a deal has products, its value is theirs (criterion 18). */
export async function hasDealItems(tx: Tx, dealId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: dealItems.id })
    .from(dealItems)
    .where(eq(dealItems.dealId, dealId))
    .limit(1);
  return rows.length > 0;
}

/** The store that `GET /deals/:id/store-products` reads (criteria 12, 13). */
export async function dealStore(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  dealId: string,
): Promise<StoreToRead> {
  const [d] = await tx
    .select({ workspaceId: deals.workspaceId })
    .from(deals)
    .where(eq(deals.id, dealId));
  if (!d) throw new InboxError(404, 'not_found');
  return workspaceStoreToRead(tx, actor, cipher, d.workspaceId);
}

/** The same for a deal that does not exist yet (84-new-deal-form criterion 2). */
export async function workspaceStoreToRead(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  workspaceId: string,
): Promise<StoreToRead> {
  assertMember(actor, workspaceId);
  const store = await activeStore(tx, cipher, workspaceId);
  if (!store) throw new InboxError(409, 'store_off');
  return store;
}

/** A product takes the store's name and price when it is new, grows, or prices are updated. */
const takesPrice = (
  old: { quantity: number } | undefined,
  item: { quantity: number },
  refresh: boolean,
) => refresh || !old || item.quantity > old.quantity;

const byVariant = (rows: ItemRow[]) => new Map(rows.map((r) => [r.variantId, r]));

/**
 * Products change on an open deal, and on a won one the store was told about, which hears of it,
 * until its order is paid (70-store-sale-link criterion 7a).
 */
async function checkOpen(tx: Tx, d: typeof deals.$inferSelect): Promise<void> {
  if (d.status === 'open') return;
  if (d.status !== 'won' || !(await currentSale(tx, d.id))) {
    throw new InboxError(409, 'deal_closed');
  }
  await assertNotOrdered(tx, d.id);
}

/** The products stay as they are: the save is one of the terms, with their own rules. */
const onlyTerms = (rows: ItemRow[], input: DealItemsInput): boolean => {
  const now = byVariant(rows);
  return (
    !!input.terms &&
    !input.refresh &&
    input.items.length === rows.length &&
    input.items.every((i) => now.get(i.variantId)?.quantity === i.quantity)
  );
};

function checkSave(rows: ItemRow[], input: DealItemsInput): void {
  const now = byVariant(rows);
  const same =
    input.base.length === rows.length &&
    new Set(input.base.map((b) => b.variantId)).size === rows.length &&
    input.base.every((b) => {
      const row = now.get(b.variantId);
      return row?.quantity === b.quantity && row.priceCents === b.priceCents;
    });
  if (!same) throw new InboxError(409, 'items_changed');
  if (new Set(input.items.map((i) => i.variantId)).size !== input.items.length) {
    throw refused('duplicate');
  }
}

/**
 * What a save must read before it writes: the store, or null when it only takes products or units
 * out, which needs none (criterion 17). Refuses early what the store could not change.
 */
export async function prepareDealItems(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  dealId: string,
  input: DealItemsInput,
): Promise<StoreToRead | null> {
  const [d] = await tx.select().from(deals).where(eq(deals.id, dealId));
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.workspaceId);
  const rows = await itemRows(tx, dealId);
  if (onlyTerms(rows, input)) return null;
  await checkOpen(tx, d);
  checkSave(rows, input);
  assertUnlocked(d, await termsPower(tx, actor, d.workspaceId));
  const now = byVariant(rows);
  if (!input.items.some((i) => takesPrice(now.get(i.variantId), i, input.refresh ?? false))) {
    return null;
  }
  const store = await activeStore(tx, cipher, d.workspaceId);
  if (!store) throw new InboxError(409, 'store_off');
  return store;
}

/** The rows of the save, or a refusal that names the product (criteria 14, 15). */
function priced(rows: ItemRow[], input: DealItemsInput, snap: StoreSnapshot | null): NewItem[] {
  const now = byVariant(rows);
  const sold = new Map((snap?.products ?? []).map((p) => [p.variantId, p]));
  const adds = input.items.some((i) => !now.has(i.variantId));
  if (snap && adds && input.items.length > snap.limits.maxItems) {
    throw refused('too_many_products', { max: snap.limits.maxItems });
  }
  return input.items.map((item, position): NewItem => {
    const old = now.get(item.variantId);
    const kept = old && {
      storeId: old.storeId,
      variantId: old.variantId,
      name: old.name,
      variant: old.variant,
      priceCents: old.priceCents,
      quantity: item.quantity,
      position,
      pricedAt: old.pricedAt,
    };
    if (kept && !takesPrice(old, item, input.refresh ?? false)) return kept;
    // only a save that needs no price is prepared without a read
    if (!snap) throw new InboxError(409, 'store_changed');
    const p = sold.get(item.variantId);
    const grows = !old || item.quantity > old.quantity;
    if (!p) {
      if (kept && !grows) return kept; // gone from the store: the last price stays
      throw refused('not_for_sale', old ? { name: labelOf(old) } : {});
    }
    const name = labelOf(p);
    if (grows) {
      if (item.quantity > snap.limits.maxQuantity) {
        throw refused('too_many_units', { name, max: snap.limits.maxQuantity });
      }
      if (p.status === 'off') throw refused('not_for_sale', { name });
      if (p.status === 'sold_out' || p.available === 0) throw refused('sold_out', { name });
      if (p.available !== null && item.quantity > p.available) {
        throw refused('short_stock', { name, max: p.available });
      }
    }
    if (item.seenPriceCents !== p.priceCents) throw refused('price_changed', { name });
    return {
      storeId: snap.store.id,
      variantId: p.variantId,
      name: p.name,
      variant: p.variant,
      priceCents: p.priceCents,
      quantity: item.quantity,
      position,
      pricedAt: new Date(),
    };
  });
}

/** The products of a deal that is being created, which has none yet (84-new-deal-form criterion 4). */
export function priceNew(items: DealItemsInput['items'], snap: StoreSnapshot): NewItem[] {
  const input = { base: [], items };
  checkSave([], input);
  const next = priced([], input, snap);
  if (sumOfItems(next) > DEAL_VALUE_MAX) throw refused('value_too_high');
  return next;
}

/** A slow read may land on a store that was edited or turned off meanwhile (criterion 5). */
export async function holdSnapshot(
  tx: Tx,
  workspaceId: string,
  snap: StoreSnapshot,
): Promise<void> {
  const [store] = await tx
    .select({ revision: stores.revision, active: stores.active })
    .from(stores)
    .where(and(eq(stores.id, snap.store.id), eq(stores.workspaceId, workspaceId)))
    .for('share');
  if (!store?.active) throw new InboxError(409, 'store_off');
  if (store.revision !== snap.store.revision) throw new InboxError(409, 'store_changed');
}

type Line = { quantity: number; priceCents: number };
const lineOf = (r: Line | undefined) =>
  r ? { quantity: r.quantity, priceCents: r.priceCents } : null;

/** The products that changed, for the deal's history (criterion 19). */
export function changesOf(
  rows: ItemRow[],
  next: Pick<NewItem, 'variantId' | 'name' | 'variant' | 'priceCents' | 'quantity'>[],
) {
  const before = byVariant(rows);
  const after = new Map(next.map((n) => [n.variantId, n]));
  const changes = [];
  for (const n of next) {
    const old = before.get(n.variantId);
    if (old && old.quantity === n.quantity && old.priceCents === n.priceCents) continue;
    changes.push({
      name: labelOf({ name: n.name, variant: n.variant ?? '' }).slice(0, 200),
      from: lineOf(old),
      to: lineOf(n),
    });
  }
  for (const r of rows) {
    if (!after.has(r.variantId)) {
      changes.push({ name: labelOf(r).slice(0, 200), from: lineOf(r), to: null });
    }
  }
  return changes;
}

/**
 * The last price from before the store's currency changed goes out: the discount, the shipping and the money
 * received were typed in the old one too, so they start again from none (128-store-currency criterion 11).
 */
async function leavesOldCurrency(tx: Tx, rows: ItemRow[], next: NewItem[]): Promise<boolean> {
  const [first] = rows;
  if (!first) return false;
  const [s] = await tx
    .select({ since: stores.currencySince })
    .from(stores)
    .where(eq(stores.id, first.storeId));
  const since = s?.since;
  const old = (i: { pricedAt: Date }) => !!since && i.pricedAt < since;
  return rows.some(old) && !next.some(old);
}

/** Only what the person typed in this save, over no terms. */
function typedNow(now: DealTerms, asked: DealItemsInput['terms']): DealItemsInput['terms'] {
  if (!asked) return undefined;
  if (Object.keys(termChanges(now, asked.base)).length) throw new InboxError(409, 'terms_changed');
  const typed = Object.fromEntries(
    Object.keys(termChanges(asked.base, asked.terms)).map((k) => [
      k,
      asked.terms[k as keyof DealTerms],
    ]),
  );
  return { base: NO_TERMS, terms: { ...NO_TERMS, ...typed } };
}

/** The terms of the deal with its new products: the ones asked for, or those it has (85-deal-page). */
function nextTerms(
  d: typeof deals.$inferSelect,
  before: number,
  after: number,
  hasItems: boolean,
  power: TermsPower,
  asked: DealItemsInput['terms'],
): DealTerms {
  const now = termsOf(d);
  if (!asked) return termsAfterItems(d, before, after, hasItems, power);
  if (Object.keys(termChanges(now, asked.base)).length) throw new InboxError(409, 'terms_changed');
  if (!hasItems) throw new InboxError(409, 'no_products');
  const next = termsOf(asked.terms);
  // a discount nobody touched follows the rule of a change of products
  if (next.discountCents === now.discountCents) termsAfterItems(d, before, after, true, power);
  checkTerms(after, next, now, power);
  return next;
}

/**
 * `PUT /deals/:id/items` (criteria 14-17, 19): the products and the deal's value in one go. `snap` is
 * the read `prepareDealItems` asked for; null when it asked for none. Null when nothing changed.
 */
export async function setDealItems(
  tx: Tx,
  actor: Actor,
  dealId: string,
  input: DealItemsInput,
  snap: StoreSnapshot | null,
): Promise<DealChanged | null> {
  const [d] = await tx.select().from(deals).where(eq(deals.id, dealId)).for('update');
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.workspaceId);
  const rows = await itemRows(tx, dealId);
  if (input.terms && onlyTerms(rows, input)) {
    checkSave(rows, input);
    return setDealTerms(tx, actor, dealId, input.terms);
  }
  await checkOpen(tx, d);
  checkSave(rows, input);
  const power = await termsPower(tx, actor, d.workspaceId);
  assertUnlocked(d, power);
  if (snap) await holdSnapshot(tx, d.workspaceId, snap);
  const next = priced(rows, input, snap);
  const changes = changesOf(rows, next);
  if (changes.length === 0) {
    return input.terms ? setDealTerms(tx, actor, dealId, input.terms) : null;
  }
  const sum = sumOfItems(next);
  const had = (await leavesOldCurrency(tx, rows, next)) ? { ...d, ...NO_TERMS } : d;
  const terms = nextTerms(
    had,
    sumOfItems(rows),
    sum,
    next.length > 0,
    power,
    had === d ? input.terms : typedNow(termsOf(d), input.terms),
  );
  const changedTerms = termChanges(termsOf(d), terms);
  const total = saleValue(sum, terms);
  if (!Number.isSafeInteger(sum) || Math.max(sum, total) > DEAL_VALUE_MAX) {
    throw refused('value_too_high');
  }
  const valueCents = next.length ? total : null;
  // the store's sum was of the products before
  await tx.update(dealSales).set({ itemsCents: null }).where(eq(dealSales.dealId, dealId));
  await tx.delete(dealItems).where(eq(dealItems.dealId, dealId));
  if (next.length) {
    await tx
      .insert(dealItems)
      .values(next.map((n) => ({ ...n, workspaceId: d.workspaceId, dealId })));
  }
  await tx
    .update(deals)
    .set({ ...terms, valueCents, updatedAt: new Date() })
    .where(eq(deals.id, dealId));
  await audit(tx, actor, {
    workspaceId: d.workspaceId,
    action: 'deal.items',
    targetType: 'deal',
    targetId: dealId,
    detail: {
      products: changes.slice(0, HISTORY_ITEMS),
      ...(changes.length > HISTORY_ITEMS ? { more: changes.length - HISTORY_ITEMS } : {}),
      valueCents: { from: d.valueCents, to: valueCents },
      ...(Object.keys(changedTerms).length ? { terms: changedTerms } : {}),
    },
  });
  return { workspaceId: d.workspaceId, dealId, contactId: d.contactId };
}
