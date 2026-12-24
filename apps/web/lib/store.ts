import { dateTimeText } from './dates';
import type { MessageKey, Translate } from './i18n';
import { currencySymbol, currencyText, moneyLabel } from './money';
import { messageRulesText } from './store-messages';

// The workspace's online store and its products on a deal (69-store-products): browser-side types and
// presentation helpers. The api decides what a save may do; this only shows it before.

export const STORE_SECRETS = ['readKey', 'sendSecret', 'receiveSecret', 'feedKey'] as const;
export type StoreSecret = (typeof STORE_SECRETS)[number];

export interface StoreView {
  id: string;
  baseUrl: string;
  active: boolean;
  secrets: Record<StoreSecret, boolean>;
  check: { at: string; code: string | null; name: string | null } | null;
  /** Won deals in the store (70-store-sale-link S1). */
  sales: {
    sending: boolean;
    /** An admin chose not to send; otherwise it goes whenever the store is on. */
    paused: boolean;
    agentDiscountPercent: number;
    agentsMarkReceived: boolean;
    emailField: string | null;
    /** The store's own limit; null until a good read says it. */
    maxDiscountPercent: number | null;
  };
  /** What the store's panel may ask (78-store-messages). */
  messages: { defaultNumberId: string | null; testNumbers: string[]; tellMessages: boolean };
}

export type StoreTest =
  | { ok: true; name: string; test: boolean; products: number; view: StoreView }
  | { ok: false; code: string; view: StoreView };

export interface DealProduct {
  variantId: string;
  name: string;
  variant: string;
  priceCents: number;
  quantity: number;
  pricedAt: string;
  /** Of the store of now, not of the one before its address moved. */
  current: boolean;
}

/** The part of `GET /deals/:id` that this feature adds. */
export interface DealProducts {
  store: { name: string | null } | null;
  items: DealProduct[];
  /** What the store charges for them, when it is known and not what their prices here say. */
  storeCents: number | null;
  terms: DealTerms;
  /** What this person may do to the terms. */
  can: { discountPercent: number; receive: boolean };
  /** Won deals go to the store. */
  sending: boolean;
  /** The store was, or is being, told about this deal. */
  hasSale: boolean;
}

export interface DealTerms {
  discountCents: number;
  /** Null: none agreed, the customer chooses it in the store; 0: free. */
  shippingCents: number | null;
  /** Null: not received. */
  receivedCents: number | null;
}

export interface StoreProduct {
  variantId: string;
  name: string;
  variant: string;
  priceCents: number;
  status: 'open' | 'sold_out' | 'off';
  available: number | null;
  imageUrl: string | null;
}

/** `GET /deals/:id/store-products`. */
export interface StoreCatalog {
  store: { name: string };
  limits: { maxItems: number; maxQuantity: number; maxDiscountPercent: number };
  products: StoreProduct[];
  readAt: string;
}

// ------------------------------------------------------------------ the connection

export const secretLabels = (tr: Translate): Record<StoreSecret, string> => ({
  readKey: tr('store.readKey'),
  sendSecret: tr('store.sendSecret'),
  receiveSecret: tr('store.receiveSecret'),
  feedKey: tr('store.feedKey'),
});

export const secretUses: Record<StoreSecret, MessageKey> = {
  readKey: 'store.readKeyHint',
  sendSecret: 'store.sendSecretHint',
  receiveSecret: 'store.receiveSecretHint',
  feedKey: 'store.feedKeyHint',
};

const originOf = (address: string) => {
  try {
    return new URL(address.trim()).origin;
  } catch {
    return null;
  }
};

/** The address typed is of another store: the saved secrets do not go to it (criterion 4). */
export const movesStore = (saved: StoreView | null, address: string): boolean =>
  !!saved && originOf(address) !== originOf(saved.baseUrl);

/** It is to send, and nothing can be signed. */
export const lacksSecret = (s: StoreView) => !s.sales.paused && !s.secrets.sendSecret;

/** Whether a secret is filled in, for its empty field (criterion 3). */
export function secretState(
  tr: Translate,
  key: StoreSecret,
  saved: StoreView | null,
  address: string,
): string {
  if (!saved) return '';
  if (!saved.secrets[key]) return tr('store.notFilled');
  return tr(movesStore(saved, address) ? 'store.fillAgain' : 'store.filled');
}

const FAILURES: Record<string, MessageKey> = {
  unauthorized: 'store.unauthorized',
  not_found: 'store.notFound',
  other_environment: 'store.otherEnvironment',
  other_contract: 'store.otherContract',
  other_currency: 'store.otherCurrency',
  invalid_answer: 'store.invalidAnswer',
  busy: 'store.busy',
  refused: 'store.refused',
  redirect: 'store.redirect',
  timeout: 'store.timeout',
  too_large: 'store.tooLarge',
  blocked_address: 'store.blockedAddress',
  unreachable: 'store.unreachable',
  key_unreadable: 'store.keyUnreadable',
};

/** Why a read of the store failed, and what to check (criterion 8). */
export const storeFailureText = (tr: Translate, code: unknown): string =>
  tr(FAILURES[String(code)] ?? 'common.somethingWentWrongTryAgain', {
    currency: `${currencyText(tr, tr.currency)} (${currencySymbol(tr)})`,
  });

/**
 * The last test, as the page keeps it (criterion 8). `now` is the answer of a test just made: it
 * says more, and is all there is when the connection changed during it (criterion 5).
 */
export function checkText(
  tr: Translate,
  check: StoreView['check'],
  now: StoreTest | null = null,
): string {
  if (!check && !now) return tr('store.notTested');
  const time = check ? [tr('store.testedAt', { time: dateTimeText(tr, check.at) })] : [];
  const code = now ? (now.ok ? null : now.code) : check?.code;
  if (code) return [storeFailureText(tr, code), ...time].join(' ');
  const name = (now?.ok ? now.name : check?.name) ?? tr('store.store');
  if (!now?.ok) return [tr('store.answered', { name }), ...time].join(' ');
  const answer =
    now.products === 1
      ? tr('store.answeredProduct', { name })
      : tr('store.answeredProducts', { name, n: now.products });
  return [answer, ...(now.test ? [tr('store.testStore')] : []), ...time].join(' ');
}

function invalidStoreText(tr: Translate, body: Record<string, unknown>): string {
  if (body.field === 'agentDiscountPercent') return tr('sale.invalidPercent');
  if (body.field === 'emailField') return tr('sale.invalidEmailField');
  if (body.field === 'testNumbers') return tr('storeMessages.invalidNumbers');
  if (body.field === 'defaultNumberId') return tr('storeMessages.invalidNumber');
  const key = body.field as StoreSecret;
  const field = secretLabels(tr)[key];
  if (!field) return tr('store.invalidAddress');
  if (body.reason === 'repeated') return tr('store.repeated', { field });
  return key === 'readKey' || key === 'feedKey'
    ? tr('store.invalidKey', { field })
    : tr('store.invalidSigningSecret', { field });
}

function invalidItemsText(tr: Translate, body: Record<string, unknown>): string {
  const name = body.name ? String(body.name) : tr('store.aProduct');
  const max = Number(body.max ?? 0);
  switch (body.reason) {
    case 'price_changed':
      return tr('store.priceChanged', { name });
    case 'too_many_products':
      return tr('store.tooManyProducts', { max });
    case 'too_many_units':
      return tr('store.tooManyUnits', { name, max });
    case 'not_for_sale':
      return tr('store.itemNotForSale', { name });
    case 'sold_out':
      return tr('store.itemSoldOut', { name });
    case 'short_stock':
      return max === 1 ? tr('store.itemShortOne', { name }) : tr('store.itemShort', { name, max });
    case 'discount_too_high':
      return tr('sale.tooMuchDiscount', { max: moneyLabel(tr, max) });
    case 'value_too_high':
      return tr('store.valueTooHigh');
    default:
      return tr('sales.checkTheDataAndTryAgain');
  }
}

/** The api's error codes as the store page and the products section show them. */
export function storeErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_store':
      return invalidStoreText(tr, body);
    case 'invalid_items':
      return invalidItemsText(tr, body);
    case 'store_key_required':
      return tr('store.keyRequired');
    case 'store_exists':
      return tr('store.storeExists');
    case 'store_changed':
      return tr('store.storeChanged');
    case 'store_rate_limited':
      return tr('store.rateLimited');
    case 'store_check_failed':
    case 'store_unavailable':
      return storeFailureText(tr, body.code);
    case 'store_off':
      return tr('store.storeOff');
    case 'store_secret_required':
      return tr('sale.secretRequired');
    case 'received_locked':
      return tr('sale.receivedLocked');
    case 'sale_ordered':
      return tr('sale.ordered');
    case 'items_changed':
      return tr('store.itemsChanged');
    case 'deal_closed':
      return tr('store.dealClosed');
    case 'forbidden':
      return tr('sales.onlyAdminsCanDoThis');
    case 'not_found':
      return tr('sales.notFoundItMayHaveBeen');
    case 'invalid_request':
      return tr('sales.checkTheDataAndTryAgain');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

/** The rules of the sales that changed (70-store-sale-link criterion 4). */
function rulesText(tr: Translate, detail: Record<string, unknown>): string {
  const changes = (detail.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
  return Object.entries(changes)
    .map(([key, { from, to }]) => {
      if (key === 'agentDiscountPercent') {
        return tr('sale.ruleDiscount', { from: Number(from), to: Number(to) });
      }
      if (key === 'agentsMarkReceived')
        return tr(to ? 'sale.ruleReceiveOn' : 'sale.ruleReceiveOff');
      const name = (v: unknown) => (v ? String(v) : tr('sale.noField'));
      return tr('sale.ruleEmail', { from: name(from), to: name(to) });
    })
    .join('; ');
}

/** What an audit row of the store says (criterion 7). */
export function storeAuditText(
  tr: Translate,
  action: string,
  who: string,
  detail: Record<string, unknown>,
  where: string,
): string {
  const address = String(detail.address ?? '');
  if (action === 'store.create') return tr('store.createdStore', { who, address, where });
  if (action === 'store.on') return tr('store.turnedOn', { who, address, where });
  if (action === 'store.off') return tr('store.turnedOff', { who, address, where });
  if (action === 'store.sending_on') return tr('sale.startedSending', { who, address, where });
  if (action === 'store.sending_off') return tr('sale.stoppedSending', { who, address, where });
  if (action === 'store.rules') {
    return tr('sale.changedRules', { who, parts: rulesText(tr, detail), where });
  }
  if (action === 'store.messages') {
    return tr('storeMessages.changed', { who, parts: messageRulesText(tr, detail), where });
  }
  if (action === 'store.person') {
    const person = String(detail.person ?? '');
    if (!detail.user) return tr('storePeople.auditNobody', { who, person, where });
    const user = String(detail.user);
    return detail.byEmail
      ? tr('storePeople.auditByEmail', { person, user, where })
      : tr('storePeople.auditLinked', { who, person, user, where });
  }
  const names: Record<string, string> = {
    ...secretLabels(tr),
    baseUrl: tr('store.addressPart'),
  };
  const list = (keys: unknown) =>
    (Array.isArray(keys) ? keys : [])
      .map((k) => names[String(k)])
      .filter(Boolean)
      .join(', ');
  const cleared = list(detail.cleared);
  const said = [
    list(detail.changed),
    ...(cleared ? [tr('store.clearedPart', { fields: cleared })] : []),
  ].filter(Boolean);
  const parts = said.length ? ` (${said.join('; ')})` : '';
  return tr(detail.turnedOff ? 'store.changedStoreOff' : 'store.changedStore', {
    who,
    parts,
    where,
  });
}

// ------------------------------------------------------------------ products of a deal

/** "Camiseta (M)", as the api names a product. */
export const productLabel = (p: { name: string; variant: string }): string =>
  p.variant ? `${p.name} (${p.variant})` : p.name;

export const itemsTotal = (items: { priceCents: number; quantity: number }[]): number =>
  items.reduce((sum, i) => sum + i.priceCents * i.quantity, 0);

/** What the products of a deal are sold for: the store's own sum, once it says one. */
export const productsSum = (p: Pick<DealProducts, 'items' | 'storeCents'>): number =>
  p.storeCents ?? itemsTotal(p.items);

/** The day and time of the oldest price on the deal. */
export const pricesText = (tr: Translate, items: DealProduct[]): string => {
  const at = items.map((i) => i.pricedAt).sort()[0];
  return at ? tr('store.storePrices', { time: dateTimeText(tr, at) }) : '';
};

const canSell = (p: StoreProduct) =>
  p.status === 'open' && (p.available === null || p.available > 0);

/** Stock in words; empty when there is nothing to warn about (criterion 13). */
export function stockText(tr: Translate, p: StoreProduct | undefined): string {
  if (!p) return tr('store.gone');
  if (p.status === 'off') return tr('store.notForSale');
  if (!canSell(p)) return tr('store.soldOut');
  if (p.available === null) return '';
  return p.available === 1 ? tr('store.leftOne') : tr('store.left', { n: p.available });
}

/** The later of two reads of the store: a slow one never replaces what was read after it. */
export const latestCatalog = (a: StoreCatalog | null, b: StoreCatalog): StoreCatalog =>
  a && a.readAt > b.readAt ? a : b;

/** Priced after this read, by someone else's save: the read has nothing true to say about it. */
const pricedSince = (item: DealProduct, catalog: StoreCatalog) => item.pricedAt > catalog.readAt;

/** What changed in the store about a product of the deal, in words (criterion 20). */
export function productMarks(tr: Translate, item: DealProduct, catalog: StoreCatalog): string[] {
  if (pricedSince(item, catalog)) return [];
  const p = catalog.products.find((x) => x.variantId === item.variantId);
  if (!p) return [tr('store.gone')];
  const out: string[] = [];
  if (p.priceCents !== item.priceCents) {
    out.push(tr('store.priceNow', { price: moneyLabel(tr, p.priceCents) }));
  }
  if (!canSell(p)) out.push(stockText(tr, p));
  else if (p.available !== null && p.available < item.quantity) {
    out.push(
      p.available === 1 ? tr('store.shortStockOne') : tr('store.shortStock', { n: p.available }),
    );
  }
  return out;
}

export const hasNewPrices = (items: DealProduct[], catalog: StoreCatalog): boolean =>
  items.some((i) => {
    const p = catalog.products.find((x) => x.variantId === i.variantId);
    return !!p && p.priceCents !== i.priceCents && !pricedSince(i, catalog);
  });

/** One row of the dialog: a product of the store, of the deal, or both. */
export interface PickRow {
  variantId: string;
  name: string;
  variant: string;
  /** Null when it is gone from the store, or the store was not read. */
  product: StoreProduct | null;
  /** The units and price already on the deal. */
  old: DealProduct | null;
}

/** The deal's own products first, then what the store sells now (criterion 13). */
export function pickRows(items: DealProduct[], catalog: StoreCatalog | null): PickRow[] {
  const sold = new Map((catalog?.products ?? []).map((p) => [p.variantId, p]));
  const mine = new Set(items.map((i) => i.variantId));
  return [
    ...items.map((old) => {
      const product = sold.get(old.variantId) ?? null;
      const { variantId, name, variant } = product ?? old;
      return { variantId, name, variant, product, old };
    }),
    ...(catalog?.products ?? [])
      .filter((p) => !mine.has(p.variantId) && p.status !== 'off')
      .map((p) => ({
        variantId: p.variantId,
        name: p.name,
        variant: p.variant,
        product: p,
        old: null,
      })),
  ];
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Every word typed, in the name or the variant, without accents or case (criterion 13). */
export function searchRows(rows: PickRow[], q: string): PickRow[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const text = fold(`${r.name} ${r.variant}`);
    return words.every((w) => text.includes(w));
  });
}

/** The most units the dialog offers: what is there already never has to go down (criterion 15). */
export function maxUnits(row: PickRow, catalog: StoreCatalog | null): number {
  const had = row.old?.quantity ?? 0;
  if (!catalog || !row.product || !canSell(row.product)) return had;
  return Math.max(had, Math.min(catalog.limits.maxQuantity, row.product.available ?? Infinity));
}

/** The units of each row: what the person picked, else what the deal has. */
export const unitsOf = (row: PickRow, picked: Record<string, number>): number =>
  picked[row.variantId] ?? row.old?.quantity ?? 0;

/** The price a row is saved with: the store's for what is new or grows (criterion 14). */
export function rowPrice(row: PickRow, units: number): number {
  const grows = !row.old || units > row.old.quantity;
  return (grows ? row.product?.priceCents : row.old?.priceCents) ?? row.old?.priceCents ?? 0;
}

const baseOf = (items: DealProduct[]) =>
  items.map(({ variantId, quantity, priceCents }) => ({ variantId, quantity, priceCents }));

/** The body of `PUT /deals/:id/items` for what was picked in the dialog. */
export function pickBody(items: DealProduct[], rows: PickRow[], picked: Record<string, number>) {
  return {
    base: baseOf(items),
    items: rows.flatMap((row) => {
      const quantity = unitsOf(row, picked);
      if (quantity < 1) return [];
      const grows = !row.old || quantity > row.old.quantity;
      return [
        {
          variantId: row.variantId,
          quantity,
          ...(grows ? { seenPriceCents: rowPrice(row, quantity) } : {}),
        },
      ];
    }),
  };
}

/** The body of "Update prices": the same units with the prices just shown. */
export function refreshBody(items: DealProduct[], catalog: StoreCatalog) {
  const price = new Map(catalog.products.map((p) => [p.variantId, p.priceCents]));
  return {
    base: baseOf(items),
    refresh: true,
    items: items.map(({ variantId, quantity }) => {
      const seenPriceCents = price.get(variantId);
      return { variantId, quantity, ...(seenPriceCents === undefined ? {} : { seenPriceCents }) };
    }),
  };
}
