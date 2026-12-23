import type { Translate } from './i18n';
import { orderContactText, orderState, type StoreOrder, type Tone } from './orders';

// What a company sold (92-sales-tabs): browser-side types and what a row says. The state is the api's: the
// row, its filter and its count never say different things.

export type SaleState =
  | 'attention'
  | 'paid'
  | 'link'
  | 'waiting'
  | 'returned'
  | 'canceled'
  | 'sending'
  | 'done'
  | 'other';
export type SaleFilter = SaleState | 'none';

export interface CompanySale {
  kind: 'deal' | 'order';
  id: string;
  at: string;
  state: SaleState;
  deal: { id: string; title: string; status: 'open' | 'won' | 'lost' } | null;
  valueCents: number | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
  owner: string | null;
  inConversation: boolean;
  askedBy: string | null;
  site: boolean;
  linkSent: boolean;
  trouble: boolean;
  order: StoreOrder | null;
}

/** `GET /sales`; the last three come with page 1. */
export interface CompanySales {
  items: CompanySale[];
  total: number;
  page: number;
  pageSize: number;
  counts?: Record<SaleFilter | 'all', number>;
  month?: { team: number; site: number };
  store?: boolean;
}

/** Pages 1..n as one list; a row that moved between two reads shows once. */
export function mergeCompanySales(
  pages: CompanySales[],
): (CompanySales & { more: boolean }) | null {
  const [first, last] = [pages[0], pages.at(-1)];
  if (!first || !last) return null;
  const items = new Map<string, CompanySale>();
  for (const s of pages.flatMap((p) => p.items)) if (!items.has(s.id)) items.set(s.id, s);
  const more = last.page * last.pageSize < first.total;
  return { ...first, items: [...items.values()], more };
}

/** The filters that the person can pick, in order: one with nothing is out, unless it is the one picked. */
export function saleFilters(
  tr: Translate,
  counts: NonNullable<CompanySales['counts']>,
  picked: SaleFilter | null,
): { id: SaleFilter | null; label: string }[] {
  const names: [SaleFilter | null, string][] = [
    [null, tr('closedSales.all')],
    ['attention', tr('chatPanel.attention')],
    ['link', tr('closedSales.linkToSend')],
    ['waiting', tr('orders.awaitingPayment')],
    ['paid', tr('closedSales.paid')],
    ['done', tr('closedSales.outside')],
    ['returned', tr('closedSales.returned')],
    ['canceled', tr('closedSales.canceled')],
    ['none', tr('closedSales.noContact')],
  ];
  return names
    .map(([id, label]) => ({ id, label, n: counts[id ?? 'all'] }))
    .filter(({ id, n }) => id === null || n > 0 || id === picked)
    .map(({ id, label, n }) => ({ id, label: tr('closedSales.count', { label, n }) }));
}

export function saleStateText(tr: Translate, s: CompanySale): { text: string; tone: Tone } {
  switch (s.state) {
    case 'link':
      return { text: tr('closedSales.linkToSend'), tone: 'plain' };
    // also after an order that ended unpaid: the customer can still buy
    case 'waiting':
      return { text: tr('orders.awaitingPayment'), tone: 'plain' };
    case 'sending':
      return { text: tr('dealPage.sending'), tone: 'plain' };
    case 'done':
      return { text: tr('closedSales.saleClosed'), tone: 'good' };
    case 'attention':
      if (s.trouble) return { text: tr('chatPanel.attention'), tone: 'bad' };
  }
  if (s.order) return orderState(tr, s.order);
  if (s.state === 'paid') return { text: tr('orders.paid'), tone: 'good' };
  if (s.state === 'canceled') return { text: tr('dealPage.canceled'), tone: 'bad' };
  return { text: tr('orders.otherState'), tone: 'plain' };
}

/** Who bought: the contact, or what the store knows of the buyer. */
export function saleWho(tr: Translate, s: CompanySale): string {
  if (s.contact) return orderContactText(tr, s.contact);
  return (
    s.order?.buyer.name ??
    tr(s.order?.via === 'erased' ? 'privacy.erasedBuyer' : 'orders.noContact')
  );
}

export const saleWhat = (tr: Translate, s: CompanySale): string =>
  s.kind === 'order' && s.order
    ? tr('orders.number', { n: String(s.order.number) })
    : (s.deal?.title ?? '');

/** By whom, or where, it was sold (criterion 8). */
export function saleFrom(tr: Translate, s: CompanySale): string {
  if (s.site) return tr('closedSales.onTheSite');
  if (s.askedBy) return tr('closedSales.inStorePanel', { name: s.askedBy });
  if (!s.owner) return tr('sales.noOwner');
  return s.inConversation ? tr('closedSales.inConversation', { name: s.owner }) : s.owner;
}

/** What the row's button is for; pressing it only opens the sale (criterion 9). */
export function saleAction(tr: Translate, s: CompanySale): { text: string; needed: boolean } {
  if (s.kind === 'order' && !s.contact) return { text: tr('orders.chooseContact'), needed: true };
  if (s.state === 'link') return { text: tr('closedSales.sendLink'), needed: true };
  if (s.state === 'waiting' && s.linkSent) {
    return { text: tr('closedSales.resendLink'), needed: false };
  }
  return { text: tr('closedSales.seeSale'), needed: false };
}
