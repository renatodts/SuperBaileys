// Amounts and numbers as people type them (65-i18n-web criterion 13): what is only valid in the
// other language is refused, so "1,234" is never saved as 1.234. Portuguese reads what each field
// read before there were two languages.
import type { Locale } from './locale';

const GROUPED = {
  'pt-BR': /^(-?)(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/,
  en: /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/,
} as const;

/** "1.234,56" in Portuguese, "1,234.56" in English, as "1234.56"; null when it is neither. */
export function plainNumber(raw: string, locale: Locale): string | null {
  const m = GROUPED[locale].exec(raw.trim());
  if (!m) return null;
  const [, sign = '', int = '', dec] = m;
  return `${sign}${int.replace(/\D/g, '')}${dec === undefined ? '' : `.${dec}`}`;
}

/** The decimal mark of the language. */
export const decimalMark = (locale: Locale) => (locale === 'en' ? '.' : ',');

/** A stored number as the person types it back: every digit, no grouping. */
export function numberInput(value: number, locale: Locale): string {
  const s = String(value);
  // a number too large or too small to write plainly stays as JavaScript writes it
  return /^-?\d+(\.\d+)?$/.test(s) ? s.replace('.', decimalMark(locale)) : s;
}

/**
 * What a number field sends to the api, which reads "1,5" and "1.5" as the same decimal: English
 * groups leave ("1,234" is 1234), and what English does not write (a decimal comma) is refused.
 */
export function numberToSend(raw: string, locale: Locale): string | null {
  const v = raw.trim();
  if (v === '' || locale === 'pt-BR') return v;
  return plainNumber(v, locale);
}

/** A whole number, with or without thousands marks; `undefined` when it is something else. */
export function wholeNumber(raw: string, locale: Locale): number | undefined {
  const digits = locale === 'en' ? plainNumber(raw, locale) : raw.replace(/\./g, '');
  return digits && /^\d+$/.test(digits) ? Number(digits) : undefined;
}
