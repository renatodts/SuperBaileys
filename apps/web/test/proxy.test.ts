import { describe, expect, it } from 'vitest';
import { forward } from '../lib/proxy';

describe('web -> api proxy (door 5, AD-017)', () => {
  it('never reaches the routes for services beside the api (52-agency-domains criterion 12)', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response('');
    }) as unknown as typeof fetch;
    const req = new Request('http://panel.example/api/internal/tls-allowed?domain=a.com');
    for (const path of [
      ['internal', 'tls-allowed'],
      ['.', 'internal', 'tls-allowed'],
    ]) {
      expect((await forward(req, path, 'http://api:3001', fake)).status).toBe(404);
    }
    expect(calls).toBe(0);
  });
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

  it("passes a store's signature on its own address only (71-store-orders)", async () => {
    const seen: { headers: Headers; body: string }[] = [];
    const fake = (async (_url: URL, init: RequestInit) => {
      const body = Buffer.from(init.body as ArrayBuffer).toString();
      seen.push({ headers: new Headers(init.headers), body });
      return new Response('{}');
    }) as unknown as typeof fetch;
    const body = '{ "a": "é" }';
    for (const path of [
      ['stores', 's1', 'events'],
      ['stores', 's1', 'test'],
    ]) {
      const headers = {
        'webhook-id': 'evt',
        'webhook-timestamp': '1',
        'webhook-signature': 'v1,x v1,y',
        cookie: 'sb_session=t',
      };
      const req = new Request('http://panel.example/api/x', { method: 'POST', headers, body });
      await forward(req, path, 'http://api:3001', fake);
    }
    expect(seen.map((s) => s.headers.get('webhook-signature'))).toEqual(['v1,x v1,y', null]);
    expect(seen.map((s) => s.headers.get('cookie'))).toEqual([null, 'sb_session=t']);
    expect(seen[0]?.body).toBe(body);
  });

  it("passes the store's key on the reading of changes only (72-store-contacts door 3)", async () => {
    const seen: Headers[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      expect(url.search).toBe('?after=7');
      seen.push(new Headers(init.headers));
      return new Response('{}', { headers: { 'cache-control': 'no-store' } });
    }) as unknown as typeof fetch;
    const headers = { authorization: 'Bearer k', cookie: 'sb_session=t' };
    const ask = (path: string[], method = 'GET') =>
      forward(
        new Request('http://p/api/x?after=7', { method, headers }),
        path,
        'http://api:3001',
        fake,
      );
    const res = await ask(['stores', 's1', 'changes']);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await ask(['stores', 's1', 'changes'], 'POST');
    await ask(['stores', 's1', 'other']);
    await ask(['stores']);
    expect(seen.map((h) => h.get('authorization'))).toEqual(['Bearer k', null, null, null]);
    expect(seen.map((h) => h.get('cookie'))).toEqual([null, ...Array(3).fill('sb_session=t')]);
  });

  it('sends the browser host without port as x-forwarded-host (06-white-label criterion 25)', async () => {
    const seen: Headers[] = [];
    const fake = (async (_url: URL, init: RequestInit) => {
      seen.push(new Headers(init.headers));
      return new Response('{}');
    }) as unknown as typeof fetch;
    await forward(
      new Request('http://p/api/me', { headers: { host: 'Painel.Sol.com.br:443' } }),
      ['me'],
      'http://api',
      fake,
    );
    expect(seen[0]?.get('x-forwarded-host')).toBe('painel.sol.com.br');
    expect(seen[0]?.get('host')).toBeNull();
  });

  it("passes a webhook sender's own headers, never a session or a proxy's (51 criterion 23)", async () => {
    const got: { headers?: Headers; body?: unknown } = {};
    const fake = (async (_url: URL, init: RequestInit) => {
      got.headers = new Headers(init.headers);
      got.body = init.body;
      return new Response('{"ok":true}', { status: 202 });
    }) as unknown as typeof fetch;
    const send = (path: string[]) =>
      forward(
        new Request(`http://p/api/${path.join('/')}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': 'sha256=abc',
            'idempotency-key': 'evt_1',
            cookie: 'sb_session=1',
            'x-sb-csrf': '1',
            'x-real-ip': '1.2.3.4',
          },
          body: '{"a": 1}',
        }),
        path,
        'http://api',
        fake,
      );
    expect((await send(['hooks', 'w1', 's3'])).status).toBe(202);
    expect(got.headers?.get('x-hub-signature-256')).toBe('sha256=abc');
    expect(got.headers?.get('idempotency-key')).toBe('evt_1');
    for (const h of ['cookie', 'x-sb-csrf', 'x-real-ip']) expect(got.headers?.get(h)).toBeNull();
    expect(new TextDecoder().decode(got.body as ArrayBuffer)).toBe('{"a": 1}');
    await send(['bot-agents']);
    expect(got.headers?.get('x-hub-signature-256')).toBeNull();
    expect(got.headers?.get('cookie')).toBe('sb_session=1');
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

  it('passes a range and a binary body through, and media headers back (04-inbox-media criterion 13)', async () => {
    const box: { init?: RequestInit } = {};
    const bytes = new Uint8Array([0, 1, 2, 255]);
    const fake = (async (_url: URL, init: RequestInit) => {
      box.init = init;
      return new Response(new Uint8Array([2, 3]), {
        status: 206,
        headers: {
          'content-type': 'audio/ogg',
          'content-length': '2',
          'content-range': 'bytes 2-3/10',
          'accept-ranges': 'bytes',
          'content-disposition': 'inline',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "sandbox; default-src 'none'",
          'cache-control': 'no-store',
        },
      });
    }) as unknown as typeof fetch;
    const res = await forward(
      new Request('http://p/api/messages/1/media', { headers: { range: 'bytes=2-3' } }),
      ['messages', '1', 'media'],
      'http://api',
      fake,
    );
    expect(new Headers(box.init?.headers).get('range')).toBe('bytes=2-3');
    expect(res.status).toBe(206);
    for (const h of [
      'content-length',
      'content-range',
      'accept-ranges',
      'content-disposition',
      'x-content-type-options',
      'content-security-policy',
      'cache-control',
    ]) {
      expect(res.headers.get(h)).not.toBeNull();
    }
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([2, 3]));
    const up = await forward(
      new Request('http://p/api/conversations/1/media?kind=image', {
        method: 'POST',
        headers: { 'content-type': 'image/png', 'x-sb-csrf': '1' },
        body: bytes,
      }),
      ['conversations', '1', 'media'],
      'http://api',
      fake,
    );
    expect(up.status).toBe(206);
    expect(new Uint8Array(box.init?.body as ArrayBuffer)).toEqual(bytes);
  });

  describe('retries while the api is being replaced (AD-030)', () => {
    const refused = () =>
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const reset = () =>
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    const flaky = (errors: Array<() => Error>) => {
      let calls = 0;
      const impl = (async () => {
        const next = errors[calls++];
        if (next) throw next();
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch;
      return { impl, calls: () => calls };
    };

    it('retries a read until the new api answers', async () => {
      const f = flaky([reset, refused]);
      const res = await forward(new Request('http://p/api/me'), ['me'], 'http://api:3001', f.impl);
      expect(res.status).toBe(200);
      expect(f.calls()).toBe(3);
    });

    it('retries a write only when the connection was refused', async () => {
      const post = () => new Request('http://p/api/x', { method: 'POST', body: '{}' });
      const ok = flaky([refused]);
      expect((await forward(post(), ['x'], 'http://api:3001', ok.impl)).status).toBe(200);
      expect(ok.calls()).toBe(2);
      const once = flaky([reset]);
      expect((await forward(post(), ['x'], 'http://api:3001', once.impl)).status).toBe(502);
      expect(once.calls()).toBe(1);
    });

    it('gives up with 502 after the last retry', async () => {
      const f = flaky([refused, refused, refused, refused]);
      const res = await forward(new Request('http://p/api/me'), ['me'], 'http://api:3001', f.impl);
      expect(res.status).toBe(502);
      expect(f.calls()).toBe(4);
    });
  });
});
