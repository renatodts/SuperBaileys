import { afterEach, describe, expect, it, vi } from 'vitest';

// 06-white-label review finding 1: server-rendered pages resolve the session for the browser's
// host, so a session that lost the domain's workspace goes to /login instead of another one.
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'tok' }) }),
  headers: async () => new Headers({ host: 'Painel.Sol.test:3000', 'x-forwarded-proto': 'https' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

afterEach(() => vi.unstubAllGlobals());

describe('requireMe on the domain of a workspace (criterion 18a)', () => {
  it('sends the host to the api and goes to /login when the api answers 401', async () => {
    const seen: Headers[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers));
      return new Response('{"error":"unauthenticated"}', { status: 401 });
    });
    const { requireMe } = await import('../lib/server');
    await expect(requireMe()).rejects.toThrow('redirect /login');
    expect(seen[0]?.get('x-forwarded-host')).toBe('painel.sol.test');
    expect(seen[0]?.get('cookie')).toBe('sb_session=tok');
  });
});
