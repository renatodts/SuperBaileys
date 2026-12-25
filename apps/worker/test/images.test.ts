import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MediaStore } from '@superbaileys/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withPhotos } from '../src/bot-ai.js';
import { createPhotoReader, toSmallJpeg } from '../src/images.js';
import { toWhatsAppJpeg } from '../src/product-photo.js';

// 76-ai-vision criterion 5: a stored photo becomes a small JPEG, or its message keeps the marker.

const dir = mkdtempSync(join(tmpdir(), 'sb-photos-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function picture(size: string, name: string, args: string[] = []): Buffer {
  const out = join(dir, name);
  const source = ['-f', 'lavfi', '-i', `testsrc=size=${size}`, '-frames:v', '1'];
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...source, ...args, out]);
  if (r.status !== 0) throw new Error(`ffmpeg is needed for this test: ${r.stderr}`);
  return readFileSync(out);
}

function sizeOf(jpeg: Buffer): string {
  const path = join(dir, 'probe.jpg');
  writeFileSync(path, jpeg);
  const entries = ['-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0'];
  return spawnSync('ffprobe', ['-v', 'error', ...entries, path])
    .stdout.toString()
    .trim();
}

const soon = () => AbortSignal.timeout(10_000);
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('sb-photo-'));
const storeOf = (files: Record<string, Buffer>, get?: MediaStore['get']): MediaStore => ({
  put: async () => undefined,
  delete: async () => undefined,
  get: get ?? (async (key) => files[key] ?? null),
});

let jpeg: Buffer;
beforeAll(() => {
  jpeg = picture('2000x500', 'wide.jpg', ['-metadata', 'comment=SEGREDO']);
});

describe('toSmallJpeg', () => {
  it('fits the longest side in 1024 px and never enlarges', async () => {
    expect(sizeOf(await toSmallJpeg(jpeg, soon()))).toBe('mjpeg,1024,256');
    expect(sizeOf(await toSmallJpeg(picture('300x1500', 'tall.png'), soon()))).toBe(
      'mjpeg,205,1024',
    );
    expect(sizeOf(await toSmallJpeg(picture('301x201', 'small.webp'), soon()))).toBe(
      'mjpeg,301,201',
    );
  });

  it("leaves the original's metadata out", async () => {
    // an EXIF block with a place in it, as a phone's camera writes
    const exif = Buffer.from('Exif\0\0MM\0*\0\0\0\b\0\0GPS-SEGREDO', 'latin1');
    const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
    const tagged = Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]);
    expect(tagged.includes('SEGREDO')).toBe(true);
    expect((await toSmallJpeg(tagged, soon())).includes('SEGREDO')).toBe(false);
  });

  it('reads only pictures, up to 50 megapixels, and nothing they point at', async () => {
    const refused = async (b: Buffer) =>
      expect(toSmallJpeg(b, soon())).rejects.toThrow('photo not converted');
    await refused(Buffer.from('not a picture'));
    await refused(Buffer.from(`ffconcat version 1.0\nfile '${join(dir, 'wide.jpg')}'\n`));
    await refused(Buffer.from('#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1/x.jpg\n'));
    await refused(picture('64x64', 'a.gif'));
    await refused(picture('8000x6300', 'huge.png', ['-pix_fmt', 'gray']));
  });

  it('leaves no temporary file, on success, failure, a missing program and timeout', async () => {
    await toSmallJpeg(jpeg, soon());
    await toSmallJpeg(Buffer.from('x'), soon()).catch(() => undefined);
    await expect(toSmallJpeg(jpeg, soon(), '/nonexistent/ffmpeg')).rejects.toThrow();
    const slow = join(dir, 'slow.sh');
    writeFileSync(slow, '#!/bin/sh\nexec sleep 20\n');
    chmodSync(slow, 0o755);
    const started = Date.now();
    await expect(toSmallJpeg(jpeg, AbortSignal.timeout(200), slow)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3000);
    await expect(toSmallJpeg(jpeg, AbortSignal.abort(), slow)).rejects.toThrow();
    expect(leftovers()).toEqual([]);
  });
});

describe('toWhatsAppJpeg (130-send-product-photo criterion 2)', () => {
  it('makes a JPEG of a WebP, up to 1600 px, with white where it was transparent', async () => {
    const webp = picture('2000x1000', 'big.webp');
    expect(sizeOf(await toWhatsAppJpeg(webp, soon()))).toBe('mjpeg,1600,800');
    const clear = join(dir, 'clear.webp');
    const made = spawnSync('ffmpeg', [
      ...['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black@0.0:s=64x64,format=rgba'],
      ...['-frames:v', '1', '-lossless', '1', clear],
    ]);
    expect(made.stderr.toString()).toBe('');
    writeFileSync(join(dir, 'white.jpg'), await toWhatsAppJpeg(readFileSync(clear), soon()));
    const pixel = spawnSync('ffmpeg', [
      ...['-loglevel', 'error', '-i', join(dir, 'white.jpg'), '-vf', 'scale=1:1'],
      ...['-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    ]).stdout;
    expect(pixel[0]).toBeGreaterThan(245);
  });
});

describe('withPhotos', () => {
  const messages = [
    { role: 'system' as const, content: 's' },
    { role: 'user' as const, content: '[imagem] a', image: 'media/a' },
    { role: 'user' as const, content: '[imagem] b', image: 'media/b' },
  ];

  it('puts each photo beside its text and drops the keys', async () => {
    const read = createPhotoReader(storeOf({ 'media/a': jpeg }));
    const r = await withPhotos(messages, read);
    expect(r.images).toBe(1);
    expect(r.messages[0]).toEqual({ role: 'system', content: 's' });
    expect(r.messages[1]?.content).toEqual([
      { type: 'text', text: '[imagem] a' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) } },
    ]);
    // missing from the storage: the marker stays (6)
    expect(r.messages[2]).toEqual({ role: 'user', content: '[imagem] b' });
    expect(JSON.stringify(r)).not.toContain('media/');
    expect(JSON.stringify(await withPhotos(messages, undefined))).not.toContain('media/');
  });

  it('a storage that hangs or fails costs the time limit once, and is told to stop', async () => {
    const stopped: string[] = [];
    const read = createPhotoReader(
      storeOf({}, (key, signal) => {
        signal?.addEventListener('abort', () => stopped.push(key));
        return new Promise(() => undefined);
      }),
    );
    const started = Date.now();
    expect((await withPhotos(messages, read, 200)).images).toBe(0);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(stopped).toEqual(['media/a', 'media/b']);
    const broken = createPhotoReader(storeOf({}, () => Promise.reject(new Error('S3'))));
    expect((await withPhotos(messages, broken)).images).toBe(0);
  });

  it('a file over 16 MB is not converted', async () => {
    const big = Buffer.concat([jpeg, Buffer.alloc(16 * 1024 * 1024)]);
    const r = await withPhotos(messages, createPhotoReader(storeOf({ 'media/a': big })));
    expect(r.images).toBe(0);
  });
});
