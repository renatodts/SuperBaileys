import { readStore, type StoreClientOptions, type StoreFailure } from './client.js';
import type { StoreProduct } from './contract.js';

// The store as an AI agent sees it during one answer (119-store-product-search, AD-140). The worker
// and both "Test" chats use it: one read a turn, short, and counted apart from the panel's reads.

/** Reads of a workspace's store a minute, for all its agents. */
export const STORE_LOOKS_PER_MINUTE = 60;
/** A customer is waiting. */
export const STORE_LOOK_MS = 5_000;

export type LookFailure = StoreFailure | 'off' | 'key_unreadable' | 'rate_limited';
/** `C` is the currency as the caller knows it: this package has no list of them. */
export type StoreLook<C extends string = string> =
  { ok: true; products: StoreProduct[]; currency: C } | { ok: false; code: LookFailure };

export interface LookOptions<C extends string = string> {
  /** The workspace's store when it is on; asked again in each turn. */
  open: () => Promise<{
    id: string;
    workspaceId: string;
    baseUrl: string;
    readKey: string | null;
    currency: C;
  } | null>;
  /** The Redis commands of the count (ioredis fits). */
  redis: {
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<unknown>;
  };
  client: StoreClientOptions;
  /** Ids and codes only (AD-006). */
  onFail?: (storeId: string, code: LookFailure) => void;
}

/** The store's products, read at the first call; a failure too stands for the whole turn. */
export function storeLook<C extends string>(o: LookOptions<C>): () => Promise<StoreLook<C>> {
  const read = async (): Promise<StoreLook<C>> => {
    const store = await o.open();
    if (!store) return { ok: false, code: 'off' };
    const fail = (code: LookFailure): StoreLook<C> => {
      o.onFail?.(store.id, code);
      return { ok: false, code };
    };
    if (store.readKey === null) return fail('key_unreadable');
    const key = `store:agents:${store.workspaceId}:${Math.floor(Date.now() / 60_000)}`;
    const n = await o.redis.incr(key);
    if (n === 1) await o.redis.expire(key, 70);
    if (n > STORE_LOOKS_PER_MINUTE) return fail('rate_limited');
    const r = await readStore(
      { baseUrl: store.baseUrl, readKey: store.readKey, currency: store.currency },
      { timeoutMs: STORE_LOOK_MS, ...o.client },
    );
    return r.ok ? { ok: true, products: r.products, currency: store.currency } : fail(r.code);
  };
  let looked: Promise<StoreLook<C>> | null = null;
  return () => {
    looked ??= read();
    return looked;
  };
}
