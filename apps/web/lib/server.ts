import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { type Brand, brandOrDefault, DEFAULT_BRAND } from './brand';
import type { Me } from './types';

/** Server-side: the logged-in user, or a redirect to /login (criterion 14). */
export async function requireMe(): Promise<Me> {
  const cookie = (await cookies()).get('sb_session');
  if (!cookie) redirect('/login');
  const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
  const h = await headers();
  const proto = h.get('x-forwarded-proto') ?? 'http';
  let res: Response;
  try {
    // the host pins the session to the agency of that domain (06-white-label criterion 18a)
    const host = hostHeader(h);
    res = await fetch(`${api}/me`, {
      headers: {
        cookie: `sb_session=${cookie.value}`,
        'x-forwarded-proto': proto,
        ...(host ? { 'x-forwarded-host': host } : {}),
      },
      cache: 'no-store',
    });
  } catch {
    throw new Error('api unreachable');
  }
  if (res.status === 401) redirect('/login');
  if (!res.ok) throw new Error(`api answered ${res.status}`);
  return (await res.json()) as Me;
}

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
