'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { noPhotos, type PhotoItem, photoOf, type StorePhoto } from '../../lib/product-photos';
import type { StoreProduct } from '../../lib/store';
import { Icon } from '../visual';

const KEPT_MS = 5 * 60_000;
/** An empty answer may be a store that did not answer. */
const EMPTY_KEPT_MS = 60_000;

interface Read {
  until: number;
  photos: StorePhoto[] | null;
}
/** One request for all the products of a page, by workspace. */
const reads = new Map<string, Read>();
/** The rows on screen: a picker's read reaches them too. */
const watchers = new Map<string, Set<(photos: StorePhoto[]) => void>>();

const tell = (workspaceId: string, photos: StorePhoto[]) => {
  for (const show of watchers.get(workspaceId) ?? []) show(photos);
};

function readPhotos(workspaceId: string): void {
  const kept = reads.get(workspaceId);
  if (kept && kept.until > Date.now()) return;
  const read: Read = { until: Date.now() + KEPT_MS, photos: null };
  reads.set(workspaceId, read);
  void api<{ photos: StorePhoto[] }>(`/workspaces/${workspaceId}/product-photos`)
    .then((r) => r.photos)
    .catch(() => [])
    .then((photos) => {
      // a picker read the store meanwhile, and that is newer
      if (reads.get(workspaceId) !== read) return;
      read.photos = photos;
      if (photos.length === 0) read.until = Date.now() + EMPTY_KEPT_MS;
      tell(workspaceId, photos);
    });
}

/** What a picker just read from the store: a product added there has its photo at once. */
export function sawProducts(workspaceId: string, products: StoreProduct[]): void {
  const photos = products.map(({ variantId, name, variant, imageUrl }) => ({
    variantId,
    name,
    variant,
    url: imageUrl,
  }));
  reads.set(workspaceId, { until: Date.now() + KEPT_MS, photos });
  tell(workspaceId, photos);
}

export interface ProductPhotos {
  /** Null while they are read. */
  photos: StorePhoto[] | null;
  /** Decided when the rows are first drawn: a square never goes away (criterion 5). */
  square: boolean;
}

/** The photos of the workspace's store; null while there is no product to show, and nothing is read. */
export function useProductPhotos(workspaceId: string | null): ProductPhotos {
  const [read, setRead] = useState<StorePhoto[] | null>(null);
  const photos = read ?? (workspaceId ? (reads.get(workspaceId)?.photos ?? null) : null);
  const [square, setSquare] = useState<boolean | null>(null);
  if (workspaceId && square === null) setSquare(!noPhotos(photos));
  useEffect(() => {
    if (!workspaceId) return;
    const all = watchers.get(workspaceId) ?? new Set();
    watchers.set(workspaceId, all.add(setRead));
    readPhotos(workspaceId);
    // it may have come before this row listened
    setRead(reads.get(workspaceId)?.photos ?? null);
    return () => {
      all.delete(setRead);
    };
  }, [workspaceId]);
  return { photos, square: square ?? true };
}

/** The photo of a product that is on a deal or in an order. */
export function ProductPhoto({
  of: { photos, square },
  item,
  small = false,
}: {
  of: ProductPhotos;
  item: PhotoItem;
  small?: boolean;
}) {
  if (!square) return null;
  return <PhotoSquare url={photos ? photoOf(photos, item) : undefined} small={small} />;
}

/** The square before a product's name, which says what it is: its photo, a box without one, blank while not known yet. */
export function PhotoSquare({
  url,
  small = false,
}: {
  url: string | null | undefined;
  small?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={small ? 'product-photo small' : 'product-photo'}>
      {url && url !== broken ? (
        // biome-ignore lint/performance/noImgElement: the store's own file, opened from its address (AD-141)
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(url)}
        />
      ) : (
        url !== undefined && <Icon name="box" />
      )}
    </span>
  );
}
