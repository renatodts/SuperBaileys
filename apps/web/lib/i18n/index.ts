// The panel's texts in every language it has (65-i18n-web, AD-084). A text is named by its area and
// key ("inbox.send"); the areas are the files in `en/` and `pt/`. Screens get `tr` from `useT()`
// (`app/i18n.tsx`), pages from `getT()` (`lib/server.ts`), and pure functions take it as their
// first parameter.
import { en } from './en';
import type { Locale } from './locale';
import { formatMessage, type Values } from './message';
import { pt } from './pt';

type Catalog = typeof en;
export type MessageKey = {
  [A in keyof Catalog]: `${A & string}.${keyof Catalog[A] & string}`;
}[keyof Catalog];

export interface Translate {
  (key: MessageKey, values?: Values): string;
  locale: Locale;
  /** The tag `Intl` takes for dates and numbers. */
  intl: 'en-US' | 'pt-BR';
}

const CATALOGS: Record<Locale, Record<string, Record<string, string>>> = { en, 'pt-BR': pt };

/** The text as written in the catalog, before its values are filled in. */
export function messageOf(locale: Locale, key: MessageKey): string {
  const dot = key.indexOf('.');
  return CATALOGS[locale][key.slice(0, dot)]?.[key.slice(dot + 1)] ?? key;
}

const make = (locale: Locale): Translate =>
  Object.assign(
    (key: MessageKey, values?: Values) => formatMessage(messageOf(locale, key), values),
    { locale, intl: locale === 'en' ? ('en-US' as const) : locale },
  );

const TRANSLATORS: Record<Locale, Translate> = { en: make('en'), 'pt-BR': make('pt-BR') };

/** The same function for the same language, so it is safe in the dependencies of a hook. */
export const translator = (locale: Locale): Translate => TRANSLATORS[locale];
