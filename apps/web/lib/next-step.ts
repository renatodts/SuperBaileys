import type { MessageKey, Translate } from './i18n';
import { orderState, type StoreOrder } from './orders';
import { type DealSale, isOrdered, linkComesBack, refusedPart, saleOrder } from './sale';
import type { DealDetail } from './sales';

// The one next step of a deal (85-deal-page, AD-105): what the box on its page says and which button
// it highlights. The api decides what may be done; an action it would refuse is not offered here.

export type StepDeal = Pick<DealDetail, 'status' | 'canManage' | 'products'>;
type Order = Pick<StoreOrder, 'number' | 'status' | 'stage' | 'canceling' | 'panelUrl'>;

export type StepAction =
  | 'close'
  | 'send'
  | 'renew'
  | 'retry'
  | 'products'
  | 'contact'
  | 'store'
  | 'order'
  | 'copy'
  | 'lose'
  | 'reopen';

/** Always in this order, so that a button never changes place under a click. */
const ORDER: StepAction[] = [
  'close',
  'send',
  'renew',
  'retry',
  'products',
  'contact',
  'store',
  'copy',
  'lose',
  'reopen',
];

export interface Step {
  title: string;
  alert: boolean;
  /** The one to highlight: one of `actions`, or `order`, which is on the order's card (111-deal-actions). */
  primary: StepAction | null;
  actions: StepAction[];
  /** What closing an open deal does, by the sale it had before (111-deal-actions criterion 2). */
  close: MessageKey;
  /** The way of a sale in the store; null when it has none to show. */
  progress: { label: string; done: boolean }[] | null;
}

/** What may change in the products and the amounts (70-store-sale-link criteria 6, 7, 7a). */
export function saleEdits(deal: StepDeal, sale: DealSale | null) {
  const { terms, can, store, hasSale } = deal.products;
  const ordered = isOrdered(sale);
  const locked = terms.receivedCents !== null && !can.receive;
  const free = !ordered && !locked;
  return {
    ordered,
    locked,
    products: free && (deal.status === 'open' || (deal.status === 'won' && hasSale)),
    /** With at least one product on the deal. */
    amounts: free && deal.status !== 'lost' && store !== null,
  };
}

/** The order of the sale among those of the deal. */
export const orderOf = <T extends Pick<StoreOrder, 'number'>>(
  sale: DealSale | null,
  orders: T[],
): T | null =>
  (sale?.orderNumber && orders.find((o) => String(o.number) === sale.orderNumber)) || null;

/** Won, and the store has nothing against it and nothing left to be told. */
const settled = (sale: DealSale) => sale.status === 'settled' && !sale.problem && !sale.pending;

/** The customer has not got the link as it is now. */
const toSend = (sale: DealSale) =>
  settled(sale) && sale.state === 'waiting' && sale.link !== null && (!sale.sent || sale.sent.old);

function primaryOf(deal: StepDeal, sale: DealSale | null, order: Order | null): StepAction | null {
  const openOrder = order?.panelUrl ? 'order' : null;
  const paid = saleOrder(sale, order);
  if (deal.status === 'open') {
    if (paid === 'returned') return 'lose';
    return paid === 'ending' ? (openOrder ?? 'lose') : 'close';
  }
  if (!sale) return null;
  if (sale.can.retry) return 'retry';
  if (deal.status === 'lost') {
    return sale.status === 'settled' && sale.problem ? openOrder : null;
  }
  const { products, amounts } = saleEdits(deal, sale);
  if (sale.status === 'off') return deal.canManage ? 'store' : null;
  if (sale.status === 'refused') {
    const part = refusedPart(sale);
    if (part === 'contact') return 'contact';
    if (part === 'product' || part === 'items') return products ? 'products' : null;
    return part !== 'other' && amounts ? 'products' : null;
  }
  if (sale.status !== 'settled' || sale.pending) return null;
  if (paid === 'returned') return 'lose';
  if (paid === 'ending') return openOrder ?? 'lose';
  if (sale.problem === 'sold_out' || sale.problem === 'not_for_sale') {
    return products ? 'products' : null;
  }
  if (sale.problem === 'link_expired') return sale.can.renew ? 'renew' : null;
  if (sale.problem) return openOrder;
  if (!toSend(sale)) return null;
  return canSend(sale) ? 'send' : 'copy';
}

const canSend = (sale: DealSale) =>
  sale.link !== null &&
  !sale.to.noWhatsapp &&
  sale.to.conversationId !== null &&
  sale.to.heldBy === null;

function wonTitle(tr: Translate, sale: DealSale, order: Order | null) {
  const say = (title: string, alert = false) => ({ title, alert });
  // its products are gone, so the store is told that it ended: the lines under the title say so
  const ended = !sale.won && !sale.problem;
  if (ended && ['sending', 'settled'].includes(sale.status)) return say(tr('newDeal.done'));
  if (sale.status === 'sending') return say(tr('dealPage.sending'));
  if (sale.status === 'waiting') return say(tr('dealPage.storeWaits'));
  if (sale.status !== 'settled' || sale.problem) return say(tr('dealPage.attention'), true);
  if (sale.returned || sale.state === 'ordered') return orderTitle(tr, sale, order);
  if (sale.state === 'paying') return say(tr('dealPage.paying'));
  if (sale.state === 'canceled') return say(tr('dealPage.canceled'), true);
  if (sale.state !== 'waiting') return say(tr('newDeal.done'));
  return say(toSend(sale) ? tr('dealPage.linkReady') : tr('orders.awaitingPayment'));
}

/** The order in the title: its number, when the store told it, and how it is. */
function orderTitle(tr: Translate, sale: DealSale, order: Order | null) {
  const now = order && orderState(tr, order);
  const text = now?.text ?? tr(sale.returned ? 'orders.canceled' : 'orders.paid');
  const n = sale.orderNumber;
  const title = n === null ? text : `${tr('orders.number', { n })}: ${text}`;
  return { title, alert: sale.returned || now?.tone === 'bad' };
}

function titleOf(tr: Translate, deal: StepDeal, sale: DealSale | null, order: Order | null) {
  if (deal.status === 'open') {
    if (sale && saleOrder(sale, order)) return orderTitle(tr, sale, order);
    return { title: tr('dealPage.open'), alert: false };
  }
  if (deal.status === 'won') {
    return sale ? wonTitle(tr, sale, order) : { title: tr('newDeal.done'), alert: false };
  }
  const trouble = !!sale && (sale.can.retry || (sale.status === 'settled' && !!sale.problem));
  return { title: tr(trouble ? 'dealPage.lostAttention' : 'dealPage.lost'), alert: trouble };
}

/** Closed, link sent, paid, delivered: each counts when a later one happened (criterion 3). */
function progressOf(tr: Translate, deal: StepDeal, sale: DealSale | null, order: Order | null) {
  if (
    deal.status !== 'won' ||
    !sale?.won ||
    sale.state === 'canceled' ||
    sale.returned ||
    order?.canceling ||
    order?.status === 'canceled'
  ) {
    return null;
  }
  const delivered = order?.stage === 'delivered';
  const paid = delivered || sale.state === 'ordered';
  const sent = paid || sale.state === 'paying' || (!!sale.sent && !sale.sent.old);
  return [
    { label: tr('dealPage.wayClosed'), done: true },
    { label: tr('dealPage.wayLink'), done: sent },
    { label: tr('dealPage.wayPaid'), done: paid },
    { label: tr('dealPage.wayDelivered'), done: delivered },
  ];
}

function closeText(deal: StepDeal, sale: DealSale | null, paid: boolean): MessageKey {
  const { sending, items, hasSale } = deal.products;
  if (paid) return 'dealPage.backToSale';
  if (linkComesBack(deal.products, sale)) return 'dealPage.backToLink';
  // a sale that could not be read promises nothing
  return sending && items.length > 0 && (sale || !hasSale)
    ? 'newDeal.closeWithLink'
    : 'newDeal.close';
}

export function nextStep(
  tr: Translate,
  deal: StepDeal,
  sale: DealSale | null,
  order: Order | null,
): Step {
  const primary = primaryOf(deal, sale, order);
  const paid = saleOrder(sale, order);
  const over = paid === 'ending' || paid === 'returned';
  const offered = new Set<StepAction | null>([
    primary,
    ...(deal.status === 'open' && !over ? (['close'] as const) : []),
    ...(deal.status === 'open' || (deal.status === 'won' && over) ? (['lose'] as const) : []),
    ...(deal.status === 'lost' ? (['reopen'] as const) : []),
    ...(sale?.can.retry ? (['retry'] as const) : []),
    ...(sale?.can.renew ? (['renew'] as const) : []),
    ...(sale?.link ? (['copy'] as const) : []),
    ...(sale && canSend(sale) ? (['send'] as const) : []),
  ]);
  return {
    ...titleOf(tr, deal, sale, order),
    primary,
    actions: ORDER.filter((a) => offered.has(a)),
    close: closeText(deal, sale, paid === 'paid'),
    progress: progressOf(tr, deal, sale, order),
  };
}
