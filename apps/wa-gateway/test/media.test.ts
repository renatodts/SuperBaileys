import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Boom } from '@hapi/boom';
import { ingestInbound, mediaStateOf, schema, type WaNumber, withSystem } from '@superbaileys/db';
import {
  enqueueSend,
  type MediaStore,
  mediaJobId,
  receivedMediaKey,
  videoThumbKey,
  type WaMediaFetch,
  waMediaQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type DownloadInput,
  Limiter,
  type MediaDownloader,
  MediaTooLargeError,
  readCapped,
} from '../src/media.js';
import { Session, sendContent } from '../src/session.js';
import { createHarness, FakeSocket, type Harness, targetOf, waitFor } from './harness.js';

let h: Harness;
const live: Session[] = [];
const queues: Queue[] = [];

beforeAll(async () => {
  h = await createHarness();
});
afterEach(async () => {
  await Promise.all(live.splice(0).map((s) => s.stop('shutdown')));
});
afterAll(async () => {
  for (const q of queues) {
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  await h.close();
});

class MemoryStore implements MediaStore {
  objects = new Map<string, { body: Buffer; type: string }>();
  async put(key: string, body: Buffer, type: string) {
    this.objects.set(key, { body, type });
  }
  async get(key: string) {
    return this.objects.get(key)?.body ?? null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}

const IMAGE = Buffer.from('fake-jpeg-bytes');

async function setup(
  download: MediaDownloader,
  opts: { maxBytes?: number; reuploadTimeoutMs?: number } = {},
) {
  const n = await h.addNumber('running');
  const store = new MemoryStore();
  const s = new Session(
    targetOf(n),
    h.deps({
      media: {
        store,
        download,
        maxBytes: opts.maxBytes ?? 1024,
        limiter: new Limiter(2),
        reuploadTimeoutMs: opts.reuploadTimeoutMs ?? 200,
      },
    }),
    () => undefined,
  );
  live.push(s);
  expect(await s.start()).toBe(true);
  const sock = FakeSocket.instances.at(-1) as FakeSocket;
  return { n, s, sock, store };
}

/** Stores an inbound image the way the worker does, so the gateway finds it pending. */
async function storeInbound(n: WaNumber, extra: Partial<WaMediaFetch> = {}) {
  const waMessageId = `IMG${randomUUID().slice(0, 8)}`;
  await ingestInbound(h.app.db, {
    agencyId: n.agencyId,
    companyId: n.companyId,
    numberId: n.id,
    waMessageId,
    chatJid: '5511888887777@s.whatsapp.net',
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'image',
    media: { mimetype: 'image/jpeg', directPath: '/v/t62/old', mediaKey: 'a2V5', fileLength: 15 },
  });
  const job: WaMediaFetch = {
    type: 'wa.media.fetch',
    numberId: n.id,
    agencyId: n.agencyId,
    companyId: n.companyId,
    at: new Date().toISOString(),
    waMessageId,
    chatJid: '5511888887777@s.whatsapp.net',
    fromMe: false,
    kind: 'image',
    mimetype: 'image/jpeg',
    directPath: '/v/t62/old',
    mediaKey: 'a2V5',
    ...extra,
  };
  return job;
}

async function addJob(job: WaMediaFetch, attempts = 1) {
  const q = new Queue(waMediaQueueName(job.numberId), { connection: h.redis, prefix: h.prefix });
  queues.push(q);
  await q.add(job.type, job, {
    jobId: mediaJobId(job.numberId, job.waMessageId),
    attempts,
    backoff: { type: 'fixed', delay: 10 },
  });
}

const mediaUpdates = (waMessageId: string) =>
  h.publisher.updates.filter((u) => u.change === 'media' && u.waMessageId === waMessageId);

describe('S1: the gateway fetches a received file (criteria 2, 4, 6)', () => {
  it('downloads, stores under the received key with its type and reports stored', async () => {
    const calls: DownloadInput[] = [];
    const { n, store } = await setup(async (input) => {
      calls.push(input);
      return IMAGE;
    });
    const job = await storeInbound(n);
    await addJob(job);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    const key = receivedMediaKey(
      { agencyId: n.agencyId, companyId: n.companyId, numberId: n.id },
      job.waMessageId,
    );
    expect(key).toMatch(new RegExp(`^media/${n.agencyId}/${n.companyId}/${n.id}/in/[0-9a-f]{64}$`));
    expect(store.objects.get(key)).toEqual({ body: IMAGE, type: 'image/jpeg' });
    expect(calls).toEqual([{ kind: 'image', mediaKey: 'a2V5', directPath: '/v/t62/old' }]);
    expect(mediaUpdates(job.waMessageId)[0]).toMatchObject({
      media: { status: 'stored', key, size: IMAGE.length },
    });
  });

  it('never logs the media key or the download path (criterion 12)', async () => {
    const { n } = await setup(async () => IMAGE);
    const job = await storeInbound(n, { mediaKey: 'U0VDUkVUS0VZ', directPath: '/secret/path' });
    await addJob(job);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    const logs = h.logLines.join('\n');
    expect(logs).not.toContain('U0VDUkVUS0VZ');
    expect(logs).not.toContain('/secret/path');
  });

  it('a file announced above the cap is not downloaded: failed too_large (criterion 4)', async () => {
    let called = false;
    const { n } = await setup(
      async () => {
        called = true;
        return IMAGE;
      },
      { maxBytes: 10 },
    );
    const job = await storeInbound(n, { fileLength: 11 });
    await addJob(job);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    expect(called).toBe(false);
    expect(mediaUpdates(job.waMessageId)[0]?.media).toMatchObject({
      status: 'failed',
      reason: 'too_large',
    });
  });

  it('a download that passes the cap while reading fails too_large, without retrying', async () => {
    const { n } = await setup(
      async (_i, max) => readCapped(Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), max),
      {
        maxBytes: 10,
      },
    );
    const job = await storeInbound(n, { fileLength: undefined });
    await addJob(job, 3);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    expect(mediaUpdates(job.waMessageId)[0]?.media).toMatchObject({
      status: 'failed',
      reason: 'too_large',
    });
  });

  it('readCapped keeps a file of exactly the cap and refuses one byte more', async () => {
    await expect(readCapped(Readable.from([Buffer.alloc(10)]), 10)).resolves.toHaveLength(10);
    await expect(readCapped(Readable.from([Buffer.alloc(11)]), 10)).rejects.toBeInstanceOf(
      MediaTooLargeError,
    );
  });

  it('on 410 with the socket open asks for a re-upload once and downloads the new path (criterion 6)', async () => {
    const paths: string[] = [];
    const { n, sock } = await setup(async (input) => {
      paths.push(input.directPath);
      if (input.directPath === '/v/t62/old') throw new Boom('gone', { statusCode: 410 });
      return IMAGE;
    });
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    sock.reupload = '/v/t62/new';
    const job = await storeInbound(n);
    await addJob(job);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    expect(paths).toEqual(['/v/t62/old', '/v/t62/new']);
    expect(sock.reuploads).toHaveLength(1);
    expect(sock.reuploads[0]?.key).toMatchObject({ id: job.waMessageId, fromMe: false });
    expect(mediaUpdates(job.waMessageId)[0]?.media?.status).toBe('stored');
  });

  it('a re-upload that never answers is given up after its deadline: failed expired on the last attempt (break H1)', async () => {
    const { n, sock } = await setup(
      async () => {
        throw new Boom('gone', { statusCode: 404 });
      },
      { reuploadTimeoutMs: 100 },
    );
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    sock.reupload = 'hang';
    const first = await storeInbound(n);
    const second = await storeInbound(n);
    await addJob(first);
    await addJob(second);
    // the queue is not blocked: both end
    await waitFor(() => mediaUpdates(second.waMessageId).length === 1);
    expect(mediaUpdates(first.waMessageId)[0]?.media).toMatchObject({
      status: 'failed',
      reason: 'expired',
    });
  });

  it('an error before the last attempt is retried, then succeeds (criterion 6)', async () => {
    let n429 = 0;
    const { n } = await setup(async () => {
      if (n429++ === 0) throw new Error('network');
      return IMAGE;
    });
    const job = await storeInbound(n);
    await addJob(job, 3);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    expect(mediaUpdates(job.waMessageId)[0]?.media?.status).toBe('stored');
    expect(n429).toBe(2);
  });

  it('the last failed attempt reports download_error (criterion 6)', async () => {
    const { n } = await setup(async () => {
      throw new Error('network');
    });
    const job = await storeInbound(n);
    await addJob(job, 2);
    await waitFor(() => mediaUpdates(job.waMessageId).length === 1);
    expect(mediaUpdates(job.waMessageId)[0]?.media).toMatchObject({
      status: 'failed',
      reason: 'download_error',
    });
  });

  it('skips a fetch whose message was deleted or is no longer pending (criterion 24, break H3)', async () => {
    let calls = 0;
    const { n } = await setup(async () => {
      calls++;
      return IMAGE;
    });
    const deleted = await storeInbound(n);
    await withSystem(h.owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({ deletedAt: new Date() })
        .where(eq(schema.messages.waMessageId, deleted.waMessageId)),
    );
    await addJob(deleted);
    const later = await storeInbound(n);
    await addJob(later);
    await waitFor(() => mediaUpdates(later.waMessageId).length === 1);
    expect(mediaUpdates(deleted.waMessageId)).toHaveLength(0);
    expect(calls).toBe(1);
    const state = await mediaStateOf(h.app.db, {
      agencyId: n.agencyId,
      companyId: n.companyId,
      numberId: n.id,
      waMessageId: deleted.waMessageId,
    });
    expect(state).toEqual({ status: 'pending', deleted: true, requestedAt: null });
  });

  it('a job older than the last request of a person is left to the newer one (59: 5)', async () => {
    let calls = 0;
    const { n } = await setup(async () => {
      calls++;
      return IMAGE;
    });
    const old = await storeInbound(n);
    const [row] = await withSystem(h.owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, old.waMessageId)),
    );
    const payload = row?.payload as { media: object };
    const requestedAt = new Date(Date.parse(old.at) + 1000).toISOString();
    await withSystem(h.owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({ payload: { ...payload, media: { ...payload.media, requestedAt } } })
        .where(eq(schema.messages.waMessageId, old.waMessageId)),
    );
    await addJob(old);
    const other = await storeInbound(n);
    await addJob(other);
    await waitFor(() => mediaUpdates(other.waMessageId).length === 1);
    expect(mediaUpdates(old.waMessageId)).toHaveLength(0);
    expect(calls).toBe(1);
    expect(mediaUpdates(other.waMessageId)[0]?.media?.askedAt).toBe(other.at);
  });
});

describe('Limiter (criterion 2, break H5)', () => {
  it('runs at most max tasks at once across callers', async () => {
    const limiter = new Limiter(2);
    let running = 0;
    let peak = 0;
    const task = () =>
      limiter.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 20));
        running--;
      });
    await Promise.all([task(), task(), task(), task(), task()]);
    expect(peak).toBe(2);
    expect(limiter.active).toBe(0);
  });
});

describe('S3: sending a file (criterion 20)', () => {
  it('builds image, voice note and document content with the caption', () => {
    const base = {
      type: 'wa.message.send' as const,
      numberId: randomUUID(),
      agencyId: randomUUID(),
      companyId: randomUUID(),
      at: new Date().toISOString(),
      clientMessageId: randomUUID(),
      to: '5511888887777',
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    };
    const f = Buffer.from('x');
    expect(
      sendContent(
        { ...base, text: 'legenda', media: { key: 'k', kind: 'image', mimetype: 'image/png' } },
        f,
      ),
    ).toEqual({ image: f, mimetype: 'image/png', caption: 'legenda' });
    expect(
      sendContent(
        {
          ...base,
          media: {
            key: 'k',
            kind: 'audio',
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            seconds: 7,
          },
        },
        f,
      ),
    ).toEqual({ audio: f, mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 7 });
    expect(
      sendContent(
        {
          ...base,
          text: 'segue',
          media: { key: 'k', kind: 'document', mimetype: 'application/pdf', fileName: 'nota.pdf' },
        },
        f,
      ),
    ).toEqual({ document: f, mimetype: 'application/pdf', fileName: 'nota.pdf', caption: 'segue' });
    // 59-inbox-media-v2 criterion 10
    const video = {
      ...base,
      text: 'olha',
      media: { key: 'k', kind: 'video' as const, mimetype: 'video/mp4' },
    };
    expect(sendContent(video, f, Buffer.from('jpg'))).toEqual({
      video: f,
      mimetype: 'video/mp4',
      caption: 'olha',
      jpegThumbnail: Buffer.from('jpg').toString('base64'),
    });
    expect(sendContent(video, f)).toEqual({ video: f, mimetype: 'video/mp4', caption: 'olha' });
    expect(
      sendContent({ ...base, media: { key: 'k', kind: 'sticker', mimetype: 'image/webp' } }, f),
    ).toEqual({ sticker: f, mimetype: 'image/webp' });
  });

  it('sends a video with the thumbnail stored beside it, and reports a job it cannot read (59: 10, 20)', async () => {
    const { n, sock, store } = await setup(async () => IMAGE);
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    await store.put('media/v1', Buffer.from('mp4'), 'video/mp4');
    await store.put(videoThumbKey('media/v1'), Buffer.from('jpg'), 'image/jpeg');
    const ref = { numberId: n.id, agencyId: n.agencyId, companyId: n.companyId };
    const sent = await enqueueSend(
      h.redis,
      {
        ...ref,
        to: '5511888887777',
        media: { key: 'media/v1', kind: 'video', mimetype: 'video/mp4' },
      },
      { prefix: h.prefix },
    );
    const updatesOf = (id: string) => h.publisher.updates.filter((u) => u.clientMessageId === id);
    await waitFor(() => updatesOf(sent.clientMessageId).length === 1);
    expect(sock.sent[0]?.content).toMatchObject({
      video: Buffer.from('mp4'),
      jpegThumbnail: Buffer.from('jpg').toString('base64'),
    });
    // a job of a later version, with a kind this gateway does not know
    const later = { ...sent, clientMessageId: randomUUID(), media: { key: 'k', kind: 'hologram' } };
    const q = new Queue(waSendQueueName(n.id), { connection: h.redis, prefix: h.prefix });
    await q.add('wa.message.send', later);
    await waitFor(() => updatesOf(later.clientMessageId).length === 1);
    await q.close();
    expect(updatesOf(later.clientMessageId)[0]).toMatchObject({
      change: 'failed',
      reason: 'unsupported_message',
    });
    expect(sock.sent).toHaveLength(1);
  });

  it('sends the stored file, and fails media_missing when the object is gone', async () => {
    const { n, sock, store } = await setup(async () => IMAGE);
    sock.open();
    await waitFor(() => h.publisher.statusesOf(n.id).includes('connected'));
    await store.put('media/k1', IMAGE, 'image/jpeg');
    const ok = await enqueueSend(
      h.redis,
      {
        numberId: n.id,
        agencyId: n.agencyId,
        companyId: n.companyId,
        to: '5511888887777',
        text: 'foto',
        media: { key: 'media/k1', kind: 'image', mimetype: 'image/jpeg' },
      },
      { prefix: h.prefix },
    );
    const missing = await enqueueSend(
      h.redis,
      {
        numberId: n.id,
        agencyId: n.agencyId,
        companyId: n.companyId,
        to: '5511888887777',
        media: { key: 'media/nope', kind: 'document', mimetype: 'application/pdf' },
      },
      { prefix: h.prefix },
    );
    const updatesOf = (id: string) => h.publisher.updates.filter((u) => u.clientMessageId === id);
    await waitFor(() => updatesOf(missing.clientMessageId).length === 1);
    await waitFor(() => updatesOf(ok.clientMessageId).length === 1);
    expect(updatesOf(ok.clientMessageId)[0]?.change).toBe('sent');
    expect(updatesOf(missing.clientMessageId)[0]).toMatchObject({
      change: 'failed',
      reason: 'media_missing',
    });
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]?.content).toEqual({
      image: IMAGE,
      mimetype: 'image/jpeg',
      caption: 'foto',
    });
  });
});
