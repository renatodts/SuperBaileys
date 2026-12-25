import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getFile, type HttpAuth, type HttpCall, maskSecrets, sendHttp } from '../src/index.js';

// 51-http-integrations: the call of an HTTP step (criteria 12-14): the network guard, no
// redirects, time and size limits, and the credential never coming back in the answer.

let server: Server;
let base = '';
let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void;
const seen: { url: string; method: string; headers: IncomingMessage['headers']; body: string }[] =
  [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  seen.length = 0;
  handler = (_req, res) => res.end('{}');
});

const call = (over: Partial<HttpCall> = {}): HttpCall => ({
  method: 'GET',
  url: `${base}/a`,
  headers: [],
  ...over,
});
const auth: HttpAuth = {
  name: 'authorization',
  value: 'Bearer segredo-123',
  mask: ['segredo-123'],
};
const local = { privateHosts: [], testHosts: ['127.0.0.1'] };

describe('sendHttp', () => {
  it('sends the request with its credential and body', async () => {
    const r = await sendHttp(
      call({ method: 'POST', headers: [{ name: 'X-Loja', value: '7' }], body: '{"a":1}' }),
      auth,
      local,
    );
    expect(r).toMatchObject({ ok: true, status: 200, text: '{}' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: '/a', method: 'POST', body: '{"a":1}' });
    expect(seen[0]?.headers).toMatchObject({
      authorization: 'Bearer segredo-123',
      'content-type': 'application/json',
      'user-agent': 'SuperBaileys',
      'x-loja': '7',
    });
  });

  it('answers any status as it is, and only 2xx is ok', async () => {
    handler = (_req, res) => {
      res.statusCode = 404;
      res.end('{"erro":"nada"}');
    };
    const r = await sendHttp(call(), null, local);
    expect(r).toMatchObject({ ok: false, status: 404, text: '{"erro":"nada"}' });
    expect(r.code).toBeUndefined();
  });

  it('never follows a redirect', async () => {
    handler = (req, res) => {
      if (req.url === '/a') {
        res.statusCode = 302;
        res.setHeader('location', '/b');
      }
      res.end();
    };
    const r = await sendHttp(call(), auth, local);
    expect(r).toMatchObject({ ok: false, code: 'http_redirect', status: 302 });
    expect(seen).toHaveLength(1);
  });

  it.each([
    'https://127.0.0.1/',
    'https://10.0.0.5/',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/',
    'https://litellm/',
    'https://litellm:4000/',
    'https://user:pw@example.com/',
  ])('refuses %s without a request', async (url) => {
    const r = await sendHttp(call({ url }), auth, { privateHosts: ['litellm'] });
    expect(r).toMatchObject({ ok: false, code: 'blocked_url' });
  });

  it('refuses a public name that resolves to a private address', async () => {
    const resolve = ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as never;
    const r = await sendHttp(call({ url: 'https://api.loja.example/' }), auth, {
      privateHosts: [],
      resolve,
    });
    expect(r).toMatchObject({ ok: false, code: 'blocked_url' });
    expect(seen).toHaveLength(0);
  });

  it('stops at the time limit, before and during the answer', async () => {
    handler = () => undefined;
    const quick = { ...local, timeoutMs: 200 };
    expect((await sendHttp(call(), null, quick)).code).toBe('http_timeout');
    handler = (_req, res) => {
      res.write('{');
    };
    expect((await sendHttp(call(), null, quick)).code).toBe('http_timeout');
  });

  it('stops reading an answer over 256 KB', async () => {
    handler = (_req, res) => res.end('x'.repeat(256 * 1024 + 1));
    const r = await sendHttp(call(), null, local);
    expect(r).toMatchObject({ ok: false, code: 'http_too_large', text: '' });
  });

  it('says it could not connect', async () => {
    const r = await sendHttp(call({ url: 'http://127.0.0.1:1/' }), null, local);
    expect(r).toMatchObject({ ok: false, code: 'http_unreachable' });
  });

  it('masks every form of the credential in the answer (criterion 14)', async () => {
    handler = (req, res) =>
      res.end(
        JSON.stringify({
          h: req.headers.authorization,
          so: 'segredo-123',
          url: encodeURIComponent('Bearer segredo-123'),
        }),
      );
    const r = await sendHttp(call(), auth, local);
    expect(r.text).not.toContain('segredo');
    expect(JSON.parse(r.text)).toEqual({ h: '•••', so: '•••', url: '•••' });
    expect(maskSecrets('{"a":"x\\"yz1"}', ['x"yz1'])).toBe('{"a":"•••"}');
  });

  it('no escape carries the credential through, in values, keys or plain text', () => {
    const mask = (s: string, m: string) => maskSecrets(s, [m]);
    expect(mask('{"a":"ab\\/cd","ab\\/cd":1}', 'ab/cd')).toBe('{"a":"•••","•••":1}');
    expect(mask('{"a":"\\u0073enh\\u00e3"}', 'senhã')).toBe('{"a":"•••"}');
    // a repeated key hides the first value from the parsed answer
    expect(mask('{"a":"\\u0073enha1","a":"x"}', 'senha1')).toBe('{"a":"x"}');
    // JSON inside a JSON text, and a key made of digits
    expect(mask(JSON.stringify({ a: '{"b":"ab\\/cd"}' }), 'ab/cd')).toBe(
      '{"a":"{\\"b\\":\\"•••\\"}"}',
    );
    expect(mask('{"a":123456,"b":12}', '123456')).toBe('{"a":"•••","b":12}');
    expect(mask('x ab\\/cd ab%2fcd ab%2Fcd ab&#x2F;cd ab\\u002Fcd', 'ab/cd')).toBe(
      'x ••• ••• ••• ••• •••',
    );
    expect(mask('a+b.c a b.c aXb.c', 'a b.c')).toBe('••• ••• aXb.c');
  });
});

describe('getFile (130-send-product-photo criterion 3)', () => {
  it('reads the bytes as they are, with no redirect, no error page and no file over the limit', async () => {
    const file = Buffer.from([0xff, 0xd8, 0x00, 0x80]);
    const get = (maxBytes = 100) =>
      getFile(`${base}/a.jpg`, { ...local, accept: 'image/jpeg', maxBytes });
    handler = (_req, res) => res.end(file);
    expect(await get()).toMatchObject({ ok: true, body: file });
    expect(await get(3)).toMatchObject({ ok: false });
    for (const status of [302, 404]) {
      handler = (_req, res) => {
        res.writeHead(status, { location: `${base}/b.jpg` });
        res.end(file);
      };
      expect(await get()).toMatchObject({ ok: false });
    }
    expect(seen.every((r) => r.url === '/a.jpg')).toBe(true);
    expect(
      await getFile(`${base}/a.jpg`, { accept: '*/*', maxBytes: 9, privateHosts: [] }),
    ).toMatchObject({
      ok: false,
      code: 'blocked_url',
    });
  });
});
