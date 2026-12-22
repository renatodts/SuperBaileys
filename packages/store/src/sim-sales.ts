import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { SaleWon, StoreInfo, StoreProduct } from './contract.js';
import { signMessage } from './sale.js';

// The sales of the simulated store (70-store-sale-link criterion 17): the rules of
// docs/store-contract.md about signature, versions, prices and link.

export interface SimSale {
  id: string;
  /** Highest version received, and the one whose terms are in force. */
  version: number;
  accepted: number;
  lost: boolean;
  terms: SaleWon | null;
  /** Price of each variant in the version in force. */
  prices: Map<string, number>;
  link: string;
  expiresAt: number;
  order: number | null;
  /** The terms the order was paid with. */
  paid: SaleWon | null;
  /** A payment is open right now: a new version waits for it. */
  paying: boolean;
  waiting: SaleWon | null;
}

export interface SimEvent {
  messageId: string;
  type: string;
  data: { id: string; version: number } & Partial<SaleWon>;
}

type Reply = [status: number, body: unknown];
export const EVENT_BODY_MAX = 64 * 1024;
const TOLERANCE_S = 5 * 60;

export function validSignature(
  secret: string,
  h: { id: string; timestamp: string; signature: string },
  body: string,
  nowMs: number,
): boolean {
  const at = Number(h.timestamp);
  if (!h.id || !Number.isInteger(at) || Math.abs(nowMs / 1000 - at) > TOLERANCE_S) return false;
  const want = Buffer.from(signMessage(secret, h.id, at, body));
  return h.signature.split(' ').some((s) => {
    const got = Buffer.from(s);
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

/** What makes a new price and a new link; the order of the items does not count. */
const commercial = (s: SaleWon) =>
  JSON.stringify([
    s.items.map((i) => `${i.variantId}\n${i.quantity}`).sort(),
    s.discountCents,
    s.shippingCents ?? null,
    s.received,
    s.receivedCents ?? null,
  ]);
const sumOf = (s: SaleWon, prices: Map<string, number>) =>
  s.items.reduce((sum, i) => sum + i.quantity * (prices.get(i.variantId) ?? 0), 0);

function problemOf(s: SimSale, products: StoreProduct[], nowMs: number): string | null {
  if (s.order !== null) {
    const same = !s.lost && s.terms && s.paid && commercial(s.terms) === commercial(s.paid);
    return same ? null : 'changed_after_order';
  }
  if (s.lost) return s.terms?.received ? 'refund_due' : null;
  for (const i of s.terms?.items ?? []) {
    const p = products.find((x) => x.variantId === i.variantId);
    if (!p || p.status === 'off') return 'not_for_sale';
    if (p.status === 'sold_out' || (p.available ?? i.quantity) < i.quantity) return 'sold_out';
  }
  return s.expiresAt <= nowMs ? 'link_expired' : null;
}

export function simSaleView(s: SimSale, products: StoreProduct[], nowMs: number) {
  const state =
    s.order !== null ? 'ordered' : s.lost ? 'canceled' : s.paying ? 'paying' : 'waiting';
  return {
    id: s.id,
    version: s.waiting ? s.accepted : s.version,
    state,
    pending: s.waiting !== null,
    link: s.link,
    order: s.order,
    received: s.terms?.received ?? false,
    itemsCents: s.terms ? sumOf(s.terms, s.prices) : 0,
    discountCents: s.terms?.discountCents ?? 0,
    problem: problemOf(s, products, nowMs),
  };
}

const invalid = (field: string): Reply => [400, { error: 'invalid', field }];

/** The prices of a version, or the field that is wrong. */
function pricesFor(
  data: SaleWon,
  before: SimSale | undefined,
  o: { info: StoreInfo; products: StoreProduct[] },
): Map<string, number> | string {
  const { limits } = o.info;
  const ids = new Set(data.items.map((i) => i.variantId));
  if (!data.items.length || data.items.length > limits.maxItems || ids.size < data.items.length) {
    return 'data.items';
  }
  const prices = new Map<string, number>();
  for (const [n, i] of data.items.entries()) {
    const p = o.products.find((x) => x.variantId === i.variantId);
    // money already received keeps the price the customer saw
    const kept = data.received ? before?.prices.get(i.variantId) : undefined;
    const price = kept ?? p?.priceCents;
    if (price === undefined) return `data.items.${n}.variantId`;
    if (i.quantity < 1 || i.quantity > limits.maxQuantity) return `data.items.${n}.quantity`;
    prices.set(i.variantId, price);
  }
  const sum = sumOf(data, prices);
  if (data.discountCents > (sum * limits.maxDiscountPercent) / 100) return 'data.discountCents';
  const due = sum - data.discountCents + (data.shippingCents ?? 0);
  return data.received && data.receivedCents !== due ? 'data.receivedCents' : prices;
}

/** Applies `sale.won` or `sale.lost` to `sales`. */
export function applySaleEvent(
  sales: Map<string, SimSale>,
  event: SimEvent,
  o: { info: StoreInfo; products: StoreProduct[]; origin: string; nowMs: number },
): Reply {
  const { data } = event;
  if (typeof data?.id !== 'string' || !data.id) return invalid('data.id');
  if (!Number.isInteger(data.version) || data.version < 1) return invalid('data.version');
  const old = sales.get(data.id);
  const answer = (s: SimSale, applied: boolean): Reply => [
    200,
    { applied, sale: simSaleView(s, o.products, o.nowMs) },
  ];
  if (old && data.version <= old.version) return answer(old, false);
  if (event.type === 'sale.lost') {
    if (!old) return [200, { applied: false }];
    Object.assign(old, {
      version: data.version,
      accepted: data.version,
      lost: true,
      waiting: null,
    });
    return answer(old, true);
  }
  if (event.type !== 'sale.won') return invalid('type');
  const won = data as SaleWon;
  if (!won.contact?.id) return invalid('data.contact.id');
  const same = old?.terms && !old.lost && commercial(old.terms) === commercial(won);
  const valid = old && old.expiresAt > o.nowMs;
  const renews = !old || !same || (!valid && old.terms?.contact.id === won.contact.id);
  if (old && (old.order !== null || !renews)) {
    // a paid order stays as it is; another contact alone changes no price and no term
    Object.assign(old, { version: won.version, accepted: won.version, lost: false, terms: won });
    return answer(old, true);
  }
  const prices = pricesFor(won, old, o);
  if (typeof prices === 'string') return invalid(prices);
  if (old?.paying) {
    Object.assign(old, { version: won.version, waiting: won });
    return answer(old, true);
  }
  const s: SimSale = {
    id: won.id,
    version: won.version,
    accepted: won.version,
    lost: false,
    terms: won,
    prices,
    link: old?.link ?? `${o.origin}/venda/${won.id}#${randomBytes(24).toString('base64url')}`,
    expiresAt: o.nowMs + o.info.limits.linkDays * 86_400_000,
    order: null,
    paid: null,
    paying: false,
    waiting: null,
  };
  sales.set(won.id, s);
  return answer(s, true);
}
