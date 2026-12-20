import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Me } from './types';

/** Server-side: the logged-in user, or a redirect to /login (criterion 14). */
export async function requireMe(): Promise<Me> {
  const cookie = (await cookies()).get('sb_session');
  if (!cookie) redirect('/login');
  const api = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001';
  const proto = (await headers()).get('x-forwarded-proto') ?? 'http';
  let res: Response;
  try {
    res = await fetch(`${api}/me`, {
      headers: { cookie: `sb_session=${cookie.value}`, 'x-forwarded-proto': proto },
      cache: 'no-store',
    });
  } catch {
    throw new Error('api unreachable');
  }
  if (res.status === 401) redirect('/login');
  if (!res.ok) throw new Error(`api answered ${res.status}`);
  return (await res.json()) as Me;
}
