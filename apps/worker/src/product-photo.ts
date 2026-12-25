import { type Db, fileOnItsWay, type TurnPhoto, withTenant } from '@superbaileys/db';
import { type MediaStore, sentMediaKey } from '@superbaileys/shared';
import { readStorePhoto, type StoreClientOptions } from '@superbaileys/store';
import { toSmallJpeg, until } from './images.js';

// The photos of the store an AI answer takes along (130-send-product-photo, AD-150): downloaded, made
// a JPEG and stored while the agent's tool runs, so that a photo that cannot go is the tool's answer.

/** Every photo of one answer together: the turn has 60 s for everything. */
export const PRODUCT_PHOTOS_MS = 10_000;
/** What WhatsApp shows whole; transparent parts are white, not black. */
const FOR_WHATSAPP = {
  side: 1600,
  quality: 3,
  filter:
    'format=rgba,split[p][w];[w]drawbox=c=white:t=fill:replace=1[b];[b][p]overlay=format=auto,format=yuvj420p',
};

export const toWhatsAppJpeg = (input: Buffer, signal: AbortSignal) =>
  toSmallJpeg(input, signal, 'ffmpeg', FOR_WHATSAPP);

export interface ProductPhotoOptions {
  store: Pick<MediaStore, 'put'>;
  /** A workspace id and a code only: never the address. */
  onFail?: (workspaceId: string, code: string) => void;
}

/** The photos of one turn: `prepare` for the tool, `take` for the answer that leaves. */
export function turnPhotos(
  db: Db,
  of: { workspaceId: string; numberId: string },
  client: Omit<StoreClientOptions, 'mode'>,
  o: ProductPhotoOptions,
) {
  const ready = new Map<string, TurnPhoto>();
  let left = PRODUCT_PHOTOS_MS;
  const make = async (url: string, caption: string, ms: number): Promise<string | null> => {
    const signal = AbortSignal.timeout(ms);
    const file = await readStorePhoto(url, { ...client, timeoutMs: ms });
    if (!file.ok) return file.code;
    const jpeg = await toWhatsAppJpeg(file.body, signal).catch(() => null);
    if (!jpeg) return 'not_converted';
    const clientMessageId = crypto.randomUUID();
    const key = sentMediaKey(of, clientMessageId);
    await withTenant(db, { workspaceIds: [of.workspaceId] }, (tx) => fileOnItsWay(tx, of, key));
    await until(signal, o.store.put(key, jpeg, 'image/jpeg'));
    ready.set(url, {
      clientMessageId,
      key,
      mimetype: 'image/jpeg',
      size: jpeg.length,
      caption,
    });
    return null;
  };
  return {
    prepare: async ({ url, caption }: { url: string; caption: string }): Promise<boolean> => {
      if (ready.has(url)) return true;
      if (left <= 0) return false;
      const started = Date.now();
      const code = await make(url, caption, left).catch(() => 'not_stored');
      left -= Date.now() - started;
      if (code) o.onFail?.(of.workspaceId, code);
      return code === null;
    },
    take: (urls: readonly string[]): TurnPhoto[] => urls.flatMap((u) => ready.get(u) ?? []),
  };
}
