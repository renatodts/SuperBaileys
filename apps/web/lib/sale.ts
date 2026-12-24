import { dateTimeText } from './dates';
import { errorText } from './format';
import type { MessageKey, Translate } from './i18n';
import { isTooHigh, moneyInput, moneyLabel, parseMoney, storeMoneyLabel } from './money';
import type { StoreOrder } from './orders';
import type { DealStatus } from './sales';
import {
  type DealProduct,
  type DealProducts,
  type DealTerms,
  itemsTotal,
  productLabel,
  type StoreCatalog,
  type StoreView,
  storeErrorText,
  storeFailureText,
} from './store';

// A won deal in the workspace's store (70-store-sale-link): what the deal page and the store page say
// about it. The api decides what may be done; this only puts it in words.

/** `GET /deals/:id/sale`. */
export interface DealSale {
  won: boolean;
  status: 'sending' | 'waiting' | 'given_up' | 'refused' | 'settled' | 'off';
  code: string | null;
  field: string | null;
  product: string | null;
  nextAt: string | null;
  state: string | null;
  problem: string | null;
  pending: boolean;
  orderNumber: string | null;
  itemsCents: number | null;
  link: string | null;
  /** The same address works again when the deal is won again (111-deal-actions). */
  hadLink: boolean;
  /** Its order was canceled after it was paid, with nothing left to give back (111-deal-actions). */
  returned: boolean;
  answeredAt: string | null;
  can: { renew: boolean; retry: boolean; refresh: boolean };
  to: {
    name: string | null;
    phone: string | null;
    conversationId: string | null;
    /** Who answers that conversation instead of this person, who then cannot send in it. */
    heldBy: string | null;
    /** The contact has no address on WhatsApp (88-chat-sales-panel criterion 13). */
    noWhatsapp: boolean;
  };
  /** `store`: somebody in the store's panel sent it (81-store-link-sent). */
  sent: {
    by: string;
    at: string;
    conversationId: string | null;
    store: boolean;
    /** Before the link was renewed, or the deal closed again (85-deal-page). */
    old: boolean;
  } | null;
  /** Who in the store's panel asked for the sale, and who gave it up (79-store-sales). */
  asked: { created: string | null; lost: string | null };
}

/** What waits to be sent, in `GET /stores`. */
export interface StoreQueue {
  waiting: number;
  givenUp: number;
  hold: { until: string; code: string } | null;
}

// ------------------------------------------------------------------ discount, shipping, received

/** Products - discount + agreed shipping: the one amount of a sale (criterion 5). */
export const saleTotal = (itemsCents: number, t: DealTerms): number =>
  itemsCents - t.discountCents + (t.shippingCents ?? 0);

export const discountLimit = (itemsCents: number, percent: number): number =>
  Math.floor((itemsCents * percent) / 100);

/** What the person typed in the dialog; `received` null while the money is not marked. */
export interface TypedTerms {
  discount: string;
  shipping: string;
  /** Null follows the total. */
  received: { amount: string | null } | null;
}

/** The terms typed, or what is wrong with them. */
export function readTerms(
  tr: Translate,
  typed: TypedTerms,
  itemsCents: number,
): { ok: true; terms: DealTerms } | { ok: false; error: string } {
  const discount = parseMoney(tr, typed.discount);
  const shipping = parseMoney(tr, typed.shipping);
  const wrong = (field: MessageKey, raw: string) => ({
    ok: false as const,
    error: tr(isTooHigh(tr, raw) ? 'sale.amountTooHigh' : 'sale.invalidAmount', {
      field: tr(field),
    }),
  });
  if (!discount.ok) return wrong('sale.discount', typed.discount);
  if (!shipping.ok) return wrong('sale.shipping', typed.shipping);
  const terms = { discountCents: discount.cents ?? 0, shippingCents: shipping.cents };
  const total = saleTotal(itemsCents, { ...terms, receivedCents: null });
  if (!typed.received) return { ok: true, terms: { ...terms, receivedCents: null } };
  if (typed.received.amount === null)
    return { ok: true, terms: { ...terms, receivedCents: total } };
  const received = parseMoney(tr, typed.received.amount);
  if (!received.ok || received.cents === null)
    return wrong('sale.receivedAmount', typed.received.amount);
  return { ok: true, terms: { ...terms, receivedCents: received.cents } };
}

/** How the amounts of a deal are typed when the dialog opens. */
export const typedOf = (tr: Translate, t: DealTerms): TypedTerms => ({
  discount: t.discountCents === 0 ? '' : moneyInput(tr, t.discountCents),
  shipping: moneyInput(tr, t.shippingCents),
  received: t.receivedCents === null ? null : { amount: moneyInput(tr, t.receivedCents) },
});

/**
 * Somebody saved other amounts while the dialog was open: what the person changed stays, and the rest
 * shows what the deal has now, so saving again never undoes what they did not see (criterion 7).
 */
export function mergeTyped(typed: TypedTerms, before: TypedTerms, now: TypedTerms): TypedTerms {
  const same = (k: keyof TypedTerms) => JSON.stringify(typed[k]) === JSON.stringify(before[k]);
  return {
    discount: same('discount') ? now.discount : typed.discount,
    shipping: same('shipping') ? now.shipping : typed.shipping,
    received: same('received') ? now.received : typed.received,
  };
}

/** The warning of a received amount that is not the one the store expects (criterion 6). */
export function receivedWarning(tr: Translate, itemsCents: number, t: DealTerms): string | null {
  const due = saleTotal(itemsCents, t);
  if (t.receivedCents === null || t.receivedCents === due) return null;
  return tr('sale.receivedDiffers', {
    due: moneyLabel(tr, due),
    difference: moneyLabel(tr, Math.abs(t.receivedCents - due)),
  });
}

// ------------------------------------------------------------------ what a change of status does

/** What the store says now against the deal, before winning it (criterion 20). */
export function winWarnings(
  tr: Translate,
  { items, terms }: Pick<DealProducts, 'items' | 'terms'>,
  catalog: StoreCatalog | null,
  unread: string | null,
): string[] {
  const out: string[] = [];
  const now: DealProduct[] = [];
  for (const i of items) {
    const p = catalog?.products.find((x) => x.variantId === i.variantId);
    const name = productLabel(i);
    now.push(p ? { ...i, priceCents: p.priceCents } : i);
    if (!catalog) continue;
    if (!p) {
      out.push(tr('sale.winGone', { name }));
      continue;
    }
    if (p.priceCents !== i.priceCents) {
      const [from, to] = [moneyLabel(tr, i.priceCents), moneyLabel(tr, p.priceCents)];
      out.push(tr('sale.winPrice', { name, from, to }));
    }
    if (p.status === 'off') out.push(tr('sale.winNotForSale', { name }));
    else if (p.status === 'sold_out' || p.available === 0) {
      out.push(tr('sale.winSoldOut', { name }));
    } else if (p.available !== null && p.available < i.quantity) {
      out.push(tr('sale.winShort', { name, quantity: i.quantity, available: p.available }));
    }
  }
  const due = saleTotal(itemsTotal(now), terms);
  if (terms.receivedCents !== null && terms.receivedCents !== due) {
    const received = moneyLabel(tr, terms.receivedCents);
    out.push(tr('sale.winReceived', { received, due: moneyLabel(tr, due) }));
  }
  if (!catalog) out.push(tr('sale.winUnread', { reason: unread ?? '' }).trim());
  return out;
}

export const isOrdered = (sale: DealSale | null): boolean =>
  sale?.state === 'ordered' && sale.orderNumber !== null;

/**
 * Where the order of a sale is (111-deal-actions criterion 2); null while nobody paid. `ending`: somebody
 * asked to cancel it, or the money was not all given back yet.
 */
export type SaleOrder = 'paid' | 'ending' | 'returned';

export function saleOrder(
  sale: DealSale | null,
  order: Pick<StoreOrder, 'status' | 'canceling'> | null,
): SaleOrder | null {
  if (sale?.returned) return 'returned';
  if (sale?.state !== 'ordered') return null;
  return order && (order.canceling || order.status === 'canceled') ? 'ending' : 'paid';
}

/** The earlier link of an open deal is what closing it brings back (111-deal-actions criterion 2). */
export const linkComesBack = (
  { items, sending }: Pick<DealProducts, 'items' | 'sending'>,
  sale: DealSale | null,
): boolean =>
  !!sale?.hadLink && !sale.returned && sale.state !== 'ordered' && sending && items.length > 0;

/** What reopening, losing or deleting does to a sale the store has (criterion 30). */
export function closingNotes(
  tr: Translate,
  deal: { status: DealStatus; products: Pick<DealProducts, 'hasSale' | 'terms'> },
  sale: DealSale | null,
  order: SaleOrder | null = saleOrder(sale, null),
): string[] {
  if (!deal.products.hasSale) return [];
  return [
    ...(deal.status === 'won' && !order ? [tr('sale.closeLink')] : []),
    ...(order === 'paid' ? [tr('sale.closeOrdered')] : []),
    ...(order === 'ending' ? [tr('sale.closeEnding')] : []),
    ...(deal.products.terms.receivedCents !== null ? [tr('sale.closeReceived')] : []),
  ];
}

// ------------------------------------------------------------------ the sale in words (criterion 19)

/** Why the store did not take the sale: two keys are used here, so neither is blamed alone. */
export function sendFailureText(tr: Translate, code: string | null): string {
  if (code === null) return '';
  if (code === 'unauthorized' || code === 'bad_signature') return tr('sale.refusedKeys');
  if (code === 'rate_limited') return tr('store.busy');
  if (code === 'key_unreadable') return tr('sale.unreadableKeys');
  return storeFailureText(tr, code);
}

type Refusal = Pick<DealSale, 'code' | 'field' | 'product'>;

/** The part of the sale the store refused. */
export function refusedPart(sale: Refusal) {
  const field = (sale.field ?? '').replace(/^data\./, '');
  const at = (name: string) => field === name || field.startsWith(`${name}.`);
  if (sale.product) return 'product';
  if (at('items') || sale.code === 'message_too_large') return 'items';
  if (at('discountCents')) return 'discount';
  if (at('shippingCents')) return 'shipping';
  if (at('received') || at('receivedCents')) return 'received';
  return at('contact') ? 'contact' : 'other';
}

export function refusalText(tr: Translate, sale: Refusal): string {
  switch (refusedPart(sale)) {
    case 'product':
      return tr('sale.refusedProduct', { name: sale.product });
    case 'items':
      return tr('sale.refusedItems');
    case 'discount':
      return tr('sale.refusedDiscount');
    case 'shipping':
      return tr('sale.refusedShipping');
    case 'received':
      return tr('sale.refusedReceived');
    case 'contact':
      return tr('sale.refusedContact');
    default:
      return tr('sale.refusedOther');
  }
}

const KNOWN_STATES = ['waiting', 'paying', 'ordered', 'canceled'];

function stateText(tr: Translate, sale: DealSale): string {
  switch (sale.state) {
    case 'waiting':
      return tr('sale.stateWaiting');
    case 'paying':
      return tr('sale.statePaying');
    case 'ordered':
      return sale.orderNumber
        ? tr('sale.stateOrdered', { order: sale.orderNumber })
        : tr('sale.stateOrderedNoNumber');
    case 'canceled':
      return tr('sale.stateCanceled');
    default:
      return tr('sale.stateOther');
  }
}

function problemText(tr: Translate, sale: DealSale): string {
  switch (sale.problem) {
    case 'sold_out':
      return tr('sale.problemSoldOut');
    case 'not_for_sale':
      return tr('sale.problemNotForSale');
    case 'link_expired':
      return sale.orderNumber ? tr('sale.problemExpiredOrder') : tr('sale.problemExpired');
    case 'changed_after_order':
      return tr('sale.problemChangedAfterOrder');
    case 'refund_due':
      return tr('sale.problemRefundDue');
    default:
      return tr('sale.problemOther');
  }
}

export interface SaleLine {
  key: string;
  text: string;
  tone?: 'strong' | 'alert' | 'muted';
}

/** What the box says of the earlier sale of a deal that is open again (111-deal-actions criteria 2, 4). */
function earlierLines(
  tr: Translate,
  sale: DealSale,
  products: Pick<DealProducts, 'items' | 'terms' | 'sending'>,
  order: SaleOrder | null,
): SaleLine[] {
  const said: Record<SaleOrder, MessageKey> = {
    paid: 'dealPage.orderGoesOn',
    ending: 'dealPage.cancelingGoesOn',
    returned: 'dealPage.sellAgain',
  };
  const out: SaleLine[] = order ? [{ key: 'earlier', text: tr(said[order]) }] : [];
  // the store may say it is being paid still: then the link did not stop
  const stopped = sale.status === 'settled' && sale.state === 'canceled';
  if (stopped && linkComesBack(products, sale)) {
    out.push({ key: 'earlier', text: tr('dealPage.linkStopped') });
  } else if (!order && !stopped && sale.state) {
    out.push({ key: 'state', text: stateText(tr, sale), tone: 'strong' });
  }
  if (products.terms.receivedCents !== null) {
    out.push({ key: 'received', text: tr('sale.closeReceived'), tone: 'alert' });
  } else if (sale.problem === 'refund_due') {
    // it was lost before, which took the mark of the money away
    out.push({ key: 'problem', text: problemText(tr, sale), tone: 'alert' });
  }
  return out;
}

/** Everything the box says about the sale under its title, from the most urgent on. */
export function saleLines(
  tr: Translate,
  sale: DealSale,
  deal: {
    status: DealStatus;
    products: Pick<DealProducts, 'items' | 'terms' | 'sending'>;
  },
  order: SaleOrder | null = saleOrder(sale, null),
): SaleLine[] {
  const { items } = deal.products;
  const open = deal.status === 'open';
  const out: SaleLine[] = [];
  const reason = sendFailureText(tr, sale.code);
  if (sale.status === 'sending') {
    if (!sale.won) {
      out.push({ key: 'status', text: tr(open ? 'dealPage.stoppingLink' : 'sale.sendingLost') });
    }
  } else if (sale.status === 'waiting') {
    const time = sale.nextAt ? dateTimeText(tr, sale.nextAt) : '';
    out.push({ key: 'status', text: tr('sale.waiting', { reason, time }), tone: 'alert' });
  } else if (sale.status === 'given_up') {
    out.push({ key: 'status', text: tr('sale.givenUp', { reason }), tone: 'alert' });
  } else if (sale.status === 'off') {
    out.push({ key: 'status', text: tr('sale.off'), tone: 'alert' });
  } else if (sale.status === 'refused') {
    const text = `${tr('sale.refused')} ${refusalText(tr, sale)}`;
    out.push({ key: 'status', text, tone: 'alert' });
  }
  if (!sale.state || !sale.answeredAt) return out;
  const time = dateTimeText(tr, sale.answeredAt);
  if (sale.status !== 'settled') {
    out.push({ key: 'last', text: tr('sale.lastAnswer', { time }), tone: 'muted' });
  }
  // the title of the box says the state of a sale the store has as it is now (85-deal-page)
  const said =
    sale.won && sale.status === 'settled' && !sale.problem && KNOWN_STATES.includes(sale.state);
  if (open) out.push(...earlierLines(tr, sale, deal.products, order));
  // the order's card says how one that was given back ended
  else if (!said && order !== 'returned') {
    out.push({ key: 'state', text: stateText(tr, sale), tone: 'strong' });
  }
  if (sale.pending) out.push({ key: 'pending', text: tr('sale.pending') });
  if (sale.problem && !open) {
    out.push({ key: 'problem', text: problemText(tr, sale), tone: 'alert' });
  }
  if (!open && order === 'returned') {
    const text = tr(deal.status === 'won' ? 'dealPage.sellAgain' : 'dealPage.sellAgainLost');
    out.push({ key: 'earlier', text });
  }
  if (deal.status === 'won' && order === 'ending') {
    out.push({ key: 'earlier', text: tr('dealPage.cancelingGoesOn') });
  }
  const here = itemsTotal(items);
  if (sale.won && sale.status === 'settled' && !sale.pending && sale.itemsCents !== null) {
    if (sale.itemsCents !== here) {
      const store = storeMoneyLabel(tr, sale.itemsCents);
      const text = tr('sale.storeSum', { store, here: moneyLabel(tr, here) });
      out.push({ key: 'sum', text });
    }
  }
  if (sale.status === 'settled') {
    out.push({ key: 'time', text: tr('sale.asOf', { time }), tone: 'muted' });
  }
  return out;
}

// ------------------------------------------------------------------ the store page (criterion 28)

/** How the queue of the store is, one line for each thing to know. */
export function queueLines(tr: Translate, q: StoreQueue): SaleLine[] {
  const count = (n: number, one: MessageKey, many: MessageKey) =>
    n === 1 ? tr(one) : tr(many, { n });
  const out: SaleLine[] = [];
  if (q.hold) {
    const values = {
      reason: sendFailureText(tr, q.hold.code),
      time: dateTimeText(tr, q.hold.until),
    };
    out.push({ key: 'hold', text: tr('sale.held', values), tone: 'alert' });
  }
  if (q.waiting > 0) {
    out.push({ key: 'waiting', text: count(q.waiting, 'sale.waitingOne', 'sale.waitingMany') });
  }
  if (q.givenUp > 0) {
    const text = count(q.givenUp, 'sale.givenUpOne', 'sale.givenUpMany');
    out.push({ key: 'givenUp', text, tone: 'alert' });
  }
  return out;
}

/** What turning the sending off does, with the sales still waiting (criterion 2). */
export function stopQuestion(tr: Translate, q: StoreQueue | null): string {
  const n = (q?.waiting ?? 0) + (q?.givenUp ?? 0);
  const left =
    n === 0 ? '' : n === 1 ? tr('sale.sendOffWaitingOne') : tr('sale.sendOffWaiting', { n });
  return `${tr('sale.sendOffQuestion')} ${left}`.trim();
}

/** The choices of the e-mail field; one that is gone stays, marked, until another is chosen. */
export function emailChoices(
  tr: Translate,
  fields: { key: string; label: string; type: string }[],
  chosen: StoreView['sales']['emailField'],
): { value: string; label: string }[] {
  const options = fields
    .filter((f) => f.type === 'email')
    .map((f) => ({ value: f.key, label: f.label }));
  if (chosen && !options.some((o) => o.value === chosen)) {
    const label = fields.find((f) => f.key === chosen)?.label ?? chosen;
    options.unshift({ value: chosen, label: tr('sale.emailFieldGone', { field: label }) });
  }
  return [{ value: '', label: tr('sale.noEmail') }, ...options];
}

// ------------------------------------------------------------------ refusals

/** The api's error codes as the sale's screens show them. */
export function saleErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_terms':
      return body.reason === 'discount_too_high'
        ? tr('sale.tooMuchDiscount', { max: moneyLabel(tr, Number(body.max ?? 0)) })
        : tr('store.valueTooHigh');
    case 'terms_changed':
      return tr('sale.termsChanged');
    case 'no_products':
      return tr('sale.noProducts');
    case 'deal_closed':
      return tr('sale.closedDeal');
    case 'no_link':
      return tr('sale.noLink');
    case 'no_conversation':
      return tr('sale.noConversation');
    case 'no_recipient':
      return tr('sale.noWhatsapp');
    case 'invalid_conversation':
      return tr('chatPanel.otherContact');
    case 'cannot_renew':
      return tr('sale.cannotRenew');
    case 'cannot_retry':
      return tr('sale.cannotRetry');
    case 'store_check_failed':
    case 'store_unavailable':
      return sendFailureText(tr, String(body.code));
    case 'not_owner':
      return errorText(tr, code, body.ownerName as string | null | undefined);
    default:
      return storeErrorText(tr, code, body);
  }
}
