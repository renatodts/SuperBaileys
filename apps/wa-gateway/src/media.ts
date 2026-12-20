import type { Readable } from 'node:stream';
import type { MediaStore, WaMediaFetch } from '@superbaileys/shared';
import { downloadContentFromMessage, type MediaType } from 'baileys';

/** A download that went past the size cap while reading (04-inbox-media criterion 4). */
export class MediaTooLargeError extends Error {
  constructor() {
    super('media too large');
  }
}

/** WhatsApp's media server answered with an HTTP status (404/410 mean the file is gone). */
export const httpStatusOf = (err: unknown): number | undefined => {
  const e = err as { output?: { statusCode?: number }; status?: number; statusCode?: number };
  return e?.output?.statusCode ?? e?.status ?? e?.statusCode;
};

export const isGone = (err: unknown) => {
  const s = httpStatusOf(err);
  return s === 404 || s === 410;
};

export interface DownloadInput {
  kind: WaMediaFetch['kind'];
  mediaKey: string;
  directPath: string;
}

/** Downloads and decrypts one file; tests replace it (the sandbox cannot reach WhatsApp). */
export type MediaDownloader = (input: DownloadInput, maxBytes: number) => Promise<Buffer>;

/** Reads a stream into memory, failing as soon as it passes `maxBytes`. */
export async function readCapped(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > maxBytes) {
      stream.destroy();
      throw new MediaTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** The real downloader: Baileys fetches from WhatsApp's media host and checks the MAC. */
export const baileysDownloader: MediaDownloader = async (input, maxBytes) => {
  const stream = await downloadContentFromMessage(
    { mediaKey: Buffer.from(input.mediaKey, 'base64'), directPath: input.directPath },
    input.kind as MediaType,
  );
  return readCapped(stream, maxBytes);
};

/** Caps fetches across every number of one gateway process (criterion 2, break H5). */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  get active(): number {
    return this.running;
  }
}

/** Rejects when `promise` takes longer than `ms` (a re-upload request has no deadline, break H1). */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface GatewayMedia {
  store: MediaStore;
  download: MediaDownloader;
  maxBytes: number;
  limiter: Limiter;
  /** How long a re-upload request may wait (criterion 6); 30 s. */
  reuploadTimeoutMs?: number;
}

export const REUPLOAD_TIMEOUT_MS = 30_000;
