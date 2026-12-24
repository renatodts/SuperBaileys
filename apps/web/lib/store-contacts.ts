import { dateTimeText } from './dates';
import type { MessageKey, Translate } from './i18n';
import { type SaleLine, sendFailureText } from './sale';
import type { StoreView } from './store';

// The contacts of the workspace's store on its page (72-store-contacts criteria 12, 19).

export interface StoreContacts {
  told: number;
  waiting: number;
  givenUp: number;
  refused: number;
  refusedContacts: { id: string; name: string | null }[];
  hold: { until: string; code: string } | null;
  readAt: string | null;
}

/** What the card says of the contacts, the worst first. */
export function contactLines(tr: Translate, store: StoreView, c: StoreContacts): SaleLine[] {
  const count = (n: number, one: MessageKey, many: MessageKey) =>
    n === 1 ? tr(one) : tr(many, { n });
  const on = store.active && store.sales.sending;
  const out: SaleLine[] = [];
  if (on && c.hold) {
    const values = {
      reason: sendFailureText(tr, c.hold.code),
      time: dateTimeText(tr, c.hold.until),
    };
    out.push({ key: 'hold', text: tr('storeContacts.held', values), tone: 'alert' });
  }
  if (c.told > 0) {
    out.push({
      key: 'told',
      text: count(c.told, 'storeContacts.toldOne', 'storeContacts.toldMany'),
    });
  }
  // while it is off, what stopped goes with the others when it is turned on
  const waiting = on ? c.waiting : c.waiting + c.givenUp;
  if (waiting > 0) {
    const text = on
      ? count(waiting, 'storeContacts.waitingOne', 'storeContacts.waitingMany')
      : count(waiting, 'storeContacts.offOne', 'storeContacts.offMany');
    out.push({ key: 'waiting', text });
  }
  if (on && c.givenUp > 0) {
    const text = count(c.givenUp, 'storeContacts.givenUpOne', 'storeContacts.givenUpMany');
    out.push({ key: 'givenUp', text, tone: 'alert' });
  }
  if (out.length === 0 && c.refused === 0) {
    out.push({ key: 'none', text: tr('storeContacts.none'), tone: 'muted' });
  }
  return out;
}

/** What the store did not take; empty when it took everything. */
export function refusedContactsText(tr: Translate, c: StoreContacts): string {
  if (c.refused === 0) return '';
  if (c.refusedContacts.length === 0) return tr('storeContacts.refusedGone');
  return c.refused === 1
    ? tr('storeContacts.refusedOne')
    : tr('storeContacts.refusedMany', { n: c.refused });
}

/** Whether the store can read the changes, and when it last did. */
export function readingText(
  tr: Translate,
  store: StoreView,
  readAt: string | null,
): { ok: boolean; text: string } {
  if (!store.secrets.feedKey) return { ok: false, text: tr('storeContacts.noKey') };
  if (!store.active) return { ok: false, text: tr('storeContacts.keyOff') };
  const text = readAt
    ? tr('storeContacts.readAt', { time: dateTimeText(tr, readAt) })
    : tr('storeContacts.neverRead');
  return { ok: true, text };
}
