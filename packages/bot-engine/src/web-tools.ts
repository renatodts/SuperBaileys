import { leaksContact, linkAllowed, type ToolOutcome } from './tools.js';

// The rules of "Read page" and "Web search" around the network calls (18-ai-tools criteria
// 26a, 32, 34, 37, 39), shared by the worker and "Test". The fetchers come from
// AI package's web.ts; this file only decides whether they may run.

export const ERR_LINK = 'erro: só leio links enviados pelo cliente ou encontrados na busca';
export const ERR_SEARCH_LIMIT = 'erro: limite de buscas atingido';
export const ERR_SEARCH_PRIVACY = 'erro: não envio dados do cliente na busca';
export const ERR_SEARCH = 'erro: busca indisponível';
export const ERR_QUERY = 'erro: consulta inválida';
export const SEARCH_QUERY_MAX = 300;

/** The Redis calls the limits need (ioredis fits). */
export interface Counter {
  incr(key: string): Promise<number>;
  decr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export interface SearchLimits {
  dailyPerWorkspace: number;
  monthlyInstance: number;
}

export interface Privacy {
  phone: string | null;
  values: string[];
}

export type PageFetch = (
  url: string,
) => Promise<{ ok: true; content: string } | { ok: false; error: string }>;
export type SearchFetch = (
  query: string,
) => Promise<{ ok: true; content: string; urls: string[] } | { ok: false; code: string }>;

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);

/** Takes one search from both limits, or false with nothing taken (criteria 32, 36, 37). */
export async function takeSearch(
  counter: Counter,
  workspaceId: string,
  limits: SearchLimits,
  now: Date,
): Promise<boolean> {
  if (limits.dailyPerWorkspace <= 0 || limits.monthlyInstance <= 0) return false;
  const dk = `ai-search:day:${workspaceId}:${day(now)}`;
  const mk = `ai-search:month:${month(now)}`;
  const d = await counter.incr(dk);
  if (d === 1) await counter.expire(dk, 2 * 86_400);
  if (d > limits.dailyPerWorkspace) {
    await counter.decr(dk);
    return false;
  }
  const m = await counter.incr(mk);
  if (m === 1) await counter.expire(mk, 40 * 86_400);
  if (m > limits.monthlyInstance) {
    await counter.decr(mk);
    await counter.decr(dk);
    return false;
  }
  return true;
}

/** Takes one search from the monthly instance limit only ("Test search", review 5). */
export async function takeInstanceSearch(counter: Counter, monthly: number, now: Date) {
  if (monthly <= 0) return false;
  const mk = `ai-search:month:${month(now)}`;
  const m = await counter.incr(mk);
  if (m === 1) await counter.expire(mk, 40 * 86_400);
  if (m > monthly) {
    await counter.decr(mk);
    return false;
  }
  return true;
}

/** `read_page` with the link rule (criteria 26a, 43): only links the customer sent or found. */
export async function readLinkedPage(
  url: string,
  links: readonly string[],
  fetchPage: PageFetch,
): Promise<ToolOutcome> {
  if (!linkAllowed(url, links)) return { content: ERR_LINK, ok: false };
  const r = await fetchPage(url);
  return r.ok ? { content: r.content, ok: true } : { content: r.error, ok: false };
}

/** `search_web` with the privacy rule and both limits (criteria 31, 32, 37, 39). */
export async function limitedSearch(input: {
  query: string;
  workspaceId: string;
  limits: SearchLimits;
  privacy: Privacy | null;
  counter: Counter;
  now: Date;
  search: SearchFetch;
}): Promise<ToolOutcome & { urls?: string[]; code?: string }> {
  const q = input.query.trim();
  if (!q || q.length > SEARCH_QUERY_MAX) return { content: ERR_QUERY, ok: false };
  if (input.privacy && leaksContact(q, input.privacy.phone, input.privacy.values)) {
    return { content: ERR_SEARCH_PRIVACY, ok: false };
  }
  if (!(await takeSearch(input.counter, input.workspaceId, input.limits, input.now))) {
    return { content: ERR_SEARCH_LIMIT, ok: false };
  }
  const r = await input.search(q);
  if (!r.ok) return { content: ERR_SEARCH, ok: false, code: r.code };
  return { content: r.content, ok: true, urls: r.urls };
}
