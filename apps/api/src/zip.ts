import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

// A ZIP written while it is read (93-privacy criterion 16): nothing of it is kept, in memory or on disk. Under 4 GB
// and 65 535 entries, which is what the format holds without its 64-bit extension.

export interface ZipEntry {
  path: string;
  /** Already compressed, as photos and videos are: stored as it is. */
  packed: boolean;
  chunks: AsyncIterable<Uint8Array | string>;
}

export async function* zipOf(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Buffer> {
  let ready: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else ready.push(chunk);
  });
  const take = function* () {
    if (failed) throw failed;
    const now = ready;
    ready = [];
    for (const c of now) if (c.length > 0) yield Buffer.from(c.buffer, c.byteOffset, c.length);
  };
  for await (const e of entries) {
    const file = e.packed ? new ZipPassThrough(e.path) : new ZipDeflate(e.path, { level: 6 });
    zip.add(file);
    for await (const c of e.chunks) {
      file.push(typeof c === 'string' ? strToU8(c) : c);
      yield* take();
    }
    file.push(new Uint8Array(0), true);
    yield* take();
  }
  zip.end();
  yield* take();
}
