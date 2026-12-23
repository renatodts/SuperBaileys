import type { Readable } from 'node:stream';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  PERSON_FILES_MAX_BYTES,
  PERSON_PAGE,
  type PersonFile,
  type PersonPlan,
  type personMessages,
} from '@superbaileys/db';
import type { MediaDeps } from './media-routes.js';
import type { ZipEntry } from './zip.js';

// The files of a person's copy (93-privacy S4): first what they sent and received, then `data.json`, which says
// which files are not there and why.

/** The ZIP format's own limit is 65 535. */
const FILES_MAX = 60_000;

export type FileSource = (
  key: string,
) => Promise<{ size: number; body: AsyncIterable<Uint8Array>; drop: () => void } | null>;

export const s3Files =
  (media: Pick<MediaDeps, 's3' | 'bucket'>): FileSource =>
  async (key) => {
    try {
      const res = await media.s3.send(new GetObjectCommand({ Bucket: media.bucket, Key: key }));
      const body = res.Body as Readable | undefined;
      if (!body) return null;
      return { size: res.ContentLength ?? 0, body, drop: () => body.destroy() };
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  };

export async function* personEntries(
  plan: PersonPlan,
  page: (offset: number) => ReturnType<typeof personMessages>,
  source: FileSource | null,
  maxBytes = PERSON_FILES_MAX_BYTES,
): AsyncGenerator<ZipEntry> {
  const leftOut: { file: string; why: 'missing' | 'too_large' | 'too_many' }[] = [];
  let bytes = 0;
  let files = 0;
  const pages = async function* () {
    for (let at = 0; at < plan.messageIds.length; at += PERSON_PAGE) yield page(at);
  };
  const entry = async (f: PersonFile): Promise<ZipEntry | null> => {
    const found = files < FILES_MAX && bytes < maxBytes ? await source?.(f.key) : undefined;
    if (found && bytes + found.size <= maxBytes) {
      bytes += found.size;
      files += 1;
      return { path: f.path, packed: true, chunks: found.body };
    }
    found?.drop();
    const why =
      found === null || !source ? 'missing' : files >= FILES_MAX ? 'too_many' : 'too_large';
    leftOut.push({ file: f.path, why });
    return null;
  };
  if (plan.photoKey) {
    const photo = await entry({ key: plan.photoKey, path: 'files/photo.jpg' });
    if (photo) yield photo;
  }
  for await (const { files: list } of pages()) {
    for (const f of list) {
      const e = await entry(f);
      if (e) yield e;
    }
  }
  yield {
    path: 'data.json',
    packed: false,
    chunks: (async function* () {
      yield `${JSON.stringify({ ...plan.head, filesLeftOut: leftOut }, null, 2).slice(0, -2)},\n  "messages": [`;
      let first = true;
      for await (const { items } of pages()) {
        if (items.length === 0) continue;
        const text = items.map((i) => `\n    ${JSON.stringify(i)}`).join(',');
        yield first ? text : `,${text}`;
        first = false;
      }
      yield '\n  ]\n}\n';
    })(),
  };
}
