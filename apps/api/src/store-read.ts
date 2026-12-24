import {
  type AuthCipher,
  InboxError,
  type StoreSnapshot,
  type StoreToRead,
  saveStoreLimits,
  type Tx,
} from '@superbaileys/db';
import { readStore, type StoreMode, type StoreRead } from '@superbaileys/store';
import type { Redis } from 'ioredis';
import { withinRate } from './ai-routes.js';

// Reading a workspace's store for a request (69-store-products, AD-088): outside any transaction, a
// few times a minute, and nothing it answers is logged.

export interface StoreReadContext {
  redis: Redis;
  /** HKDF info `stores/v1`. */
  cipher: AuthCipher;
  /** `STORE_MODE` and `STORE_SIM_HOSTS`. */
  mode: StoreMode;
  simHosts: readonly string[];
  /** Tests only: a shorter wait for the store. */
  timeoutMs?: number | undefined;
}

/** Reads of a workspace's store a minute, one count for each use (69-store-products criteria 8, 21). */
export const STORE_TESTS_PER_MINUTE = 20;
export const STORE_READS_PER_MINUTE = 60;
export const STORE_SAVES_PER_MINUTE = 60;

type Read = StoreRead | { ok: false; code: 'key_unreadable' };

export const storeReader =
  (c: StoreReadContext) =>
  async (s: StoreToRead, use: string, limit: number): Promise<Read> => {
    if (!(await withinRate(c.redis, `store:${use}:${s.workspaceId}`, limit))) {
      throw new InboxError(429, 'store_rate_limited');
    }
    if (s.readKey === null) return { ok: false, code: 'key_unreadable' };
    return readStore(
      { baseUrl: s.baseUrl, readKey: s.readKey },
      {
        mode: c.mode,
        simHosts: c.simHosts,
        ...(c.timeoutMs !== undefined ? { timeoutMs: c.timeoutMs } : {}),
      },
    );
  };

const need = (r: Read) => {
  if (!r.ok) throw new InboxError(503, 'store_unavailable', { code: r.code });
  return r;
};

/** The products a person picks from. `scoped` opens the request's transaction. */
export async function storeCatalog(
  c: StoreReadContext,
  store: StoreToRead,
  scoped: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
) {
  const r = need(await storeReader(c)(store, 'read', STORE_READS_PER_MINUTE));
  // the discount an admin may give follows the store's limit (70-store-sale-link criterion 5)
  await scoped((tx) => saveStoreLimits(tx, store, r.info));
  return {
    store: { name: r.info.name },
    limits: r.info.limits,
    products: r.products,
    readAt: new Date().toISOString(),
  };
}

/** The store as it is now, for a save. */
export async function storeSnapshot(
  c: StoreReadContext,
  store: StoreToRead,
): Promise<StoreSnapshot> {
  const r = need(await storeReader(c)(store, 'save', STORE_SAVES_PER_MINUTE));
  return { store, limits: r.info.limits, products: r.products };
}
