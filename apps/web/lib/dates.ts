// Dates, times and numbers in the panel's language (65-i18n-web criterion 11, AD-084): "Feb 28,
// 2027" and "2:30 PM" in English, "28/02/2027" and "14:30" in Portuguese.
import type { Translate } from './i18n';
import type { Locale } from './i18n/locale';

type When = Date | string | number;
type Options = Intl.DateTimeFormatOptions;

const TIME: Record<Locale, Options> = {
  en: { hour: 'numeric', minute: '2-digit' },
  'pt-BR': { hour: '2-digit', minute: '2-digit' },
};
const DAY: Record<Locale, Options> = {
  en: { month: 'short', day: 'numeric' },
  'pt-BR': { day: '2-digit', month: '2-digit' },
};

/** `Intl` puts narrow spaces in some languages ("2:30 PM"): a plain one reads and searches better. */
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');

export const numberText = (tr: Translate, n: number, options?: Intl.NumberFormatOptions) =>
  plain(n.toLocaleString(tr.intl, options));

/** "14:30" */
export const timeText = (tr: Translate, at: When) =>
  plain(new Date(at).toLocaleTimeString(tr.intl, optionsOf(TIME, tr.locale)));

/** "28/02" */
export const dayMonthText = (tr: Translate, at: When) =>
  new Date(at).toLocaleDateString(tr.intl, optionsOf(DAY, tr.locale));

/** "28/02/2027" */
export const dateText = (tr: Translate, at: When, options?: Options) =>
  new Date(at).toLocaleDateString(tr.intl, {
    ...optionsOf(DAY, tr.locale),
    year: 'numeric',
    ...options,
  });

/** "28/02, 14:30" */
export const dayTimeText = (tr: Translate, at: When) =>
  plain(
    new Date(at).toLocaleString(tr.intl, {
      ...optionsOf(DAY, tr.locale),
      ...optionsOf(TIME, tr.locale),
    }),
  );

/** "28/02/2027, 14:30" */
export const dateTimeText = (tr: Translate, at: When, options?: Options) =>
  plain(
    new Date(at).toLocaleString(tr.intl, {
      ...optionsOf(DAY, tr.locale),
      year: 'numeric',
      ...optionsOf(TIME, tr.locale),
      ...options,
    }),
  );

/** A stored day ("2027-02-28"), the same in every time zone; anything else as it came. */
export function storedDayText(tr: Translate, day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return dateText(tr, `${day}T00:00:00Z`, { timeZone: 'UTC' });
}

/** "2027-02" in words. */
export function monthLabel(tr: Translate, month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, 1));
  return d.toLocaleDateString(tr.intl, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function optionsOf(all: Record<Locale, Options>, locale: Locale): Options {
  return all[locale];
}
