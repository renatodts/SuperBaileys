import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERR_PAGE_BLOCKED,
  ERR_PAGE_TYPE,
  htmlToText,
  normalizeSearxngUrl,
  pageContent,
  pageUrlAllowed,
  readPage,
  searchContent,
  searchWeb,
  type WebOptions,
} from '../src/web.js';

// 18-ai-tools S4: "Ler página" and "Busca na web" against a local server (criteria 26-27, 31, 33).

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;
let server: Server;
let base = '';
const routes = new Map<string, Handler>();
const seen: { url: string; auth?: string; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, body });
      const path = (req.url ?? '').split('?')[0] ?? '';
      const h = routes.get(path);
      if (!h) {
        res.statusCode = 404;
        res.end();
        return;
      }
      h(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

const opts: WebOptions = { privateHosts: ['litellm'], testHosts: ['127.0.0.1'] };
const send =
  (type: string, body: string, status = 200) =>
  (_q: IncomingMessage, r: ServerResponse) => {
    r.statusCode = status;
    r.setHeader('content-type', type);
    r.end(body);
  };

describe('ler_pagina', () => {
  it('reads the title and text without scripts and styles (26)', async () => {
    routes.set(
      '/p',
      send(
        'text/html; charset=utf-8',
        '<html><head><title>Velas &amp; Cia</title><style>b{}</style></head><body><script>alert(1)</script><h1>Velas</h1><p>R$ 34,90&nbsp;cada</p></body></html>',
      ),
    );
    const r = await readPage(`${base}/p`, opts);
    expect(r).toEqual({ ok: true, title: 'Velas & Cia', text: 'Velas\nR$ 34,90 cada' });
    if (r.ok) expect(pageContent(r)).toBe('Título: Velas & Cia\n\nVelas\nR$ 34,90 cada');
  });

  it('gives text and JSON as text, refuses other types (26)', async () => {
    routes.set('/t', send('text/plain', 'olá'));
    routes.set('/j', send('application/json', '{"a":1}'));
    routes.set('/img', send('image/png', 'xx'));
    expect(await readPage(`${base}/t`, opts)).toMatchObject({ ok: true, text: 'olá' });
    expect(await readPage(`${base}/j`, opts)).toMatchObject({ ok: true, text: '{"a":1}' });
    expect(await readPage(`${base}/img`, opts)).toEqual({ ok: false, error: ERR_PAGE_TYPE });
  });

  it('cuts the text at 8,000 characters and reads at most 1 MB (26)', async () => {
    routes.set('/big', send('text/plain', 'a'.repeat(2 * 1024 * 1024)));
    const r = await readPage(`${base}/big`, opts);
    expect(r.ok && r.text.length).toBe(8000);
  });

  it('follows 3 redirects, checking each, and blocks one to the metadata address (27)', async () => {
    const hop = (to: string) => (_q: IncomingMessage, r: ServerResponse) => {
      r.statusCode = 302;
      r.setHeader('location', to);
      r.end();
    };
    routes.set('/r1', hop('/r2'));
    routes.set('/r2', hop('/r3'));
    routes.set('/r3', hop('/t'));
    routes.set('/r4', hop('/r1'));
    routes.set('/meta', hop('http://169.254.169.254/latest/meta-data'));
    expect(await readPage(`${base}/r1`, opts)).toMatchObject({ ok: true, text: 'olá' });
    expect((await readPage(`${base}/r4`, opts)).ok).toBe(false);
    expect(await readPage(`${base}/meta`, opts)).toEqual({ ok: false, error: ERR_PAGE_BLOCKED });
  });

  it('blocks private, listed and odd-port hosts before connecting (27)', async () => {
    const o: WebOptions = { privateHosts: ['litellm'] };
    for (const u of [
      'http://169.254.169.254/',
      'http://litellm:4000/',
      'http://litellm/',
      'https://example.com:8443/',
      'http://localhost/',
      'http://10.0.0.5/',
      'http://[::1]/',
      'ftp://example.com/',
      'http://user:pw@example.com/',
      'http://litellm./',
      'http://[::a00:1]/',
    ]) {
      expect(pageUrlAllowed(new URL(u), o)).toBe(false);
      expect(await readPage(u, o)).toEqual({ ok: false, error: ERR_PAGE_BLOCKED });
    }
    expect(pageUrlAllowed(new URL('http://example.com/a'), o)).toBe(true);
    expect(pageUrlAllowed(new URL('https://example.com:443/a'), o)).toBe(true);
  });

  it('blocks a public name that resolves to a private address (27)', async () => {
    const o: WebOptions = {
      privateHosts: [],
      resolve: ((
        _h: string,
        _o: unknown,
        cb: (e: null, a: { address: string; family: number }[]) => void,
      ) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as never,
    };
    expect(await readPage('http://loja.example/x', o)).toEqual({
      ok: false,
      error: ERR_PAGE_BLOCKED,
    });
  });

  it('htmlToText decodes entities and drops comments', () => {
    expect(htmlToText('<!-- x --><p>a&#39;b &#x41;</p>')).toEqual({ title: '', text: "a'b A" });
  });
});

describe('buscar_na_web', () => {
  it('asks Tavily for 5 basic results with the key in the header only (31)', async () => {
    routes.set(
      '/tavily',
      send(
        'application/json',
        JSON.stringify({
          results: Array.from({ length: 7 }, (_, i) => ({
            title: `T${i}`,
            url: `https://r${i}.example/`,
            content: 'x'.repeat(600),
          })),
        }),
      ),
    );
    seen.length = 0;
    const r = await searchWeb({ provider: 'tavily', key: 'tvly-SECRET1a2b' }, 'velas', {
      ...opts,
      privateHosts: ['127.0.0.1'],
      tavilyUrl: `${base}/tavily`,
    });
    expect(r.ok && r.results.length).toBe(5);
    expect(r.ok && r.results[0]?.snippet.length).toBe(500);
    expect(seen[0]?.auth).toBe('Bearer tvly-SECRET1a2b');
    expect(JSON.parse(seen[0]?.body ?? '{}')).toEqual({
      query: 'velas',
      max_results: 5,
      search_depth: 'basic',
    });
    if (r.ok) {
      const c = searchContent(r.results);
      expect(c).toContain('1. T0\nhttps://r0.example/');
      expect(c).not.toContain('SECRET');
    }
  });

  it('maps provider errors to codes (33)', async () => {
    const o = { ...opts, privateHosts: ['127.0.0.1'], tavilyUrl: `${base}/err` };
    for (const [status, code] of [
      [401, 'search_auth'],
      [429, 'search_limit'],
      [432, 'search_limit'],
      [433, 'search_limit'],
      [500, 'search_unavailable'],
    ] as const) {
      routes.set('/err', send('application/json', '{"detail":"key tvly-SECRET1a2b bad"}', status));
      expect(await searchWeb({ provider: 'tavily', key: 'tvly-SECRET1a2b' }, 'q', o)).toEqual({
        ok: false,
        code,
      });
    }
  });

  it('asks SearXNG for JSON; a 403 means json is off (31, 33)', async () => {
    routes.set('/search', (req, res) => {
      if (!req.url?.includes('format=json')) return send('text/html', '', 403)(req, res);
      send(
        'application/json',
        JSON.stringify({ results: [{ title: 'A', url: 'https://a.example/', content: 'c' }] }),
      )(req, res);
    });
    const o = { ...opts, privateHosts: ['127.0.0.1'] };
    expect(await searchWeb({ provider: 'searxng', url: base }, 'velas aromáticas', o)).toEqual({
      ok: true,
      results: [{ title: 'A', url: 'https://a.example/', snippet: 'c' }],
    });
    expect(seen.at(-1)?.url).toBe('/search?q=velas+arom%C3%A1ticas&format=json');
    routes.set('/search', send('text/html', 'Forbidden', 403));
    expect(await searchWeb({ provider: 'searxng', url: base }, 'q', o)).toEqual({
      ok: false,
      code: 'search_json',
    });
  });

  it('accepts a SearXNG URL over http only for a listed host (42)', () => {
    expect(normalizeSearxngUrl('http://searxng:8080', ['searxng'])).toBe('http://searxng:8080');
    expect(normalizeSearxngUrl('https://busca.example/', [])).toBe('https://busca.example');
    expect(() => normalizeSearxngUrl('http://busca.example', [])).toThrow();
  });
});
