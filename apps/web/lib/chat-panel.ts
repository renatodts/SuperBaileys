import type { Translate } from './i18n';
import { orderState, type StoreOrder, type Tone } from './orders';
import { dealStatusLabels } from './sales';
import type { ChoiceStore } from './workspace-choice';

// The panel beside a conversation (88-chat-sales-panel): what the browser remembers of it, and the words
// of what a contact bought.

export type PanelTab = 'contact' | 'sales';
export const PANEL_TABS: readonly PanelTab[] = ['contact', 'sales'];

/** From this width the panel is beside the messages; the same number is in inbox.css. */
export const DOCKED_MEDIA = '(min-width: 1200px)';

const panelKey = (userId: string) => `sb:chat-panel:${userId}`;

/** The tab the person left open beside the messages; null when it was closed, or never opened. */
export function readPanel(store: ChoiceStore | null | undefined, userId: string): PanelTab | null {
  try {
    const kept = store?.getItem(panelKey(userId));
    return PANEL_TABS.find((t) => t === kept) ?? null;
  } catch {
    return null;
  }
}

export function writePanel(
  store: ChoiceStore | null | undefined,
  userId: string,
  tab: PanelTab | null,
): void {
  try {
    store?.setItem(panelKey(userId), tab ?? '');
  } catch {
    // a browser that keeps nothing: the panel starts closed
  }
}

// ------------------------------------------------------------------ what a contact bought

export type ClosedSale =
  | {
      kind: 'deal';
      id: string;
      title: string;
      valueCents: number | null;
      status: 'won' | 'lost';
      at: string;
      trouble: boolean;
      saleState: string | null;
      order: StoreOrder | null;
    }
  | { kind: 'order'; id: string; at: string; order: StoreOrder };

/** `GET /contacts/:id/sales`. */
export interface ClosedSales {
  goingOn: number;
  items: ClosedSale[];
  total: number;
  page: number;
  pageSize: number;
}

/** The one state of a row (criterion 4): it never says other than the page of the deal. */
export function closedSaleState(tr: Translate, s: ClosedSale): { text: string; tone: Tone } {
  if (s.kind === 'order') return orderState(tr, s.order);
  if (s.trouble) return { text: tr('chatPanel.attention'), tone: 'bad' };
  if (s.status === 'lost') return { text: dealStatusLabels(tr).lost, tone: 'plain' };
  const waiting = s.saleState === 'waiting' || s.saleState === 'paying';
  // an order that ended without being paid is not the end while the store waits for the customer
  const over = !!s.order && ['expired', 'canceled'].includes(s.order.status);
  if (s.order && !(over && waiting)) return orderState(tr, s.order);
  if (waiting) return { text: tr('orders.awaitingPayment'), tone: 'plain' };
  if (s.saleState === 'ordered') return { text: tr('orders.paid'), tone: 'good' };
  if (s.saleState === 'canceled') return { text: tr('dealPage.canceled'), tone: 'bad' };
  return { text: dealStatusLabels(tr).won, tone: 'good' };
}

/** The spoken name of the button: a bare number would not say of what. */
export const salesButtonLabel = (tr: Translate, goingOn: number): string =>
  goingOn > 0 ? tr('chatPanel.salesGoingOn', { n: goingOn }) : tr('sales.sales');

/** Pages 1..n as one list; a row that moved between two reads shows once. */
export function mergeSales(pages: ClosedSales[]): ClosedSales | null {
  const last = pages.at(-1);
  if (!last) return null;
  const items = new Map<string, ClosedSale>();
  for (const s of pages.flatMap((p) => p.items)) if (!items.has(s.id)) items.set(s.id, s);
  return { ...last, items: [...items.values()] };
}

export const hasMoreSales = (p: ClosedSales): boolean => p.page * p.pageSize < p.total;
