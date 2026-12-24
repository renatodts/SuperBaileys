'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { noPhotos, type PhotoItem, photoOf, type StorePhoto } from '../../lib/product-photos';
import { Icon } from '../visual';

const KEPT_MS = 5 * 60_000;
/** An empty answer may be a store that did not answer. */
const EMPTY_KEPT_MS = 60_000;

interface Read {
  until: number;
  photos: StorePhoto[] | null;
  answer: Promise<StorePhoto[]>;
}
/** One request for all the products of a page, by workspace. */
const reads = new Map<string, Read>();

function readPhotos(workspaceId: string): Read {
  const kept = reads.get(workspaceId);
  if (kept && kept.until > Date.now()) return kept;
  const read: Read = {
    until: Date.now() + KEPT_MS,
    photos: null,
    answer: api<{ photos: StorePhoto[] }>(`/workspaces/${workspaceId}/product-photos`)
      .then((r) => r.photos)
      .catch(() => [])
      .then((photos) => {
        read.photos = photos;
        if (photos.length === 0) read.until = Date.now() + EMPTY_KEPT_MS;
        return photos;
      }),
  };
  reads.set(workspaceId, read);
  return read;
}

export interface ProductPhotos {
  /** Null while they are read. */
  photos: StorePhoto[] | null;
  /** Decided when the rows are first drawn: a square never goes away (criterion 5). */
  square: boolean;
}

/** The photos of the workspace's store; nothing is read without a workspace. */
export function useProductPhotos(workspaceId: string | null): ProductPhotos {
  const [state, setState] = useState<ProductPhotos>(() => {
    const photos = (workspaceId && reads.get(workspaceId)?.photos) || null;
    return { photos, square: !noPhotos(photos) };
  });
  useEffect(() => {
    if (!workspaceId) return;
    let gone = false;
    void readPhotos(workspaceId).answer.then((photos) => {
      if (!gone) setState((s) => ({ ...s, photos }));
    });
    return () => {
      gone = true;
    };
  }, [workspaceId]);
  return state;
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
