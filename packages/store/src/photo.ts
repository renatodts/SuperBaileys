import { getFile } from '@superbaileys/ai';
import type { StoreClientOptions } from './client.js';

/** Largest photo read of a store: it is made smaller before it goes on. */
export const STORE_PHOTO_MAX = 10 * 1024 * 1024;

/**
 * The file of a product's photo, at the address the store gave (130-send-product-photo, AD-150). The
 * address is public: the store's key never goes with the request.
 */
export const readStorePhoto = (url: string, o: Omit<StoreClientOptions, 'mode'>) =>
  getFile(url, {
    accept: 'image/jpeg, image/png, image/webp',
    privateHosts: [],
    testHosts: o.simHosts ?? [],
    maxBytes: STORE_PHOTO_MAX,
    ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}),
  });
