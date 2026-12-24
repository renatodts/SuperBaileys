import { dateTimeText } from './dates';
import type { Translate } from './i18n';
import { type OrdersStatus, receivingText, refusedText } from './orders';
import { queueLines, type StoreQueue } from './sale';
import { checkText, lacksSecret, type StoreView } from './store';
import {
  contactLines,
  readingText,
  refusedContactsText,
  type StoreContacts,
} from './store-contacts';
import { type CheckStatus, checkLine } from './store-events';
import { peopleLine, type StorePeople } from './store-people';

// The store as a short list (92-sales-tabs criterion 12): what each part is like, its problem first, so
// that nobody has to open one to know.

export type StorePart =
  'connection' | 'people' | 'sales' | 'messages' | 'contacts' | 'orders' | 'events';

export interface StorePartRow {
  id: StorePart;
  name: string;
  text: string | null;
  alert: boolean;
}

type Said = { text: string; alert: boolean };

export function storeParts(
  tr: Translate,
  s: {
    store: StoreView;
    queue: StoreQueue | null;
    orders: OrdersStatus | null;
    contacts: StoreContacts | null;
    check: CheckStatus | null;
    people: StorePeople | undefined;
    /** The number of new conversations, in words. */
    number: string | undefined;
  },
): StorePartRow[] {
  const { store } = s;
  /** The first problem, else the first thing there is to say. */
  const worst = (said: Said[]): Said | null => said.find((x) => x.alert) ?? said[0] ?? null;

  const connection: Said[] = [
    { text: tr(store.active ? 'store.on' : 'store.off'), alert: false },
    ...(store.check?.code ? [{ text: checkText(tr, store.check), alert: true }] : []),
  ];
  const sending = store.sales.sending;
  const sales: Said[] = [
    ...(store.active && lacksSecret(store) ? [{ text: tr('sale.noSecret'), alert: true }] : []),
    { text: tr(sending ? 'sale.on' : 'sale.notOn'), alert: false },
    ...(s.queue && sending
      ? queueLines(tr, s.queue).map((l) => ({ text: l.text, alert: l.tone === 'alert' }))
      : []),
  ];
  const reading = readingText(tr, store, s.contacts?.readAt ?? null);
  const refused = s.contacts ? refusedContactsText(tr, s.contacts) : '';
  const contacts: Said[] = [
    ...(s.contacts
      ? contactLines(tr, store, s.contacts).map((l) => ({
          text: l.text,
          alert: l.tone === 'alert',
        }))
      : []),
    ...(refused ? [{ text: refused, alert: true }] : []),
    { text: reading.text, alert: !reading.ok },
  ];
  const receiving = receivingText(tr, store);
  const checked = s.check && checkLine(tr, s.check);
  const orders: Said[] = [
    ...(receiving.ok ? [] : [{ text: receiving.text, alert: true }]),
    ...(s.orders?.refused
      ? [
          {
            text: tr('orders.lastRefused', {
              time: dateTimeText(tr, s.orders.refused.at),
              reason: refusedText(tr, s.orders.refused.code),
            }),
            alert: true,
          },
        ]
      : []),
    ...(checked?.alert ? [checked] : []),
    {
      text: s.orders?.receivedAt
        ? tr('orders.lastOrder', { time: dateTimeText(tr, s.orders.receivedAt) })
        : tr('orders.noneArrived'),
      alert: false,
    },
  ];
  const row = (id: StorePart, name: string, said: Said[]): StorePartRow => ({
    id,
    name,
    text: worst(said)?.text ?? null,
    alert: worst(said)?.alert ?? false,
  });
  return [
    row('connection', tr('store.connection'), connection),
    row('people', tr('storePeople.title'), s.people ? [peopleLine(tr, s.people)] : []),
    row('sales', tr('sale.title'), sales),
    row('messages', tr('storeMessages.title'), s.number ? [{ text: s.number, alert: false }] : []),
    row('contacts', tr('storeContacts.title'), contacts),
    row('orders', tr('orders.orders'), orders),
    row('events', tr('storeEvents.title'), []),
  ];
}
