import { DEAL_VALUE_MAX } from '@superbaileys/bot-engine';
import type { StoreLimits, StoreProduct } from '@superbaileys/store/contract';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { Tx } from './client.js';
import { assertMember } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import type { DealChanged } from './pipelines.js';
import { dealItems, deals, stores } from './schema.js';
import { activeStore, type StoreToRead } from './stores.js';
import type { AuthCipher } from './wa-crypto.js';

// The store's products on a deal (69-store-products S3, AD-088). Name and price always come from a
// read of the store made for that save; the price a person saw is only compared. The deal's value is
// written with its products, under the deal's lock.

/** Products of one save that the history names; the rest are counted. */
const HISTORY_ITEMS = 20;

export interface DealProduct {
  variantId: string;
  name: string;
  variant: string;
  priceCents: number;
  quantity: number;
  pricedAt: string;
}

/** What the deal page needs without reading the store (criteria 12, 20). */
export interface DealProducts {
  /** The company's store when it is on. */
  store: { name: string | null } | null;
  items: DealProduct[];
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
}

/** A read of the store, for `setDealItems`. */
export interface StoreSnapshot {
  store: StoreToRead;
  limits: StoreLimits;
  products: StoreProduct[];
}

type ItemRow = typeof dealItems.$inferSelect;
type NewItem = Omit<typeof dealItems.$inferInsert, 'id' | 'agencyId' | 'companyId' | 'dealId'>;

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
  companyId: string,
  dealId: string,
): Promise<DealProducts> {
  const [store] = await tx
    .select({ name: stores.storeName })
    .from(stores)
    .where(and(eq(stores.companyId, companyId), eq(stores.active, true)));
  return {
    store: store ?? null,
    items: (await itemRows(tx, dealId)).map((r) => ({
      variantId: r.variantId,
      name: r.name,
      variant: r.variant,
      priceCents: r.priceCents,
      quantity: r.quantity,
      pricedAt: r.pricedAt.toISOString(),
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
    .select({ companyId: deals.companyId })
    .from(deals)
    .where(eq(deals.id, dealId));
  if (!d) throw new InboxError(404, 'not_found');
  assertMember(actor, d.companyId);
  const store = await activeStore(tx, cipher, d.companyId);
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

function checkSave(status: string, rows: ItemRow[], input: DealItemsInput): void {
  if (status !== 'open') throw new InboxError(409, 'deal_closed');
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
  assertMember(actor, d.companyId);
  const rows = await itemRows(tx, dealId);
  checkSave(d.status, rows, input);
  const now = byVariant(rows);
  if (!input.items.some((i) => takesPrice(now.get(i.variantId), i, input.refresh ?? false))) {
    return null;
  }
  const store = await activeStore(tx, cipher, d.companyId);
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

type Line = { quantity: number; priceCents: number };
const lineOf = (r: Line | undefined) =>
  r ? { quantity: r.quantity, priceCents: r.priceCents } : null;

/** The products that changed, for the deal's history (criterion 19). */
function changesOf(rows: ItemRow[], next: NewItem[]) {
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
  assertMember(actor, d.companyId);
  const rows = await itemRows(tx, dealId);
  checkSave(d.status, rows, input);
  if (snap) {
    // a slow read may land on a store that was edited or turned off meanwhile (criterion 5)
    const [store] = await tx
      .select({ revision: stores.revision, active: stores.active })
      .from(stores)
      .where(and(eq(stores.id, snap.store.id), eq(stores.companyId, d.companyId)))
      .for('share');
    if (!store?.active) throw new InboxError(409, 'store_off');
    if (store.revision !== snap.store.revision) throw new InboxError(409, 'store_changed');
  }
  const next = priced(rows, input, snap);
  const changes = changesOf(rows, next);
  if (changes.length === 0) return null;
  const total = next.reduce((sum, n) => sum + n.priceCents * n.quantity, 0);
  if (!Number.isSafeInteger(total) || total > DEAL_VALUE_MAX) throw refused('value_too_high');
  const valueCents = next.length ? total : null;
  await tx.delete(dealItems).where(eq(dealItems.dealId, dealId));
  if (next.length) {
    await tx
      .insert(dealItems)
      .values(next.map((n) => ({ ...n, agencyId: d.agencyId, companyId: d.companyId, dealId })));
  }
  await tx.update(deals).set({ valueCents, updatedAt: new Date() }).where(eq(deals.id, dealId));
  await audit(tx, actor, {
    agencyId: d.agencyId,
    companyId: d.companyId,
    action: 'deal.items',
    targetType: 'deal',
    targetId: dealId,
    detail: {
      products: changes.slice(0, HISTORY_ITEMS),
      ...(changes.length > HISTORY_ITEMS ? { more: changes.length - HISTORY_ITEMS } : {}),
      valueCents: { from: d.valueCents, to: valueCents },
    },
  });
  return { agencyId: d.agencyId, companyId: d.companyId, dealId, contactId: d.contactId };
}
