// Which language the panel shows (65-i18n-web criteria 1-6, AD-084). Pure, so the tests reach it.

export const LOCALES = ['en', 'pt-BR'] as const;
export type Locale = (typeof LOCALES)[number];

/** The language a person picked in this browser, for the pages shown before signing in. */
export const LOCALE_COOKIE = 'sb_lang';

export const isLocale = (v: unknown): v is Locale => LOCALES.includes(v as Locale);

/**
 * The panel's language a browser prefers (criterion 2): the listed language with the highest
 * quality that the panel has, the first one on a tie; English when there is none.
 */
export function fromAcceptLanguage(header: string | null | undefined): Locale {
  let best: { locale: Locale; q: number } | null = null;
  for (const part of (header ?? '').split(',').slice(0, 50)) {
    const [tag = '', ...params] = part
      .trim()
      .toLowerCase()
      .split(/\s*;\s*/);
    const primary = tag.split('-')[0];
    const locale = primary === 'pt' ? 'pt-BR' : primary === 'en' ? 'en' : null;
    if (!locale) continue;
    const raw = params.find((p) => p.startsWith('q='))?.slice(2);
    const q = raw === undefined ? 1 : /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(raw) ? Number(raw) : 0;
    if (q > 0 && (!best || q > best.q)) best = { locale, q };
  }
  return best?.locale ?? 'en';
}

/**
 * The language of a page: a signed-in person's saved choice, or the browser's language when they
 * saved none; signed out (or when the api did not answer), the browser's remembered choice first.
 */
export function pickLocale(s: {
  /** `undefined`: nobody signed in, or unknown. */
  saved: Locale | null | undefined;
  cookie: string | undefined;
  acceptLanguage: string | null;
}): Locale {
  if (s.saved) return s.saved;
  if (s.saved === undefined && isLocale(s.cookie)) return s.cookie;
  return fromAcceptLanguage(s.acceptLanguage);
}

/** `document.cookie` text that remembers the saved choice in this browser, or forgets it (criterion 4). */
export const localeCookie = (saved: Locale | null) =>
  saved
    ? `${LOCALE_COOKIE}=${saved}; Path=/; Max-Age=31536000; SameSite=Lax`
    : `${LOCALE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
