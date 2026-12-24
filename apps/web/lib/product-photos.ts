// The photo beside a product's name (120-product-photos, AD-141): always the store's current one,
// found among the products it has now.

/** `photos` of `GET /workspaces/:id/product-photos`. */
export interface StorePhoto {
  variantId: string;
  name: string;
  variant: string;
  url: string | null;
}

/** A product of a deal, or a line of a store's order, which has no id. */
export interface PhotoItem {
  variantId?: string;
  /** False when it came from another store, whose ids say nothing of this one's products. */
  current?: boolean;
  name: string | null;
  variant: string | null;
}

const same = (a: string | null, b: string | null) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Null rather than the photo of another product of the same name (criterion 3). */
export function photoOf(photos: StorePhoto[], item: PhotoItem): string | null {
  if (item.current === false) return null;
  if (item.variantId !== undefined) {
    return photos.find((p) => p.variantId === item.variantId)?.url ?? null;
  }
  if (!item.name) return null;
  const urls = new Set(
    photos
      .filter((p) => same(p.name, item.name) && same(p.variant, item.variant))
      .map((p) => p.url),
  );
  const [url] = urls;
  return urls.size === 1 ? (url ?? null) : null;
}

/** The store answered, and none of its products has a photo (criterion 5). */
export const noPhotos = (photos: StorePhoto[] | null): boolean =>
  !!photos && photos.length > 0 && photos.every((p) => p.url === null);
