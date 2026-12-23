// Amounts in the platform's currency (103-platform-currency, AD-121): how they show, how a person's text
// is read, and the mask of a field. Every currency here has two decimals.

import { numberText } from './dates';
import { type MessageKey, type Translate, translator } from './i18n';
import { CURRENCIES, type Currency } from './i18n/currency';
import { decimalMark, plainNumber } from './i18n/numbers';

export const VALUE_MAX_CENTS = 99_999_999_999;

/** What the stores' contract speaks: their orders stay in it whatever the platform uses (criterion 12). */
const STORE_CURRENCY: Currency = 'BRL';

/** 1234.5 as "R$ 1.234,50"; some currencies would hide the cents by default. */
export const amountText = (tr: Translate, amount: number, currency: Currency = tr.currency) =>
  numberText(tr, amount, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** "R$ 1.234,56" (09-sales criterion 3); no value shows a dash. */
export const moneyLabel = (tr: Translate, cents: number | null): string =>
  cents === null ? '—' : amountText(tr, cents / 100);

/** An amount the store told of an order or a refund. */
export const storeMoneyLabel = (tr: Translate, cents: number | null): string =>
  cents === null ? '—' : amountText(tr, cents / 100, STORE_CURRENCY);

/** "R$", "US$": the mark of the currency in the panel's language. */
export const currencySymbol = (tr: Translate, currency: Currency = tr.currency): string =>
  amountText(tr, 0, currency).replace(/[\d.,\s]/g, '');

const NAMES: Record<Currency, MessageKey> = {
  BRL: 'currency.BRL',
  USD: 'currency.USD',
  EUR: 'currency.EUR',
  GBP: 'currency.GBP',
  CAD: 'currency.CAD',
  AUD: 'currency.AUD',
  CHF: 'currency.CHF',
  MXN: 'currency.MXN',
  ARS: 'currency.ARS',
  COP: 'currency.COP',
  PEN: 'currency.PEN',
  UYU: 'currency.UYU',
};

export const currencyText = (tr: Translate, currency: Currency) => tr(NAMES[currency]);

/** "Real (R$)", for the lists where it is picked. */
export const currencyOptions = (tr: Translate): { value: Currency; label: string }[] =>
  CURRENCIES.map((value) => {
    const symbol = currencySymbol(tr, value);
    return { value, label: `${currencyText(tr, value)} (${symbol})` };
  });

/** The text without the platform's own mark; the one of another currency stays, and is refused. */
function withoutMark(tr: Translate, raw: string): string {
  const s = raw.trim();
  const marks = (['pt-BR', 'en-US'] as const).flatMap((intl) =>
    (['symbol', 'narrowSymbol', 'code'] as const).map((currencyDisplay) =>
      (0)
        .toLocaleString(intl, { style: 'currency', currency: tr.currency, currencyDisplay })
        .replace(/[\d.,\s]/g, ''),
    ),
  );
  const mark = marks
    .sort((a, b) => b.length - a.length)
    .find((m) => s.toUpperCase().startsWith(m.toUpperCase()));
  return mark ? s.slice(mark.length).trim() : s;
}

const AMOUNT = /^(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parses an amount typed by a person into cents (09-sales criterion 8): "1.234,56", "1234,56", "1234"
 * and "R$ 1.234,56" are 123456; '' is null (no value); anything else (three decimals, a negative,
 * letters, another currency, over 999.999.999,99) is an error.
 */
export function parseMoney(
  tr: Translate,
  raw: string,
): { ok: true; cents: number | null } | { ok: false } {
  const s = withoutMark(tr, raw);
  if (s === '') return { ok: true, cents: null };
  const m = AMOUNT.exec(plainNumber(s, tr.locale) ?? '');
  if (!m) return { ok: false };
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > VALUE_MAX_CENTS) return { ok: false };
  return { ok: true, cents };
}

/** A well written amount that is over the limit: the numbers are wrong, not the way of writing. */
export const isTooHigh = (tr: Translate, raw: string): boolean =>
  !parseMoney(tr, raw).ok && AMOUNT.test(plainNumber(withoutMark(tr, raw), tr.locale) ?? '');

/** What to tell about an amount that `parseMoney` refuses. */
export const amountMistake = (tr: Translate, raw: string): string =>
  tr(isTooHigh(tr, raw) ? 'currency.tooHigh' : 'sales.invalidValueUseForExample1');

/** An amount as the model wrote it, the Portuguese way first; as it is when it cannot be read. */
export function toldAmount(tr: Translate, raw: string): string {
  for (const locale of ['pt-BR', 'en'] as const) {
    const reader = translator(locale, tr.currency);
    const told = parseMoney(reader, moneyValue(reader, raw));
    if (told.ok && told.cents !== null) return moneyLabel(tr, told.cents);
  }
  return raw;
}

// ------------------------------------------------------------------ the mask of a field

const groupMark = (tr: Translate) => (decimalMark(tr.locale) === ',' ? '.' : ',');
const grouped = (tr: Translate, digits: string) =>
  digits.replace(/\B(?=(\d{3})+$)/g, groupMark(tr));

/** The complete text of an amount, the only one a form holds: "1.234,50", or '' for none. */
export function moneyInput(tr: Translate, cents: number | null): string {
  if (cents === null) return '';
  const rest = String(cents % 100).padStart(2, '0');
  return `${grouped(tr, String(Math.floor(cents / 100)))}${decimalMark(tr.locale)}${rest}`;
}

/** The other language's mark with nothing, one or two digits after it: it may still become decimals. */
const isPending = (tr: Translate, text: string) =>
  !text.includes(decimalMark(tr.locale)) &&
  (tr.locale === 'en' ? /,\d{0,2}$/ : /\.\d{0,2}$/).test(text);

/** Whole part and decimals of a text with digits and marks alone; null when it is something else. */
function partsOf(tr: Translate, text: string, pending: boolean) {
  if (!/^[\d.,]*$/.test(text)) return null;
  const mark = pending ? groupMark(tr) : decimalMark(tr.locale);
  const at = pending ? text.lastIndexOf(mark) : text.indexOf(mark);
  const int = at < 0 ? text : text.slice(0, at);
  const dec = at < 0 ? null : text.slice(at + 1);
  return dec === null || /^\d{0,2}$/.test(dec) ? { int, dec, mark, at } : null;
}

/** What the form holds for a text of the field: the complete amount, or the text when it is not one. */
export function moneyValue(tr: Translate, text: string): string {
  const s = withoutMark(tr, text);
  const p = partsOf(tr, s, isPending(tr, s));
  if (!p) return text.trim() === '' ? '' : text;
  if (!p.int && !p.dec) return '';
  const dec = p.dec ? decimalMark(tr.locale) + p.dec : '';
  const whole = parseMoney(tr, `${p.int || '0'}${dec}`);
  if (whole.ok) return moneyInput(tr, whole.cents);
  // too high still shows its thousands, so the person sees how large it is
  return isTooHigh(tr, `${p.int}${dec}`) ? `${grouped(tr, p.int.replace(/\D/g, ''))}${dec}` : text;
}

/** A text the mask can go on from: an amount, or one that is only too high. */
const isAmount = (tr: Translate, text: string) => {
  const value = moneyValue(tr, text);
  return parseMoney(tr, value).ok || isTooHigh(tr, value);
};

/** How the text of the field changed: a key, a deletion, or a text put in whole (paste, drop, autofill). */
export type Change = 'key' | 'delete' | 'whole';

/** The kind of a browser's input event; an old browser says none, and then the length tells. */
export function changeOf(
  e: { inputType?: string; data?: string | null },
  before: string,
  after: string,
): Change {
  if (e.inputType?.startsWith('delete')) return 'delete';
  // a composition brings all of its text again with each key
  if (e.inputType === 'insertCompositionText') return 'key';
  if (e.inputType) return e.inputType === 'insertText' && e.data?.length === 1 ? 'key' : 'whole';
  if (after.length < before.length) return 'delete';
  return after.length === before.length + 1 ? 'key' : 'whole';
}

/**
 * What the field shows after a change (criterion 7), and where the cursor goes. A key that does not fit
 * changes nothing; a paste is read whole, or stays as it is so that saving says it is not valid.
 */
export function typeMoney(
  tr: Translate,
  before: string,
  after: string,
  caret: number,
  change: Change,
): { text: string; caret: number } {
  const asIs = { text: after, caret };
  if (!isAmount(tr, before)) return asIs;
  if (change === 'whole') {
    const text = moneyValue(tr, after);
    return text === after ? asIs : { text, caret: text.length };
  }
  const key = change === 'key';
  const undo = { text: before, caret: Math.max(0, caret - 1) };
  // only the mark just typed, or one still waiting, may become decimals: never one that groups
  const waits = isPending(tr, before) || (key && after[caret - 1] === groupMark(tr));
  const p = partsOf(tr, after, isPending(tr, after) && waits);
  if (!p) return key ? undo : asIs;
  const digits = p.int.replace(/\D/g, '');
  const int = digits.replace(/^0+(?=\d)/, '');
  if (key && int.length > String(VALUE_MAX_CENTS).length - 2) return undo;
  const text = `${grouped(tr, int)}${p.dec === null ? '' : p.mark + p.dec}`;
  // after the same digit as before, and after the mark when it was
  const passed = after.slice(0, caret).replace(/\D/g, '').length;
  let left = Math.max(0, passed - (digits.length - int.length));
  let to = 0;
  while (left > 0 && to < text.length) if (/\d/.test(text[to++] ?? '')) left--;
  if (p.at >= 0 && caret > p.at) to = Math.max(to, text.lastIndexOf(p.mark) + 1);
  return { text, caret: to };
}
