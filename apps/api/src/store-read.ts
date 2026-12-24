import {
  type AuthCipher,
  InboxError,
  keepStoreTeam,
  type StoreSnapshot,
  type StoreToRead,
  saveStoreLimits,
  type Tx,
} from '@superbaileys/db';
import { readStore, readTeam, type StoreMode, type StoreRead } from '@superbaileys/store';
import type { StoreProduct } from '@superbaileys/store/contract';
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
      { baseUrl: s.baseUrl, readKey: s.readKey, currency: s.currency },
      {
        mode: c.mode,
        simHosts: c.simHosts,
        ...(c.timeoutMs !== undefined ? { timeoutMs: c.timeoutMs } : {}),
      },
    );
  };

/**
 * Keeps the store's team as it is now (122-store-people criterion 10). Whether it answered well and what
 * it said was kept; it never fails what asked for it.
 */
export async function readStoreTeam(
  c: StoreReadContext,
  store: StoreToRead,
  scoped: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
): Promise<{ read: boolean; changed: boolean }> {
  const { baseUrl, readKey, currency } = store;
  if (readKey === null) return { read: false, changed: false };
  const r = await readTeam(
    { baseUrl, readKey, currency },
    {
      mode: c.mode,
      simHosts: c.simHosts,
      ...(c.timeoutMs !== undefined ? { timeoutMs: c.timeoutMs } : {}),
    },
  );
  const people = r.ok ? r.people : null;
  try {
    return { read: r.ok, changed: await scoped((tx) => keepStoreTeam(tx, store, people)) };
  } catch {
    // the worker reads it again
    return { read: false, changed: false };
  }
}

const need = (r: Read) => {
  if (!r.ok) throw new InboxError(503, 'store_unavailable', { code: r.code });
  return r;
};

/** The photo of each product, beside its name on deals and orders (120-product-photos, AD-141). */
export interface ProductPhoto {
  variantId: string;
  name: string;
  variant: string;
  /** Null without a photo: the name alone must not lead to the photo of a namesake. */
  url: string | null;
}

const PHOTOS_KEPT_S = 10 * 60;
const PHOTOS_FAILED_S = 60;
export const PHOTO_READS_PER_MINUTE = 6;

const photosOf = (products: StoreProduct[]): ProductPhoto[] =>
  products.map(({ variantId, name, variant, imageUrl }) => ({
    variantId,
    name,
    variant,
    url: imageUrl,
  }));
/** Another address or key is another revision, so never the photos of the store before. */
const photosKey = (s: StoreToRead) => `store:photos:${s.id}:${s.revision}`;

/** A photo is never a reason to fail what asked for it. */
const keepPhotos = (c: StoreReadContext, s: StoreToRead, photos: ProductPhoto[]) =>
  c.redis.set(photosKey(s), JSON.stringify(photos), 'EX', PHOTOS_KEPT_S).catch(() => undefined);
/** Never over what another read brought meanwhile. */
const keepFailure = (c: StoreReadContext, s: StoreToRead) =>
  c.redis.set(photosKey(s), '[]', 'EX', PHOTOS_FAILED_S, 'NX').catch(() => undefined);

/** The photos as the store had them up to 10 minutes ago; empty when it does not answer. */
export async function storePhotos(
  c: StoreReadContext,
  store: StoreToRead,
): Promise<ProductPhoto[]> {
  const kept = await c.redis.get(photosKey(store));
  if (kept) return JSON.parse(kept) as ProductPhoto[];
  try {
    const r = await storeReader(c)(store, 'photos', PHOTO_READS_PER_MINUTE);
    if (!r.ok) {
      await keepFailure(c, store);
      return [];
    }
    const photos = photosOf(r.products);
    await keepPhotos(c, store, photos);
    return photos;
  } catch (err) {
    if (err instanceof InboxError) return []; // over the count: the next one may find the copy
    throw err;
  }
}

/** The products a person picks from. `scoped` opens the request's transaction. */
export async function storeCatalog(
  c: StoreReadContext,
  store: StoreToRead,
  scoped: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
) {
  const r = need(await storeReader(c)(store, 'read', STORE_READS_PER_MINUTE));
  await keepPhotos(c, store, photosOf(r.products));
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
