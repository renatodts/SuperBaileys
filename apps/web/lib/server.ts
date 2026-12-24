import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { type Brand, brandOrDefault, DEFAULT_BRAND } from './brand';
import { translator } from './i18n';
import { CURRENCY_COOKIE, pickCurrency } from './i18n/currency';
import { LOCALE_COOKIE, type Locale, pickLocale } from './i18n/locale';
import { NAMES } from './names';
import { pickTheme, THEME_COOKIE } from './theme';
import type { Me } from './types';
import { UNKNOWN_VERSION, type VersionInfo } from './version';

/** `GET /me` of this request, read once for the page and its language; null when nobody is signed in. */
const fetchMe = cache(async (): Promise<Response | null> => {
  const cookie = (await cookies()).get('sb_session');
  if (!cookie) return null;
  const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
  const h = await headers();
  // the host pins the session to the workspace of that domain (06-white-label criterion 18a)
  const host = hostHeader(h);
  return fetch(`${api}/me`, {
    headers: {
      ...NAMES,
      cookie: `sb_session=${cookie.value}`,
      'x-forwarded-proto': h.get('x-forwarded-proto') ?? 'http',
      ...(host ? { 'x-forwarded-host': host } : {}),
    },
    cache: 'no-store',
  });
});

/**
 * Server-side: the logged-in user, or a redirect to /login (criterion 14). `back` is where signing in
 * returns to; only what `safeNext` accepts works.
 */
export async function requireMe(back?: string): Promise<Me> {
  let res: Response | null;
  try {
    res = await fetchMe();
  } catch {
    throw new Error('api unreachable');
  }
  if (!res || res.status === 401) {
    redirect(back ? `/login?next=${encodeURIComponent(back)}` : '/login');
  }
  if (!res.ok) throw new Error(`api answered ${res.status}`);
  // a copy: the layout reads the same answer for the language
  return (await res.clone().json()) as Me;
}

/**
 * Server-side: what the api knows of the installed version and of newer ones, for the super-admin
 * (107-version-notice). Only the installed version when the api fails or takes more than 5 s.
 */
export async function loadVersion(): Promise<VersionInfo> {
  const unknown = { ...UNKNOWN_VERSION, current: process.env.APP_VERSION || null };
  try {
    const cookie = (await cookies()).get('sb_session');
    const host = hostHeader(await headers());
    const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
    const res = await fetch(`${api}/admin/version`, {
      headers: {
        ...NAMES,
        ...(cookie ? { cookie: `sb_session=${cookie.value}` } : {}),
        ...(host ? { 'x-forwarded-host': host } : {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? ((await res.json()) as VersionInfo) : unknown;
  } catch {
    return unknown;
  }
}

/** How long the language waits for the api before it goes by the browser (criterion 6). */
const LOCALE_TIMEOUT_MS = 2000;

/** What `/me` says of the page's texts; undefined when nobody is signed in, or it is unknown. */
async function savedTexts(): Promise<{ locale: Locale | null; currency: unknown } | undefined> {
  const read = async () => {
    const res = await fetchMe();
    if (!res?.ok) return undefined;
    const me = (await res.clone().json()) as Me;
    return { locale: me.preferences?.locale ?? null, currency: me.currency };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), LOCALE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(), late]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Server-side: the language and the currency of this request (65-i18n-web criteria 1-6, AD-084, AD-121). */
export const loadLocale = cache(async () => {
  const me = await savedTexts();
  const saved = me?.locale;
  const jar = await cookies();
  const locale = pickLocale({
    saved,
    cookie: jar.get(LOCALE_COOKIE)?.value,
    acceptLanguage: (await headers()).get('accept-language'),
  });
  const currency = pickCurrency(me?.currency, jar.get(CURRENCY_COOKIE)?.value);
  return { locale, saved, currency };
});

/** Server-side: the theme chosen on this device (AD-127). */
export const loadTheme = async () => pickTheme((await cookies()).get(THEME_COOKIE)?.value);

/** Server-side `useT()`: the texts of this request's language. */
export const getT = async () => {
  const { locale, currency } = await loadLocale();
  return translator(locale, currency);
};

/** The host the browser used, without port (06-white-label criterion 25). */
export function hostHeader(h: Headers): string | null {
  const host = h.get('host');
  if (!host) return null;
  return host.replace(/:\d+$/, '').toLowerCase() || null;
}

/**
 * Server-side: the brand of this request from `GET /branding` (criteria 1, 2, 17), or the
 * default when the api fails or takes more than 2 s (criterion 21).
 */
export const loadBrand = cache(async (): Promise<Brand> => {
  try {
    const h = await headers();
    const cookie = (await cookies()).get('sb_session');
    const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
    const host = hostHeader(h);
    const res = await fetch(`${api}/branding`, {
      headers: {
        ...NAMES,
        ...(cookie ? { cookie: `sb_session=${cookie.value}` } : {}),
        ...(host ? { 'x-forwarded-host': host } : {}),
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return DEFAULT_BRAND;
    return brandOrDefault(await res.json());
  } catch {
    return DEFAULT_BRAND;
  }
});
