import { describe, expect, it } from 'vitest';
import { forward } from '../lib/proxy';

describe('web -> api proxy (door 5, AD-017)', () => {
  it('forwards method, path, query, body and allowed headers; passes set-cookie back', async () => {
    const box: { seen?: { url: string; init: RequestInit } } = {};
    const fake = (async (url: URL, init: RequestInit) => {
      box.seen = { url: url.toString(), init };
      const h = new Headers({ 'content-type': 'application/json', 'x-internal': 'no' });
      h.append('set-cookie', 'sb_session=abc; Path=/; HttpOnly');
      return new Response('{"ok":true}', { status: 200, headers: h });
    }) as unknown as typeof fetch;
    const req = new Request('http://panel.example/api/conversations/1/take?x=1', {
      method: 'POST',
      headers: {
        cookie: 'sb_session=t',
        'x-sb-csrf': '1',
        'content-type': 'application/json',
        host: 'evil',
        'x-forwarded-for': '1.2.3.4, 5.6.7.8',
        'x-forwarded-proto': 'https',
      },
      body: '{"a":1}',
    });
    const res = await forward(req, ['conversations', '1', 'take'], 'http://api:3001', fake);
    expect(box.seen?.url).toBe('http://api:3001/conversations/1/take?x=1');
    const h = new Headers(box.seen?.init.headers);
    expect([h.get('cookie'), h.get('x-sb-csrf'), h.get('host')]).toEqual([
      'sb_session=t',
      '1',
      null,
    ]);
    expect(h.get('x-forwarded-for')).toBe('1.2.3.4');
    expect(h.get('x-forwarded-proto')).toBe('https');
    expect(res.headers.getSetCookie()).toEqual(['sb_session=abc; Path=/; HttpOnly']);
    expect(res.headers.get('x-internal')).toBeNull();
  });

  it('answers 502 when the api is down and 404 on path tricks', async () => {
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await forward(new Request('http://p/api/me'), ['me'], 'http://api:3001', down);
    expect(res.status).toBe(502);
    expect(
      (await forward(new Request('http://p/api/x'), ['..', 'x'], 'http://api', down)).status,
    ).toBe(404);
  });
});
