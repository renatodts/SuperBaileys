// Amounts in the platform's currency (96-platform-currency, AD-118): how they show, how a person's text
// is read, and the mask of a field. Every currency here has two decimals.

import { numberText } from './dates';
import type { MessageKey, Translate } from './i18n';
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
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(plainNumber(s, tr.locale) ?? '');
  if (!m) return { ok: false };
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > VALUE_MAX_CENTS) return { ok: false };
  return { ok: true, cents };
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
  const whole = parseMoney(tr, `${p.int || '0'}${p.dec ? decimalMark(tr.locale) + p.dec : ''}`);
  return whole.ok ? moneyInput(tr, whole.cents) : text;
}

const isAmount = (tr: Translate, text: string) => parseMoney(tr, moneyValue(tr, text)).ok;

/**
 * What the field shows after a change (criterion 7), and where the cursor goes. A key that does not fit
 * changes nothing; a paste is read whole, or stays as it is so that saving says it is not valid.
 */
export function typeMoney(
  tr: Translate,
  before: string,
  after: string,
  caret: number,
  /** One character came in, from the keyboard. */
  key = after.length === before.length + 1,
): { text: string; caret: number } {
  const asIs = { text: after, caret };
  if (!isAmount(tr, before)) return asIs;
  if (!key && after.length > before.length) {
    const text = moneyValue(tr, after);
    return text === after ? asIs : { text, caret: text.length };
  }
  const undo = { text: before, caret: Math.max(0, caret - 1) };
  const p = partsOf(tr, after, isPending(tr, after) && (key || isPending(tr, before)));
  if (!p) return key ? undo : asIs;
  const digits = p.int.replace(/\D/g, '');
  const int = digits.replace(/^0+(?=\d)/, '');
  if (int.length > String(VALUE_MAX_CENTS).length - 2) return key ? undo : asIs;
  const text = `${grouped(tr, int)}${p.dec === null ? '' : p.mark + p.dec}`;
  // after the same digit as before, and after the mark when it was
  let left =
    after.slice(0, caret).replace(/\D/g, '').length -
    Math.min(digits.length - int.length, after.slice(0, caret).replace(/\D/g, '').length);
  let to = 0;
  while (left > 0 && to < text.length) if (/\d/.test(text[to++] ?? '')) left--;
  if (p.at >= 0 && caret > p.at) to = Math.max(to, text.lastIndexOf(p.mark) + 1);
  return { text, caret: to };
}
