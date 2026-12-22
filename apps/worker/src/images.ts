import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ChatMessage, imageMessage } from '@superbaileys/ai';
import type { AiPromptMessage } from '@superbaileys/bot-engine';
import { PHOTO_MAX_BYTES } from '@superbaileys/db';
import type { MediaStore } from '@superbaileys/shared';

// The photos of an AI turn (76-ai-vision criterion 5, AD-096): read from the storage and made a
// small JPEG on the way to the provider. Nothing is kept, and nothing here logs a key or a text.

/** All the photos of a turn together, storage and conversion included. */
export const PHOTOS_TIMEOUT_MS = 10_000;
const MAX_SIDE = 1024;
const MAX_PIXELS = 50_000_000;

/** The JPEG of a stored photo; rejects when it cannot be read before `signal` ends. */
export type PhotoReader = (key: string, signal: AbortSignal) => Promise<Buffer>;

/** `work`, or a rejection as soon as `signal` ends, whether or not `work` listens to it. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('photo timeout'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * A jpeg, png or webp to a JPEG of at most 1024 px, without the original's metadata. The file came
 * from a stranger: only those formats are read, only from disk, up to 50 megapixels.
 */
export async function toSmallJpeg(
  input: Buffer,
  signal: AbortSignal,
  binary = 'ffmpeg',
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'sb-photo-'));
  try {
    const inPath = join(dir, 'in');
    await writeFile(inPath, input, { signal });
    return await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        binary,
        [
          '-hide_banner',
          '-nostdin',
          '-loglevel',
          'error',
          '-filter_threads',
          '1',
          '-threads',
          '1',
          '-protocol_whitelist',
          'file',
          '-format_whitelist',
          'png_pipe,jpeg_pipe,webp_pipe',
          '-max_pixels',
          String(MAX_PIXELS),
          '-i',
          inPath,
          '-vf',
          `scale='min(${MAX_SIDE},iw)':'min(${MAX_SIDE},ih)':force_original_aspect_ratio=decrease`,
          '-frames:v',
          '1',
          '-map_metadata',
          '-1',
          '-c:v',
          'mjpeg',
          '-q:v',
          '4',
          '-f',
          'mjpeg',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL' },
      );
      const chunks: Buffer[] = [];
      let failed = false;
      child.stdout.on('data', (d: Buffer) => chunks.push(d));
      // missing, or killed by the signal; `close` still follows and ends the wait
      child.on('error', () => {
        failed = true;
      });
      child.on('close', (code) => {
        const out = Buffer.concat(chunks);
        if (!failed && code === 0 && out.length > 0) resolve(out);
        else reject(new Error('photo not converted'));
      });
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export const createPhotoReader =
  (store: MediaStore): PhotoReader =>
  async (key, signal) => {
    const file = await until(signal, store.get(key, signal));
    if (!file || file.length > PHOTO_MAX_BYTES) throw new Error('photo not readable');
    return toSmallJpeg(file, signal);
  };

/**
 * The turn's messages for the model, each photo beside its text. One that is not ready in time
 * leaves its message as text; the storage keys never go on.
 */
export async function withPhotos(
  messages: readonly AiPromptMessage[],
  read: PhotoReader | undefined,
  timeoutMs = PHOTOS_TIMEOUT_MS,
): Promise<{ messages: ChatMessage[]; images: number }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let images = 0;
  const out = await Promise.all(
    messages.map(async ({ image, ...text }): Promise<ChatMessage> => {
      const jpeg = image && read ? await read(image, signal).catch(() => null) : null;
      if (!jpeg) return text;
      images += 1;
      return imageMessage(text.content, jpeg);
    }),
  );
  return { messages: out, images };
}
