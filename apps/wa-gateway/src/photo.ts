import type { MediaStore } from '@superbaileys/shared';

// The photo a contact shows on WhatsApp (61-crm-tools criterion 15): fetched only from WhatsApp's
// own hosts, bounded, and stored only when the bytes are a picture.

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_TIMEOUT_MS = 10_000;

export function isWhatsAppAddress(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.protocol === 'https:' && !u.port && !u.username && !u.password;
    return host && u.hostname.endsWith('.whatsapp.net');
  } catch {
    return false;
  }
}

/** The type the first bytes say, whatever the server called it. */
export function pictureType(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((v, k) => b[i + k] === v);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** Downloads and stores the picture; throws a code, never the address. */
export async function storePhoto(
  store: MediaStore,
  key: string,
  address: string,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<void> {
  if (!isWhatsAppAddress(address)) throw new Error('photo_address');
  const res = await (options.fetch ?? fetch)(address, {
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? PHOTO_TIMEOUT_MS),
  }).catch(() => {
    throw new Error('photo_fetch');
  });
  if (!res.ok || !res.body) throw new Error('photo_fetch');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > PHOTO_MAX_BYTES) throw new Error('photo_too_large');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type = pictureType(bytes);
  if (!type) throw new Error('photo_type');
  await store.put(key, bytes, type);
}

/** WhatsApp's answers for "no photo" and "hidden from you". */
export function saysNoPhoto(err: unknown): boolean {
  const e = err as { data?: unknown; output?: { statusCode?: number } } | null;
  return [401, 403, 404].includes(Number(e?.data)) || e?.output?.statusCode === 404;
}
