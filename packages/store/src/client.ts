import { type HttpAnswer, type HttpFailure, sendHttp } from '@superbaileys/ai';
import type { z } from 'zod';
import {
  type ListedOrder,
  readListedOrder,
  STORE_CONTRACT,
  type StoreInfo,
  type StoreProduct,
  storeInfoSchema,
  storeOrdersSchema,
  storeProductsSchema,
  storeTeamSchema,
  storeVersionSchema,
  type TeamPerson,
  withSafeLinks,
} from './contract.js';

/** Largest answer of a store: some thousands of products. */
export const STORE_ANSWER_MAX = 2 * 1024 * 1024;

/** Which stores this install may talk to (`STORE_MODE`): a test one only to test stores. */
export type StoreMode = 'production' | 'test';

export type StoreFailure =
  | 'unauthorized'
  | 'not_found'
  | 'busy'
  | 'refused'
  | 'redirect'
  | 'timeout'
  | 'too_large'
  | 'blocked_address'
  | 'unreachable'
  | 'invalid_answer'
  | 'other_contract'
  | 'other_currency'
  | 'other_environment';

export type StoreRead =
  { ok: true; info: StoreInfo; products: StoreProduct[] } | { ok: false; code: StoreFailure };

export interface StoreAccess {
  /** The address up to `/info`, without a final slash. */
  baseUrl: string;
  /** The store API key. */
  readKey: string;
  /** The platform's: a store that sells in another one is refused (AD-149). */
  currency: string;
}

export interface StoreClientOptions {
  mode: StoreMode;
  /** `STORE_SIM_HOSTS`: simulated stores, reached at any address and by `http`. */
  simHosts?: readonly string[];
  timeoutMs?: number;
}

const FAILURES: Record<HttpFailure, StoreFailure> = {
  blocked_url: 'blocked_address',
  http_redirect: 'redirect',
  http_timeout: 'timeout',
  http_too_large: 'too_large',
  http_unreachable: 'unreachable',
};

export function failureOf(a: HttpAnswer): StoreFailure {
  if (a.code) return FAILURES[a.code];
  const status = a.status ?? 0;
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 429 || status >= 500) return 'busy';
  return 'refused';
}

export type Got<T> = { ok: true; data: T } | { ok: false; code: StoreFailure };

export async function read<S extends z.ZodTypeAny>(
  store: StoreAccess,
  path: string,
  schema: S,
  o: StoreClientOptions,
): Promise<Got<z.infer<S>>> {
  const answer = await sendHttp(
    { method: 'GET', url: `${store.baseUrl}${path}`, headers: [] },
    { name: 'authorization', value: `Bearer ${store.readKey}`, mask: [store.readKey] },
    {
      privateHosts: [],
      testHosts: o.simHosts ?? [],
      maxBytes: STORE_ANSWER_MAX,
      ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
    },
  );
  if (!answer.ok) return { ok: false, code: failureOf(answer) };
  let json: unknown;
  try {
    json = JSON.parse(answer.text);
  } catch {
    return { ok: false, code: 'invalid_answer' };
  }
  const version = storeVersionSchema.safeParse(json);
  if (version.success && version.data.contract !== STORE_CONTRACT) {
    return { ok: false, code: 'other_contract' };
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: 'invalid_answer' };
}

/** Whether this install may talk to the store that answered (AD-088). */
function refusalOf(
  info: StoreInfo,
  store: StoreAccess,
  o: StoreClientOptions,
): StoreFailure | null {
  if (info.test !== (o.mode === 'test')) return 'other_environment';
  return info.currency === store.currency ? null : 'other_currency';
}

/** The store's data alone, read before anything is sent to it (70-store-sale-link criterion 13). */
export async function readStoreInfo(
  store: StoreAccess,
  o: StoreClientOptions,
): Promise<{ ok: true; info: StoreInfo } | { ok: false; code: StoreFailure }> {
  const info = await read(store, '/info', storeInfoSchema, o);
  if (!info.ok) return info;
  const code = refusalOf(info.data, store, o);
  return code ? { ok: false, code } : { ok: true, info: info.data };
}

/**
 * The store's data and products of this moment (criteria 1, 9). Never throws for what the store
 * does, and every read checks again that it is a store this install may talk to.
 */
export async function readStore(store: StoreAccess, o: StoreClientOptions): Promise<StoreRead> {
  const [info, list] = await Promise.all([
    read(store, '/info', storeInfoSchema, o),
    read(store, '/products', storeProductsSchema, o),
  ]);
  if (!info.ok) return info;
  const code = refusalOf(info.data, store, o);
  if (code) return { ok: false, code };
  if (!list.ok) return list;
  const products = list.data.products.map((p) => withSafeLinks(p, o.simHosts));
  return { ok: true, info: info.data, products };
}

/** Nobody waits long for a list that the store may not have. */
const TEAM_TIMEOUT_MS = 5000;

/**
 * The people of the store's team (122-store-people criterion 10). Any failure, 404 of a store without this
 * list among them, says nothing about anybody.
 */
export async function readTeam(
  store: StoreAccess,
  o: StoreClientOptions,
): Promise<{ ok: true; people: TeamPerson[] } | { ok: false; code: StoreFailure }> {
  const opts = { ...o, timeoutMs: Math.min(o.timeoutMs ?? TEAM_TIMEOUT_MS, TEAM_TIMEOUT_MS) };
  const [info, team] = await Promise.all([
    readStoreInfo(store, opts),
    read(store, '/team', storeTeamSchema, opts),
  ]);
  if (!info.ok) return info;
  return team.ok ? { ok: true, people: team.data.people } : team;
}

/**
 * One page of the orders that changed after a point; no point is the beginning (73-store-check). `next`
 * is null when the store has nothing more to say.
 */
export async function readOrders(
  store: StoreAccess,
  after: string | null,
  o: StoreClientOptions,
): Promise<
  { ok: true; orders: ListedOrder[]; next: string | null } | { ok: false; code: StoreFailure }
> {
  const query = after === null ? '' : `?after=${encodeURIComponent(after)}`;
  const got = await read(store, `/orders${query}`, storeOrdersSchema, o);
  if (!got.ok) return got;
  const { orders, next = null } = got.data;
  // without a point to go on from, the same page would come again for ever
  if (orders.length > 0 && next === null) return { ok: false, code: 'invalid_answer' };
  return { ok: true, orders: orders.map((d) => readListedOrder(d, o.simHosts)), next };
}
