import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { type Brand, brandOrDefault, DEFAULT_BRAND } from './brand';
import { translator } from './i18n';
import { LOCALE_COOKIE, type Locale, pickLocale } from './i18n/locale';
import type { Me } from './types';

/** `GET /me` of this request, read once for the page and its language; null when nobody is signed in. */
const fetchMe = cache(async (): Promise<Response | null> => {
  const cookie = (await cookies()).get('sb_session');
  if (!cookie) return null;
  const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
  const h = await headers();
  // the host pins the session to the agency of that domain (06-white-label criterion 18a)
  const host = hostHeader(h);
  return fetch(`${api}/me`, {
    headers: {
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

/** How long the language waits for the api before it goes by the browser (criterion 6). */
const LOCALE_TIMEOUT_MS = 2000;

/** The saved language: null when none was picked, undefined when nobody is signed in or unknown. */
async function savedLocale(): Promise<Locale | null | undefined> {
  const read = async () => {
    const res = await fetchMe();
    if (!res?.ok) return undefined;
    const me = (await res.clone().json()) as Me;
    return me.preferences?.locale ?? null;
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

/** Server-side: the language of this request (65-i18n-web criteria 1-6, AD-084). */
export const loadLocale = cache(async () => {
  const saved = await savedLocale();
  const locale = pickLocale({
    saved,
    cookie: (await cookies()).get(LOCALE_COOKIE)?.value,
    acceptLanguage: (await headers()).get('accept-language'),
  });
  return { locale, saved };
});

/** Server-side `useT()`: the texts of this request's language. */
export const getT = async () => translator((await loadLocale()).locale);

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
