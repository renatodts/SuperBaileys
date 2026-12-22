import { contactName, phoneLabel } from './crm';
import type { MessageKey, Translate } from './i18n';
import { moneyLabel } from './sales';
import type { StoreView } from './store';

// Orders of the company's store (71-store-orders): browser-side types and what the panel says of them.
// A store may send words this version does not know; those are said in general words.

export interface StoreOrder {
  id: string;
  number: number;
  status: string;
  stage: string | null;
  canceling: boolean;
  test: boolean;
  orderedAt: string;
  items: { name: string | null; variant: string | null; quantity: number | null }[];
  totalCents: number | null;
  payment: string | null;
  delivery: string | null;
  tracking: { carrier: string | null; code: string | null; url: string | null } | null;
  refund: { state: string | null; cents: number | null } | null;
  panelUrl: string | null;
  contact: { id: string; name: string | null; phone: string | null } | null;
  via: string | null;
  buyer: { name: string | null; whatsapp: string | null; email: string | null };
  dealId: string | null;
}

/** `GET /store-orders`. */
export interface OrderPage {
  store: { name: string | null } | null;
  items: StoreOrder[];
  total: number;
  /** Still going on (criterion 15). */
  active: number;
  /** Without contact, in the whole company (criterion 20). */
  unlinked: number;
  page: number;
  pageSize: number;
}

/** `orders` of `GET /stores` (criterion 6). */
export interface OrdersStatus {
  receivedAt: string | null;
  refused: { at: string; code: string } | null;
}

/** Pages 1..n as one list; an order that moved between two reads shows once. */
export function mergeOrderPages(pages: OrderPage[]): OrderPage | null {
  const last = pages.at(-1);
  if (!last) return null;
  const items = new Map<string, StoreOrder>();
  for (const o of pages.flatMap((p) => p.items)) if (!items.has(o.id)) items.set(o.id, o);
  return { ...last, items: [...items.values()] };
}

export const hasMoreOrders = (p: OrderPage): boolean => p.page * p.pageSize < p.total;

export const storeName = (tr: Translate, page: Pick<OrderPage, 'store'> | null): string =>
  page?.store?.name ?? tr('store.store');

export const ordersCountLabel = (tr: Translate, active: number): string =>
  active ? tr('orders.ordersActive', { n: active }) : tr('orders.orders');

// ------------------------------------------------------------------ one order

/** Never what every object has, like "constructor": the words come from the store. */
const known = <T>(map: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

type Tone = 'good' | 'bad' | 'plain';

const STATUS: Record<string, [MessageKey, Tone]> = {
  awaiting_payment: ['orders.awaitingPayment', 'plain'],
  expired: ['orders.expired', 'bad'],
  canceled: ['orders.canceled', 'bad'],
};
const STAGE: Record<string, [MessageKey, Tone]> = {
  paid: ['orders.paid', 'good'],
  preparing: ['orders.preparing', 'good'],
  sent: ['orders.sent', 'good'],
  undelivered: ['orders.undelivered', 'bad'],
  delivered: ['orders.delivered', 'good'],
};

/** The state in words (criterion 17). A paid order whose stage is unknown is still paid. */
export function orderState(
  tr: Translate,
  o: Pick<StoreOrder, 'status' | 'stage' | 'canceling'>,
): { text: string; tone: Tone } {
  const found: [MessageKey, Tone] | undefined = o.canceling
    ? ['orders.canceling', 'bad']
    : o.status === 'paid'
      ? (known(STAGE, o.stage ?? 'paid') ?? STAGE.paid)
      : known(STATUS, o.status);
  const [key, tone] = found ?? ['orders.otherState', 'plain'];
  return { text: tr(key), tone };
}

/** "2 × Camiseta (M)" */
export function orderItemText(tr: Translate, i: StoreOrder['items'][number]): string {
  const name = i.name ?? tr('store.aProduct');
  const label = i.variant ? `${name} (${i.variant})` : name;
  return i.quantity === null ? label : `${i.quantity} × ${label}`;
}

const PAYMENT: Record<string, MessageKey> = {
  pix: 'orders.pix',
  card: 'orders.card',
  outside: 'orders.outside',
};
const DELIVERY: Record<string, MessageKey> = {
  carrier: 'orders.carrier',
  pickup: 'orders.pickup',
};

/** How it is paid and delivered, and who carries it (criterion 16); what is not known is left out. */
export function orderFacts(tr: Translate, o: StoreOrder): { label: string; value: string }[] {
  const { payment, delivery, tracking } = o;
  const facts: { label: string; value: string }[] = [];
  if (payment)
    facts.push({
      label: tr('orders.payment'),
      value: tr(known(PAYMENT, payment) ?? 'orders.otherPayment'),
    });
  if (delivery)
    facts.push({
      label: tr('orders.delivery'),
      value: tr(known(DELIVERY, delivery) ?? 'orders.otherDelivery'),
    });
  const code = [tracking?.carrier, tracking?.code].filter(Boolean).join(' · ');
  if (code) facts.push({ label: tr('orders.tracking'), value: code });
  return facts;
}

/** The refund's own amount and state, never the order's total (criterion 17). */
export function refundText(tr: Translate, o: Pick<StoreOrder, 'refund'>): string | null {
  if (!o.refund) return null;
  const { state, cents } = o.refund;
  const said =
    state === 'done'
      ? tr('orders.refundDone')
      : state === 'waiting'
        ? tr('orders.refundWaiting')
        : tr('orders.refundOther');
  return cents === null
    ? tr('orders.refund', { state: said })
    : tr('orders.refundOf', { value: moneyLabel(tr, cents), state: said });
}

const LINKED: Record<string, MessageKey> = {
  phone: 'orders.linkedByPhone',
  email: 'orders.linkedByEmail',
  created: 'orders.linkedByCreating',
};

/** How it found its contact, when that may be wrong (criterion 18). */
export const linkedText = (tr: Translate, o: Pick<StoreOrder, 'contact' | 'via'>): string | null =>
  o.contact && o.via && LINKED[o.via] ? tr(LINKED[o.via] as MessageKey) : null;

const plainName = (s: string | null | undefined) =>
  (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Who bought: the name when it is not the contact's; everything the store knows when there is no
 * contact, so that a person can find one (criteria 18, 20).
 */
export function buyerText(tr: Translate, o: Pick<StoreOrder, 'contact' | 'buyer'>): string | null {
  const { name, whatsapp, email } = o.buyer;
  if (o.contact) {
    const other = plainName(name) && plainName(name) !== plainName(o.contact.name);
    return other ? tr('orders.boughtBy', { who: name ?? '' }) : null;
  }
  const digits = whatsapp?.replace(/\D/g, '');
  const who = [name, digits ? phoneLabel(tr, digits) : whatsapp, email].filter(Boolean).join(' · ');
  return who ? tr('orders.boughtBy', { who }) : null;
}

export const orderContactText = (tr: Translate, c: NonNullable<StoreOrder['contact']>): string =>
  c.name?.trim() ? contactName(tr, c.name) : phoneLabel(tr, c.phone);

// ------------------------------------------------------------------ the store page

/** Whether orders are being received, or what is missing (criterion 6). */
export function receivingText(
  tr: Translate,
  store: Pick<StoreView, 'active' | 'secrets'>,
): { text: string; ok: boolean } {
  if (!store.secrets.receiveSecret) return { text: tr('orders.noSecret'), ok: false };
  if (!store.active) return { text: tr('orders.storeOff'), ok: false };
  return { text: tr('orders.receiving'), ok: true };
}

const REFUSED: Record<string, MessageKey> = {
  too_large: 'orders.refusedTooLarge',
  no_secret: 'orders.refusedNoSecret',
  bad_signature: 'orders.refusedSignature',
  store_off: 'orders.refusedOff',
  invalid_order: 'orders.refusedInvalid',
  wrong_environment: 'orders.refusedEnvironment',
};

export const refusedText = (tr: Translate, code: string): string =>
  tr(known(REFUSED, code) ?? 'orders.refusedOther');
