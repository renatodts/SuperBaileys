import { dateTimeText } from './dates';
import type { MessageKey, Translate } from './i18n';
import { refusedText } from './orders';
import { refusalText, sendFailureText } from './sale';
import { storeFailureText } from './store';
import { askedFailureText } from './store-messages';

// What went to the store and came from it (73-store-check S3), and the daily check of its orders:
// browser-side types and what the panel says of them.

export interface StoreEvent {
  id: string;
  at: string;
  direction: 'out' | 'in';
  type: string;
  byCheck: boolean;
  record: { kind: 'deal' | 'contact' | 'conversation'; id: string; exists: boolean } | null;
  number: number | null;
  version: number | null;
  result: 'done' | 'known' | 'refused' | 'failed';
  code: string | null;
  field: string | null;
  count: number;
  now: 'waiting' | 'given_up' | 'replaced' | 'off' | null;
  nextAt: string | null;
  canRetry: boolean;
}

/** `GET /store-events`. */
export interface EventPage {
  store: { id: string; name: string | null } | null;
  items: StoreEvent[];
  nextCursor: string | null;
}

/** Pages one after the other; one that moved up between two reads shows once, where it is now. */
export function joinEvents(pages: EventPage[]): StoreEvent[] {
  const seen = new Map<string, StoreEvent>();
  for (const e of pages.flatMap((p) => p.items)) if (!seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()];
}

const KINDS: Record<string, MessageKey> = {
  'sale.won': 'storeEvents.saleWon',
  'sale.lost': 'storeEvents.saleLost',
  'contact.changed': 'storeEvents.contactChanged',
  'contact.deleted': 'storeEvents.contactDeleted',
  'order.changed': 'storeEvents.order',
  'message.refused': 'storeEvents.message',
  'message.requested': 'storeMessages.asked',
  'sale.requested': 'storeSales.asked',
  'sale.loss_requested': 'storeSales.lossAsked',
  'message.changed': 'storeMessages.result',
  'team.changed': 'storePeople.title',
  'changes.refused': 'storeEvents.reading',
  'orders.check': 'storeEvents.ordersCheck',
};
export const eventTitle = (tr: Translate, e: StoreEvent): string =>
  tr(KINDS[e.type] ?? 'storeEvents.title');

/** Somebody clicked in the store's panel, and read there why it did not work. */
const isAsked = (e: StoreEvent) => e.type.endsWith('requested');
const isCheck = (e: StoreEvent) => e.type === 'orders.check';

export const eventWay = (tr: Translate, e: StoreEvent): string =>
  tr(
    isCheck(e) || e.byCheck
      ? 'storeEvents.check'
      : e.direction === 'out'
        ? 'storeEvents.sent'
        : 'storeEvents.received',
  );

/** The record in words, and where to open it while it exists (criterion 14). */
export function eventRecord(
  tr: Translate,
  e: StoreEvent,
): { text: string; href: string | null } | null {
  if (e.record) {
    const { kind, id, exists } = e.record;
    const short = { id: id.slice(0, 8) };
    if (kind === 'conversation') {
      return {
        text: tr('storeMessages.conversation', short),
        href: exists ? `/?c=${id}` : null,
      };
    }
    return kind === 'deal'
      ? { text: tr('storeEvents.deal', short), href: exists ? `/sales/${id}` : null }
      : { text: tr('storeEvents.contact', short), href: exists ? `/contacts/${id}` : null };
  }
  return e.number === null
    ? null
    : { text: tr('orders.number', { n: String(e.number) }), href: null };
}

export function eventState(
  tr: Translate,
  e: StoreEvent,
): { text: string; tone: 'good' | 'bad' | 'plain' } {
  const said = (key: MessageKey, tone: 'good' | 'bad' | 'plain') => ({ text: tr(key), tone });
  if (e.result === 'done') return said('storeEvents.done', 'good');
  if (e.result === 'known') return said('storeEvents.known', 'plain');
  if (e.result === 'refused') return said('storeEvents.refused', 'bad');
  if (e.now === 'waiting') return said('storeEvents.waiting', 'bad');
  if (e.now === 'given_up') return said('storeEvents.givenUp', 'bad');
  if (e.now === 'replaced') return said('storeEvents.replaced', 'plain');
  return said('storeEvents.failed', 'bad');
}

const OURS: Record<string, MessageKey> = {
  contacts_busy: 'storeEvents.busyHere',
  not_saved: 'storeEvents.notSaved',
  endless: 'storeEvents.endless',
  no_key: 'storeEvents.noFeedKey',
  bad_key: 'storeEvents.badFeedKey',
  store_changed: 'storeEvents.changedMeanwhile',
};

/** Why a check ended badly, or did not go on. */
export const checkFailureText = (tr: Translate, code: string): string => {
  const ours = Object.hasOwn(OURS, code) ? OURS[code] : undefined;
  return ours ? tr(ours) : storeFailureText(tr, code);
};

function reasonOf(tr: Translate, e: StoreEvent): string {
  const code = e.code ?? '';
  if (isCheck(e)) return checkFailureText(tr, code);
  if (e.direction === 'out') {
    if (e.result === 'failed') return sendFailureText(tr, code);
    if (e.record?.kind === 'contact') return tr('sale.refusedContact');
    if (e.type === 'message.changed') return tr('storeMessages.refusedResult');
    return refusalText(tr, { code, field: e.field, product: null });
  }
  const asked = isAsked(e) ? askedFailureText(tr, code, e.type) : null;
  if (asked) return asked;
  if (code === 'busy') return tr('storeEvents.busyHere');
  if (Object.hasOwn(OURS, code)) return checkFailureText(tr, code);
  return refusedText(tr, code);
}

const foundText = (tr: Translate, n: number) =>
  n === 0
    ? tr('storeEvents.foundNone')
    : n === 1
      ? tr('storeEvents.foundOne')
      : tr('storeEvents.foundMany', { n });

/** What comes next, when something is still to come. */
function nextOf(tr: Translate, e: StoreEvent): string[] {
  if (e.now === 'replaced') {
    return [tr(isCheck(e) ? 'storeEvents.checkReplaced' : 'storeEvents.newerVersion')];
  }
  if (e.now === 'off') return [tr('storeEvents.sendingOff')];
  if (e.nextAt) return [tr('storeEvents.nextAt', { time: dateTimeText(tr, e.nextAt) })];
  if (e.direction === 'out') {
    // nothing here corrects what became of a message
    if (e.type === 'message.changed') return [];
    return e.result === 'refused' ? [tr('storeEvents.correctIt')] : [];
  }
  // its people are read every hour all the same
  if (e.byCheck || e.type === 'team.changed') return [];
  if (isAsked(e)) return [tr('storeMessages.storeSaysWhy')];
  if (e.type === 'changes.refused') return [tr('storeEvents.readerRepeats')];
  // what is wrong in itself has to change in the store first (criterion 15)
  const wrong = e.code === 'too_large' || (e.type === 'order.changed' && e.result === 'refused');
  return [tr(wrong ? 'storeEvents.storeCorrects' : 'storeEvents.storeRepeats')];
}

/** The line under an event: the reason, how many times, and what comes next (criteria 14, 15). */
export function eventDetail(tr: Translate, e: StoreEvent): string {
  const failed = e.result === 'refused' || e.result === 'failed';
  const out: string[] = [];
  if (failed) out.push(reasonOf(tr, e));
  if (failed && e.field) out.push(`${tr('storeEvents.field', { field: e.field })}.`);
  if (isCheck(e)) {
    if (!failed || e.count > 0) out.push(foundText(tr, e.count));
  } else if (e.count > 1) {
    const counted = e.type === 'message.refused' || e.type === 'changes.refused';
    const key = counted
      ? 'storeEvents.hourTimes'
      : e.direction === 'out'
        ? 'storeEvents.triedTimes'
        : 'storeEvents.receivedTimes';
    out.push(tr(key, { n: e.count }));
  }
  if (failed) out.push(...nextOf(tr, e));
  return out.join(' ');
}

// ------------------------------------------------------------------ the check, on the store page

/** `check` of `GET /stores`. */
export interface CheckStatus {
  at: string | null;
  found: number;
  running: boolean;
  code: string | null;
  nextAt: string | null;
}

/** What the card of the orders says of the check (criterion 8). */
export function checkLine(tr: Translate, c: CheckStatus): { text: string; alert: boolean } {
  if (c.running) return { text: tr('storeEvents.checking'), alert: false };
  if (c.code && c.nextAt) {
    const reason = checkFailureText(tr, c.code);
    const time = dateTimeText(tr, c.nextAt);
    return { text: tr('storeEvents.checkFailed', { reason, time }), alert: true };
  }
  if (!c.at) return { text: tr('storeEvents.neverChecked'), alert: false };
  const values = { time: dateTimeText(tr, c.at), found: foundText(tr, c.found) };
  return { text: tr('storeEvents.checkedAt', values), alert: false };
}
