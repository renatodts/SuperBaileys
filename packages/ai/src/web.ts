import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { Agent, fetch } from 'undici';
import { guardedLookup, isBlockedAddress, normalizeBaseUrl } from './guard.js';
import { clip } from './text.js';

// "Ler página" and "Busca na web" (18-ai-tools S4, criteria 26-27, 31, 33): the only tools that
// reach the internet. Pages go through a guard with an EMPTY private list, so no internal host is
// ever readable, AI_PRIVATE_HOSTS included; the search provider's key never leaves this module.

export const PAGE_TIMEOUT_MS = 10_000;
export const PAGE_BYTES_MAX = 1024 * 1024;
export const PAGE_REDIRECTS_MAX = 3;
export const PAGE_TEXT_MAX = 8000;
export const SEARCH_TIMEOUT_MS = 10_000;
export const SEARCH_RESULTS = 5;
export const SNIPPET_MAX = 500;
export const QUERY_MAX = 300;
export const TAVILY_URL = 'https://api.tavily.com/search';

export const ERR_PAGE_BLOCKED = 'erro: endereço bloqueado';
export const ERR_PAGE_TYPE = 'erro: conteúdo não é uma página';
export const ERR_PAGE_FAILED = 'erro: não consegui ler a página';

export interface WebOptions {
  /** Names of AI_PRIVATE_HOSTS: blocked for pages, allowed for a SearXNG URL. */
  privateHosts: readonly string[];
  resolve?: typeof dnsLookup;
  /** Tests only: hosts whose address and port are not checked (a local fake server). */
  testHosts?: readonly string[];
  /** Tests only: another Tavily endpoint. */
  tavilyUrl?: string;
}

export type PageResult = { ok: true; title: string; text: string } | { ok: false; error: string };

const bare = (h: string) =>
  h
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();

/** Whether a page URL may be fetched (criterion 27): http(s) on 80/443, a public host. */
export function pageUrlAllowed(url: URL, o: WebOptions): boolean {
  const host = bare(url.hostname);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password || !host) return false;
  if (o.testHosts?.includes(host)) return true;
  if (url.port && url.port !== '80' && url.port !== '443') return false;
  if (o.privateHosts.includes(host)) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.')) return false;
  if (isIP(host) && isBlockedAddress(host)) return false;
  return true;
}

const agents = new Map<string, Agent>();
function pageAgent(o: WebOptions): Agent {
  const key = (o.testHosts ?? []).join(',');
  let a = agents.get(key);
  if (!a) {
    // an empty private list: every private address is refused at connect time
    const guarded = guardedLookup([], o.resolve ?? dnsLookup);
    const test = new Set(o.testHosts ?? []);
    a = new Agent({
      connect: {
        lookup: (hostname, options, cb) =>
          test.has(bare(hostname))
            ? (o.resolve ?? dnsLookup)(hostname, options, cb)
            : guarded(hostname, options, cb),
      },
    });
    agents.set(key, a);
  }
  return a;
}

async function readCapped(res: Awaited<ReturnType<typeof fetch>>, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.byteLength, max - size);
    chunks.push(value.subarray(0, take));
    size += take;
    if (size >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** An HTML page as its title and text: no scripts, styles or tags (criterion 26). */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decode(body)
    .split('\n')
    .map((l) => l.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return { title, text };
}

const cut = clip;

/** `ler_pagina` (criteria 26, 27): GET, 3 redirects each checked again, 10 s, 1 MB. */
export async function readPage(
  raw: string,
  o: WebOptions,
  /** The knowledge base keeps more text than a tool result (36-knowledge-base criterion 19). */
  textMax: number = PAGE_TEXT_MAX,
): Promise<PageResult> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'erro: endereço inválido' };
  }
  const deadline = AbortSignal.timeout(PAGE_TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    if (!pageUrlAllowed(url, o)) return { ok: false, error: ERR_PAGE_BLOCKED };
    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        dispatcher: pageAgent(o),
        signal: deadline,
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8',
          'user-agent': 'Mozilla/5.0 (compatible; SuperBaileysBot/1.0)',
        },
      });
    } catch (err) {
      const blocked = (err as { cause?: { code?: string } })?.cause?.code === 'blocked_url';
      return { ok: false, error: blocked ? ERR_PAGE_BLOCKED : ERR_PAGE_FAILED };
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const loc = res.headers.get('location');
      if (!loc || hop >= PAGE_REDIRECTS_MAX) return { ok: false, error: ERR_PAGE_FAILED };
      try {
        url = new URL(loc, url);
      } catch {
        return { ok: false, error: ERR_PAGE_FAILED };
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: `erro: a página respondeu ${res.status}` };
    }
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    const html = type.includes('text/html') || type.includes('application/xhtml');
    const plain = type.startsWith('text/plain') || type.includes('json');
    if (!html && !plain) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: ERR_PAGE_TYPE };
    }
    let body: string;
    try {
      body = await readCapped(res, PAGE_BYTES_MAX);
    } catch {
      return { ok: false, error: ERR_PAGE_FAILED };
    }
    if (plain) return { ok: true, title: '', text: cut(body.trim(), textMax) };
    const t = htmlToText(body);
    return { ok: true, title: t.title, text: cut(t.text, textMax) };
  }
}

/** The tool result of a page (criterion 26). */
export const pageContent = (p: Extract<PageResult, { ok: true }>) =>
  p.title ? `Título: ${p.title}\n\n${p.text}` : p.text;

// ------------------------------------------------------------------ search (criteria 31, 33)

export type SearchProvider =
  { provider: 'tavily'; key: string } | { provider: 'searxng'; url: string };

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export type SearchCode =
  'search_auth' | 'search_limit' | 'search_json' | 'search_timeout' | 'search_unavailable';

export type SearchResult = { ok: true; results: SearchHit[] } | { ok: false; code: SearchCode };

/** "Testar busca" texts (criterion 33). */
export const SEARCH_CODE_TEXT: Record<SearchCode, string> = {
  search_auth: 'A chave foi recusada pelo provedor.',
  search_limit: 'O provedor recusou por limite de uso.',
  search_json: 'O SearXNG não aceita respostas em JSON: ative `json` em `search.formats`.',
  search_timeout: 'O provedor não respondeu a tempo.',
  search_unavailable: 'O provedor de busca não respondeu como esperado.',
};

const searchAgents = new Map<string, Agent>();
function searchAgent(o: WebOptions): Agent {
  const key = o.privateHosts.join(',');
  let a = searchAgents.get(key);
  if (!a) {
    a = new Agent({ connect: { lookup: guardedLookup(o.privateHosts, o.resolve ?? dnsLookup) } });
    searchAgents.set(key, a);
  }
  return a;
}

const text = (v: unknown, max: number) =>
  typeof v === 'string' ? cut(v.replace(/\s+/g, ' ').trim(), max) : '';

function hitsOf(json: unknown): SearchHit[] | null {
  const list = (json as { results?: unknown })?.results;
  if (!Array.isArray(list)) return null;
  return list
    .map((r) => ({
      title: text((r as { title?: unknown }).title, 200),
      url: typeof (r as { url?: unknown }).url === 'string' ? (r as { url: string }).url : '',
      snippet: text((r as { content?: unknown }).content, SNIPPET_MAX),
    }))
    .filter((h) => /^https?:\/\//i.test(h.url))
    .slice(0, SEARCH_RESULTS);
}

/** The SearXNG URL as stored (criterion 42): https, or http for a host of AI_PRIVATE_HOSTS. */
export function normalizeSearxngUrl(raw: string, privateHosts: readonly string[]): string {
  return normalizeBaseUrl(raw, privateHosts);
}

/** `buscar_na_web` (criteria 31, 33); errors are codes only, never the provider's text. */
export async function searchWeb(
  p: SearchProvider,
  query: string,
  o: WebOptions,
): Promise<SearchResult> {
  let url: URL;
  const init: Parameters<typeof fetch>[1] = {
    redirect: 'manual',
    dispatcher: searchAgent(o),
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  };
  if (p.provider === 'tavily') {
    url = new URL(o.tavilyUrl ?? TAVILY_URL);
    init.method = 'POST';
    init.headers = { authorization: `Bearer ${p.key}`, 'content-type': 'application/json' };
    init.body = JSON.stringify({ query, max_results: SEARCH_RESULTS, search_depth: 'basic' });
  } else {
    url = new URL(`${p.url}/search`);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    init.method = 'GET';
    init.headers = { accept: 'application/json' };
  }
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetch(url, init);
  } catch (err) {
    const name = (err as { name?: string })?.name;
    return {
      ok: false,
      code:
        name === 'TimeoutError' || name === 'AbortError' ? 'search_timeout' : 'search_unavailable',
    };
  }
  let body = '';
  try {
    body = await readCapped(res, PAGE_BYTES_MAX);
  } catch {
    return { ok: false, code: 'search_unavailable' };
  }
  const s = res.status;
  if (s < 200 || s >= 300) {
    if (p.provider === 'searxng' && s === 403) return { ok: false, code: 'search_json' };
    if (s === 401 || s === 403) return { ok: false, code: 'search_auth' };
    if (s === 429 || s === 432 || s === 433) return { ok: false, code: 'search_limit' };
    return { ok: false, code: 'search_unavailable' };
  }
  try {
    const hits = hitsOf(JSON.parse(body));
    return hits ? { ok: true, results: hits } : { ok: false, code: 'search_unavailable' };
  } catch {
    return { ok: false, code: 'search_unavailable' };
  }
}

/** The tool result of a search (criterion 31). */
export function searchContent(hits: SearchHit[]): string {
  if (hits.length === 0) return 'Nenhum resultado.';
  return hits
    .map((h, i) => `${i + 1}. ${h.title || '(sem título)'}\n${h.url}\n${h.snippet}`)
    .join('\n\n');
}
