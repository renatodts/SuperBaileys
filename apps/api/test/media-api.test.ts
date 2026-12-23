import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  applyGroupUpdate,
  applyMediaResult,
  createDb,
  type DbHandle,
  hashPassword,
  ingestInbound,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  createS3,
  ensureBucket,
  receivedMediaKey,
  sentMediaKey,
  UPLOAD_MAX_BYTES,
  videoThumbKey,
  waMediaQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  ConversionError,
  createFfmpeg,
  isReadySticker,
  type MediaConverter,
} from '../src/ffmpeg.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const bucket = `media-test-${run}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const s3 = createS3({
  endpoint: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
  region: 'us-east-1',
  accessKey: process.env.TEST_S3_ACCESS_KEY ?? 'examples3accesskey',
  secretKey: process.env.TEST_S3_SECRET_KEY ?? 'examples3secretkey',
});
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = { agency: '', agency2: '', x: '', y: '', w: '', nx: '', ny: '', nw: '' };
const email = (n: string) => `${n}-${run}@x.com`;

/** The converter the tests drive; `real` uses the installed ffmpeg. */
const converter: MediaConverter & { mode: 'fake' | 'real' | 'fail' | 'short' } = {
  mode: 'fake',
  async toVoiceNote(input) {
    if (this.mode === 'fail') throw new ConversionError('failed');
    if (this.mode === 'real') return real.toVoiceNote(input);
    if (this.mode === 'short') return { data: Buffer.from('OggS-short'), seconds: 0.2 };
    return { data: Buffer.from(`OggS-${input.length}`), seconds: 7.4 };
  },
  async toMp4(input) {
    if (this.mode === 'fail') throw new ConversionError('failed');
    if (this.mode === 'real') return real.toMp4(input);
    return { data: Buffer.from(`mp4-${input.length}`) };
  },
  async toVideo(input) {
    if (this.mode === 'fail') throw new ConversionError('failed');
    if (this.mode === 'real') return real.toVideo(input);
    return { data: Buffer.from(`video-${input.length}`), thumb: Buffer.from('jpg') };
  },
  async toSticker(input) {
    if (this.mode === 'fail') throw new ConversionError('failed');
    if (this.mode === 'real') return real.toSticker(input);
    return { data: Buffer.from(`webp-${input.length}`) };
  },
};
const real = createFfmpeg({ timeoutMs: 20_000, concurrency: 2 });

beforeAll(async () => {
  await ensureBucket(s3, bucket);
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, a2] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'A', slug: `ma-${run}` },
        { name: 'B', slug: `mb-${run}` },
      ])
      .returning();
    if (!a || !a2) throw new Error('seed');
    const [x, y, w] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: a2.id, name: 'Loja' },
      ])
      .returning();
    if (!x || !y || !w) throw new Error('seed');
    const [ana, bruno, davi] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Davi'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !davi) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: davi.id, role: 'agent' },
    ]);
    const [nx, ny, nw] = await tx
      .insert(schema.waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'Balcão', status: 'connected' },
        { agencyId: a.id, companyId: y.id, label: 'Oficina' },
        { agencyId: a2.id, companyId: w.id, label: 'Loja' },
      ])
      .returning();
    Object.assign(id, {
      agency: a.id,
      agency2: a2.id,
      x: x.id,
      y: y.id,
      w: w.id,
      nx: nx?.id,
      ny: ny?.id,
      nw: nw?.id,
    });
  });
  app = buildApp({
    checks: {},
    inbox: { db: appDb.db, redis, queuePrefix: prefix, media: { s3, bucket, converter } },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});

// a failed test must not leave the next one on another converter mode
afterEach(() => {
  converter.mode = 'fake';
});

afterAll(async () => {
  await app.close();
  for (const n of [id.nx, id.ny, id.nw]) {
    const q = new Queue(waSendQueueName(n), { connection: redis, prefix });
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();
async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: CSRF,
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

let seq = 0;
/** A received message with a stored file, as the gateway and worker leave it. */
async function receivedFile(
  opts: {
    kind?: string;
    mimetype?: string;
    fileName?: string;
    body?: Buffer;
    numberId?: string;
    companyId?: string;
    agencyId?: string;
    store?: boolean;
  } = {},
) {
  seq++;
  const numberId = opts.numberId ?? id.nx;
  const companyId = opts.companyId ?? id.x;
  const agencyId = opts.agencyId ?? id.agency;
  const waMessageId = `MED-${run}-${seq}`;
  const body = opts.body ?? Buffer.from(`file-${seq}`);
  const changed = await ingestInbound(appDb.db, {
    agencyId,
    companyId,
    numberId,
    waMessageId,
    chatJid: `55119${String(seq).padStart(8, '0')}@s.whatsapp.net`,
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000),
    kind: opts.kind ?? 'image',
    media: {
      mimetype: opts.mimetype ?? 'image/jpeg',
      ...(opts.fileName ? { fileName: opts.fileName } : {}),
      directPath: '/v/p',
      mediaKey: 'a2V5',
    },
  });
  if (opts.store !== false) {
    const key = receivedMediaKey({ agencyId, companyId, numberId }, waMessageId);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: opts.mimetype ?? 'image/jpeg',
      }),
    );
    await applyMediaResult(appDb.db, {
      agencyId,
      companyId,
      numberId,
      waMessageId,
      status: 'stored',
      key,
      size: body.length,
    });
  }
  const [m] = await withSystem(owner.db, (tx) =>
    tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, waMessageId)),
  );
  return { messageId: m?.id as string, conversationId: changed?.conversationId as string, body };
}

const get = async (who: string, url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url, headers: { cookie: await login(who), ...headers } });

describe('S2: download safely (criteria 9-11, 13)', () => {
  it('serves a stored image inline with its length, no-store and safe headers', async () => {
    const f = await receivedFile();
    const res = await get('ana', `/messages/${f.messageId}/media`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload).toEqual(f.body);
    expect(res.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'content-length': String(f.body.length),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
    });
  });

  it('answers 404 to another company, another agency, a pending file, a text and a deleted file', async () => {
    const other = await receivedFile({ numberId: id.ny, companyId: id.y });
    const otherAgency = await receivedFile({
      numberId: id.nw,
      companyId: id.w,
      agencyId: id.agency2,
    });
    const pending = await receivedFile({ store: false });
    const deleted = await receivedFile();
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({ deletedAt: new Date() })
        .where(eq(schema.messages.id, deleted.messageId)),
    );
    for (const m of [other, otherAgency, pending, deleted]) {
      const res = await get('ana', `/messages/${m.messageId}/media`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'not_found' });
    }
    expect((await get('davi', `/messages/${other.messageId}/media`)).statusCode).toBe(200);
    const unauth = await app.inject({ method: 'GET', url: `/messages/${other.messageId}/media` });
    expect(unauth.statusCode).toBe(401);
  });

  it('serves anything outside the allow-list as an attachment (criterion 11)', async () => {
    const svg = await receivedFile({ mimetype: 'image/svg+xml', body: Buffer.from('<svg/>') });
    const html = await receivedFile({
      kind: 'document',
      mimetype: 'text/html',
      fileName: 'x.html',
      body: Buffer.from('<script>alert(1)</script>'),
    });
    const pdf = await receivedFile({
      kind: 'document',
      mimetype: 'application/pdf',
      fileName: 'nota fiscal.pdf',
    });
    const voice = await receivedFile({ kind: 'audio', mimetype: 'audio/ogg; codecs=opus' });
    const svgRes = await get('ana', `/messages/${svg.messageId}/media`);
    expect(svgRes.headers['content-type']).toBe('application/octet-stream');
    expect(svgRes.headers['content-disposition']).toBe("attachment; filename*=UTF-8''arquivo");
    const htmlRes = await get('ana', `/messages/${html.messageId}/media`);
    expect(htmlRes.headers['content-type']).toBe('application/octet-stream');
    expect(htmlRes.headers['content-disposition']).toBe("attachment; filename*=UTF-8''x.html");
    const pdfRes = await get('ana', `/messages/${pdf.messageId}/media`);
    expect(pdfRes.headers['content-disposition']).toBe(
      "attachment; filename*=UTF-8''nota%20fiscal.pdf",
    );
    const voiceRes = await get('ana', `/messages/${voice.messageId}/media`);
    expect(voiceRes.headers['content-type']).toBe('audio/ogg; codecs=opus');
    expect(voiceRes.headers['content-disposition']).toBe('inline');
  });

  it('answers a range with 206 and Content-Range, and an unsatisfiable one with 416 (criterion 13)', async () => {
    const f = await receivedFile({
      kind: 'audio',
      mimetype: 'audio/ogg',
      body: Buffer.from('0123456789'),
    });
    const part = await get('ana', `/messages/${f.messageId}/media`, { range: 'bytes=2-5' });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('2345');
    expect(part.headers['content-range']).toBe('bytes 2-5/10');
    expect(part.headers['content-length']).toBe('4');
    const bad = await get('ana', `/messages/${f.messageId}/media`, { range: 'bytes=50-60' });
    expect(bad.statusCode).toBe(416);
    expect(bad.json()).toEqual({ error: 'invalid_range' });
  });
});

const upload = async (
  who: string,
  conversationId: string,
  query: Record<string, string>,
  body: Buffer,
  contentType: string,
) =>
  app.inject({
    method: 'POST',
    url: `/conversations/${conversationId}/media?${new URLSearchParams(query)}`,
    headers: { cookie: await login(who), ...CSRF, 'content-type': contentType },
    payload: body,
  });

const sendJobs = async () => {
  const q = new Queue(waSendQueueName(id.nx), { connection: redis, prefix });
  const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
  await q.close();
  return jobs;
};

const object = async (key: string) => {
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return Buffer.from(
    await (res.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray(),
  );
};

describe('S3: send a file (criteria 15-18)', () => {
  it('stores an image under the sent key, a pending row with caption, queues it with media', async () => {
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const png = Buffer.from('png-bytes');
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'image', clientMessageId: cid, caption: 'olha', fileName: 'foto.png' },
      png,
      'image/png',
    );
    expect(res.statusCode).toBe(202);
    const item = res.json();
    expect(item).toMatchObject({
      kind: 'image',
      status: 'pending',
      caption: 'olha',
      media: { status: 'stored', mimetype: 'image/png', fileName: 'foto.png', size: png.length },
    });
    expect(item.media.url).toBe(`/api/messages/${item.id}/media`);
    const key = sentMediaKey({ agencyId: id.agency, companyId: id.x, numberId: id.nx }, cid);
    expect(await object(key)).toEqual(png);
    const job = (await sendJobs()).find((j) => j.id === cid);
    expect(job?.data).toMatchObject({
      text: 'olha',
      media: { key, kind: 'image', mimetype: 'image/png', fileName: 'foto.png' },
    });
    // the agent who sent it can open it
    expect((await get('ana', `/messages/${item.id}/media`)).rawPayload).toEqual(png);
    const [conv] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)),
    );
    expect(conv?.lastMessagePreview).toBe('[Imagem] olha');
  });

  it('a repeat of the same id stores nothing new and returns the same message (criterion 18)', async () => {
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const first = await upload(
      'ana',
      conversationId,
      { kind: 'document', clientMessageId: cid, fileName: 'a.pdf' },
      Buffer.from('A'),
      'application/pdf',
    );
    const again = await upload(
      'ana',
      conversationId,
      { kind: 'document', clientMessageId: cid, fileName: 'b.pdf' },
      Buffer.from('BBBB'),
      'application/pdf',
    );

    expect(again.statusCode).toBe(202);
    expect(again.json().id).toBe(first.json().id);
    expect(again.json().media.fileName).toBe('a.pdf');
    const key = sentMediaKey({ agencyId: id.agency, companyId: id.x, numberId: id.nx }, cid);
    expect(await object(key)).toEqual(Buffer.from('A'));
    expect((await sendJobs()).filter((j) => j.id === cid)).toHaveLength(1);
  });

  it('a text and a file never share an id: 409 duplicate_client_message_id (break H4)', async () => {
    const { conversationId } = await receivedFile();
    const cookie = await login('ana');
    const textId = randomUUID();
    const t = await app.inject({
      method: 'POST',
      url: `/conversations/${conversationId}/messages`,
      headers: { cookie, ...CSRF },
      payload: { text: 'oi', clientMessageId: textId },
    });
    expect(t.statusCode).toBe(202);
    const asFile = await upload(
      'ana',
      conversationId,
      { kind: 'image', clientMessageId: textId },
      Buffer.from('x'),
      'image/png',
    );
    expect(asFile.statusCode).toBe(409);
    expect(asFile.json().error).toBe('duplicate_client_message_id');
    const fileId = randomUUID();
    expect(
      (
        await upload(
          'ana',
          conversationId,
          { kind: 'image', clientMessageId: fileId },
          Buffer.from('x'),
          'image/png',
        )
      ).statusCode,
    ).toBe(202);
    const asText = await app.inject({
      method: 'POST',
      url: `/conversations/${conversationId}/messages`,
      headers: { cookie, ...CSRF },
      payload: { text: 'oi', clientMessageId: fileId },
    });
    expect(asText.statusCode).toBe(409);
    expect(asText.json().error).toBe('duplicate_client_message_id');
  });

  it('refuses another owner with 409 not_owner and stores nothing (criterion 17)', async () => {
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    expect(
      (
        await upload(
          'ana',
          conversationId,
          { kind: 'image', clientMessageId: randomUUID() },
          Buffer.from('x'),
          'image/png',
        )
      ).statusCode,
    ).toBe(202);
    const res = await upload(
      'bruno',
      conversationId,
      { kind: 'image', clientMessageId: cid },
      Buffer.from('x'),
      'image/png',
    );
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'not_owner', ownerName: 'Ana' });
    const key = sentMediaKey({ agencyId: id.agency, companyId: id.x, numberId: id.nx }, cid);
    await expect(object(key)).rejects.toBeDefined();
  });

  it('size and type rules (criterion 15)', async () => {
    const { conversationId } = await receivedFile();
    const ok = await upload(
      'ana',
      conversationId,
      { kind: 'document', clientMessageId: randomUUID() },
      Buffer.alloc(UPLOAD_MAX_BYTES),
      'application/zip',
    );
    expect(ok.statusCode).toBe(202);
    const big = await upload(
      'ana',
      conversationId,
      { kind: 'document', clientMessageId: randomUUID() },
      Buffer.alloc(UPLOAD_MAX_BYTES + 1),
      'application/zip',
    );
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: 'too_large' });
    const gif = await upload(
      'ana',
      conversationId,
      { kind: 'image', clientMessageId: randomUUID() },
      Buffer.from('g'),
      'image/gif',
    );
    expect(gif.statusCode).toBe(415);
    expect(gif.json()).toEqual({ error: 'unsupported_type' });
    const empty = await upload(
      'ana',
      conversationId,
      { kind: 'document', clientMessageId: randomUUID() },
      Buffer.alloc(0),
      'application/pdf',
    );
    expect(empty.statusCode).toBe(415);
    const notAudio = await upload(
      'ana',
      conversationId,
      { kind: 'audio', clientMessageId: randomUUID() },
      Buffer.from('x'),
      'video/mp4',
    );
    expect(notAudio.statusCode).toBe(415);
    const captionOnAudio = await upload(
      'ana',
      conversationId,
      { kind: 'audio', clientMessageId: randomUUID(), caption: 'x' },
      Buffer.from('x'),
      'audio/mpeg',
    );
    expect(captionOnAudio.statusCode).toBe(400);
  });

  it('without the csrf header answers 403 csrf', async () => {
    const { conversationId } = await receivedFile();
    const res = await app.inject({
      method: 'POST',
      url: `/conversations/${conversationId}/media?kind=image&clientMessageId=${randomUUID()}`,
      headers: { cookie: await login('ana'), 'content-type': 'image/png' },
      payload: Buffer.from('x'),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('S4/S5: voice notes and mp4 for Safari (criteria 19, 25, 26)', () => {
  it('a voice note is converted, stored as ogg/opus and queued with ptt and seconds', async () => {
    converter.mode = 'fake';
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'voice', clientMessageId: cid },
      Buffer.from('webm'),
      'audio/webm;codecs=opus',
    );
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({
      kind: 'audio',
      media: { mimetype: 'audio/ogg; codecs=opus', seconds: 7 },
    });
    const job = (await sendJobs()).find((j) => j.id === cid);
    expect(job?.data.media).toMatchObject({
      kind: 'audio',
      ptt: true,
      seconds: 7,
      mimetype: 'audio/ogg; codecs=opus',
    });
    const [conv] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, conversationId)),
    );
    expect(conv?.lastMessagePreview).toBe('[Áudio 0:07]');
  });

  it('a voice note shorter than half a second goes out as 1 s, never 0 s', async () => {
    converter.mode = 'short';
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'voice', clientMessageId: cid },
      Buffer.from('webm'),
      'audio/webm;codecs=opus',
    );
    converter.mode = 'fake';
    expect(res.statusCode).toBe(202);
    expect(res.json().media.seconds).toBe(1);
    const job = (await sendJobs()).find((j) => j.id === cid);
    expect(job?.data.media).toMatchObject({ ptt: true, seconds: 1 });
  });

  it('a conversion that fails answers 422 unsupported_audio and stores nothing', async () => {
    converter.mode = 'fail';
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'voice', clientMessageId: cid },
      Buffer.from('junk'),
      'audio/webm',
    );
    converter.mode = 'fake';
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: 'unsupported_audio' });
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.clientMessageId, cid)),
    );
    expect(rows).toHaveLength(0);
  });

  it('?as=mp4 converts a stored audio; not for an image', async () => {
    const voice = await receivedFile({ kind: 'audio', mimetype: 'audio/ogg; codecs=opus' });
    const res = await get('ana', `/messages/${voice.messageId}/media?as=mp4`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('audio/mp4');
    expect(res.headers['cache-control']).toBe('no-store');
    const img = await receivedFile();
    expect((await get('ana', `/messages/${img.messageId}/media?as=mp4`)).statusCode).toBe(422);
  });

  it('with the real ffmpeg: webm/opus becomes ogg/opus with its duration, and ogg becomes mp4', async () => {
    converter.mode = 'real';
    const webm = execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      'pipe:1',
    ]);
    const { conversationId } = await receivedFile();
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'voice', clientMessageId: randomUUID() },
      webm,
      'audio/webm;codecs=opus',
    );
    converter.mode = 'fake';
    expect(res.statusCode).toBe(202);
    expect(res.json().media.seconds).toBe(2);
    const key = sentMediaKey(
      { agencyId: id.agency, companyId: id.x, numberId: id.nx },
      res.json().id === undefined
        ? ''
        : ((
            await withSystem(owner.db, (tx) =>
              tx.select().from(schema.messages).where(eq(schema.messages.id, res.json().id)),
            )
          )[0]?.clientMessageId as string),
    );
    const ogg = await object(key);
    expect(ogg.subarray(0, 4).toString()).toBe('OggS');
    const mp4 = await real.toMp4(ogg);
    expect(mp4.data.subarray(4, 8).toString()).toBe('ftyp');
  });

  it('with the real ffmpeg: a recording whose timestamps jitter still becomes a valid Ogg/Opus stream', async () => {
    // Chrome's MediaRecorder rounds WebM timestamps to the millisecond; one block 3 ms late used to
    // shift every Ogg granule, so the first page could claim fewer samples than it holds (invalid
    // per RFC 7845, refused by WhatsApp on iPhone).
    const jittered = execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2.2',
      '-c:a',
      'libopus',
      '-bsf:a',
      'setts=ts=TS+if(eq(N\\,10)\\,3\\,0)',
      '-metadata:s:a',
      'language=eng',
      '-metadata',
      'title=gravação',
      '-f',
      'webm',
      'pipe:1',
    ]);
    const out = await real.toVoiceNote(jittered);
    const pages = oggPages(out.data);
    const audio = pages.slice(2);
    expect(audio.length).toBeGreaterThan(1);
    // every page's granule is exactly the samples of the packets completed so far (20 ms = 960 each)
    let packets = 0;
    for (const page of audio) {
      packets += page.packets;
      if (page.eos) break;
      expect(page.granule).toBe(packets * 960);
    }
    // no metadata copied from the recording (WhatsApp's own notes carry none)
    expect(out.data.includes(Buffer.from('language='))).toBe(false);
    expect(out.data.includes(Buffer.from('title='))).toBe(false);
  });

  it('kills a conversion past its time limit and refuses past the concurrency limit (criterion 26)', async () => {
    // a stand-in ffmpeg that never ends
    const dir = mkdtempSync(join(tmpdir(), 'sb-slow-'));
    const binary = join(dir, 'ffmpeg');
    writeFileSync(binary, '#!/bin/sh\nsleep 30\n');
    chmodSync(binary, 0o755);
    const slow = createFfmpeg({ timeoutMs: 300, concurrency: 1, binary });
    const started = Date.now();
    const a = slow.toVoiceNote(Buffer.from('x'));
    await expect(slow.toMp4(Buffer.from('x'))).rejects.toThrow('busy');
    await expect(a).rejects.toMatchObject({ reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5000);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('59-inbox-media-v2: video and stickers (criteria 7-9)', () => {
  /** A file made by the installed ffmpeg. */
  const make = (ext: string, ...args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-make-'));
    const out = join(dir, `out.${ext}`);
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, out]);
    const data = readFileSync(out);
    rmSync(dir, { recursive: true, force: true });
    return data;
  };
  const probe = (data: Buffer) => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-probe-'));
    const file = join(dir, 'f');
    writeFileSync(file, data);
    const out = execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,pix_fmt,width,height',
      '-of',
      'json',
      file,
    ]);
    rmSync(dir, { recursive: true, force: true });
    return (JSON.parse(out.toString()) as { streams: Record<string, unknown>[] }).streams;
  };
  const picture = (size: string) => ['-f', 'lavfi', '-i', `testsrc=d=1:s=${size}:r=10`];

  it('a video goes as mp4 with its caption, and its thumbnail is stored beside it', async () => {
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const res = await upload(
      'ana',
      conversationId,
      { kind: 'video', clientMessageId: cid, caption: 'olha', fileName: 'v.mov' },
      Buffer.from('mov'),
      'video/quicktime',
    );
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({
      kind: 'video',
      caption: 'olha',
      clientMessageId: cid,
      media: { status: 'stored', mimetype: 'video/mp4' },
    });
    const job = (await sendJobs()).find((j) => j.id === cid);
    expect(job?.data).toMatchObject({
      text: 'olha',
      media: { kind: 'video', mimetype: 'video/mp4' },
    });
    const key = sentMediaKey({ agencyId: id.agency, companyId: id.x, numberId: id.nx }, cid);
    expect((await object(videoThumbKey(key))).toString()).toBe('jpg');
  });

  it('a sticker goes as webp, takes no caption, and only from a picture', async () => {
    const { conversationId } = await receivedFile();
    const cid = randomUUID();
    const send = (q: Record<string, string>, type: string) =>
      upload('ana', conversationId, { kind: 'sticker', ...q }, Buffer.from('png'), type);
    const res = await send({ clientMessageId: cid }, 'image/png');
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ kind: 'sticker', media: { mimetype: 'image/webp' } });
    const job = (await sendJobs()).find((j) => j.id === cid);
    expect(job?.data.media).toMatchObject({ kind: 'sticker', mimetype: 'image/webp' });
    expect(
      (await send({ clientMessageId: randomUUID(), caption: 'x' }, 'image/png')).statusCode,
    ).toBe(400);
    expect((await send({ clientMessageId: randomUUID() }, 'image/gif')).statusCode).toBe(415);
  });

  it('what cannot be converted answers its own code and stores nothing (9)', async () => {
    const { conversationId } = await receivedFile();
    converter.mode = 'fail';
    for (const [kind, type, code] of [
      ['video', 'video/mp4', 'unsupported_video'],
      ['sticker', 'image/png', 'unsupported_sticker'],
    ] as const) {
      const cid = randomUUID();
      const res = await upload(
        'ana',
        conversationId,
        { kind, clientMessageId: cid },
        Buffer.from('junk'),
        type,
      );
      expect(res.statusCode).toBe(422);
      expect(res.json()).toEqual({ error: code });
      const rows = await withSystem(owner.db, (tx) =>
        tx.select().from(schema.messages).where(eq(schema.messages.clientMessageId, cid)),
      );
      expect(rows).toHaveLength(0);
    }
  });

  it('with the real ffmpeg: another codec becomes H.264 of at most 1280 px, even sides', async () => {
    const webm = make('webm', ...picture('1921x1081'), '-c:v', 'libvpx', '-deadline', 'realtime');
    const out = await real.toVideo(webm);
    const [v] = probe(out.data);
    expect(v).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', width: 1280, height: 720 });
    expect(out.data.subarray(4, 8).toString()).toBe('ftyp');
    expect(probe(out.thumb as Buffer)[0]).toMatchObject({ codec_name: 'mjpeg', width: 100 });
  });

  it('with the real ffmpeg: H.264 with AAC is only repackaged, at its own size', async () => {
    const mov = make(
      'mov',
      ...picture('1920x1080'),
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1',
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-c:a',
      'aac',
    );
    const streams = probe((await real.toVideo(mov)).data);
    expect(streams.find((x) => x.codec_type === 'video')).toMatchObject({ width: 1920 });
    expect(streams.find((x) => x.codec_type === 'audio')).toMatchObject({ codec_name: 'aac' });
  });

  it('with the real ffmpeg: H.264 inside an AVI is converted, so its frames play in order (7)', async () => {
    const h264 = ['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-bf', '2'];
    const avi = make('avi', ...picture('1600x900'), ...h264);
    // converted, not repackaged: only then the longer side comes down
    expect(probe((await real.toVideo(avi)).data)[0]).toMatchObject({ width: 1280 });
  });

  it('a webp header without a picture is not a ready sticker (9)', () => {
    const b = Buffer.alloc(200);
    b.write('RIFF', 0, 'latin1');
    b.writeUInt32LE(192, 4);
    b.write('WEBPVP8X', 8, 'latin1');
    b.writeUInt32LE(10, 16);
    b.writeUIntLE(511, 24, 3);
    b.writeUIntLE(511, 27, 3);
    expect(isReadySticker(b)).toBe(false);
  });

  it('with the real ffmpeg: a picture becomes a 512x512 sticker under 100 KB; one that fits is untouched', async () => {
    const noisy = make(
      'png',
      '-f',
      'lavfi',
      '-i',
      'nullsrc=s=900x500,geq=random(1)*255:128:128',
      '-frames:v',
      '1',
    );
    const { data } = await real.toSticker(noisy);
    expect(probe(data)[0]).toMatchObject({ codec_name: 'webp', width: 512, height: 512 });
    expect(data.length).toBeLessThanOrEqual(100 * 1024);
    expect(isReadySticker(data)).toBe(true);
    expect((await real.toSticker(data)).data).toBe(data);
    expect(isReadySticker(noisy)).toBe(false);
  });

  it('a playlist in disguise is refused, never followed', async () => {
    const list = Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/hostname\n#EXT-X-ENDLIST\n');
    await expect(real.toVideo(list)).rejects.toMatchObject({ reason: 'failed' });
    await expect(real.toSticker(list)).rejects.toMatchObject({ reason: 'failed' });
  });

  it('a second video waits its turn and then says busy; a voice note is never held (9)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-busy-'));
    const slowBinary = join(dir, 'ffprobe');
    writeFileSync(slowBinary, '#!/bin/sh\nsleep 30\n');
    chmodSync(slowBinary, 0o755);
    const slow = createFfmpeg({
      timeoutMs: 500,
      concurrency: 1,
      probeBinary: slowBinary,
      waitMs: 200,
    });
    const first = slow.toVideo(Buffer.from('x'));
    const second = slow.toVideo(Buffer.from('x'));
    // the voice place is free: it fails on its junk input, not as busy
    await expect(slow.toVoiceNote(Buffer.from('x'))).rejects.toMatchObject({ reason: 'failed' });
    await expect(second).rejects.toThrow('busy');
    await expect(first).rejects.toMatchObject({ reason: 'timeout' });
    rmSync(dir, { recursive: true, force: true });
  });
});

/** The pages of an Ogg stream: granule position, packets completed on the page, end-of-stream flag. */
function oggPages(b: Buffer): { granule: number; packets: number; eos: boolean }[] {
  const pages: { granule: number; packets: number; eos: boolean }[] = [];
  let o = 0;
  while (o + 27 <= b.length && b.subarray(o, o + 4).toString('latin1') === 'OggS') {
    const segments = b[o + 26] ?? 0;
    let size = 0;
    let packets = 0;
    for (let i = 0; i < segments; i++) {
      const lace = b[o + 27 + i] ?? 0;
      size += lace;
      if (lace < 255) packets++;
    }
    pages.push({
      granule: Number(b.readBigInt64LE(o + 6)),
      packets,
      eos: ((b[o + 5] ?? 0) & 4) !== 0,
    });
    o += 27 + segments + size;
  }
  return pages;
}

describe('24-wa-groups: group routes (criteria 13, 17, 20, 25, 30)', () => {
  const GROUP = '120363000000000055@g.us';
  const ANA_LID = '111111111111111@lid';
  const BIA_LID = '222222222222222@lid';
  const tenant = () => ({ agencyId: id.agency, companyId: id.x, numberId: id.nx });
  let gseq = 0;
  const groupIn = async (over: Record<string, unknown> = {}) => {
    gseq++;
    const waMessageId = `GRP-${run}-${gseq}`;
    const r = await ingestInbound(appDb.db, {
      ...tenant(),
      waMessageId,
      chatJid: GROUP,
      fromMe: false,
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: `oi ${gseq}`,
      sender: { jid: ANA_LID, pushName: 'Ana do grupo' },
      mentionsMe: true,
      ...over,
    });
    const [m] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.waMessageId, waMessageId)),
    );
    return { conversationId: r?.conversationId as string, messageId: m?.id as string };
  };
  const post = async (who: string, url: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url, headers: { cookie: await login(who), ...CSRF }, payload });

  it('the group panel: subject and participants; another company is 404', async () => {
    const { conversationId } = await groupIn();
    await applyGroupUpdate(appDb.db, {
      ...tenant(),
      at: new Date().toISOString(),
      kind: 'snapshot',
      groupJid: GROUP,
      subject: 'Clientes VIP',
      size: 2,
      selfAdmin: false,
      participants: [
        { jid: ANA_LID, admin: 'admin' },
        { jid: BIA_LID, admin: 'member' },
      ],
    });
    const res = await get('ana', `/conversations/${conversationId}/group`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ subject: 'Clientes VIP' });
    expect(JSON.stringify(res.json())).toContain('Ana do grupo');
    expect((await get('davi', `/conversations/${conversationId}/group`)).statusCode).toBe(404);
    const one = await receivedFile({ store: false });
    expect((await get('ana', `/conversations/${one.conversationId}/group`)).statusCode).toBe(404);
  });

  it('a reply with mentions and with everyone; mentions on a one-to-one chat are 400', async () => {
    const { conversationId } = await groupIn();
    const clientMessageId = randomUUID();
    const res = await post('ana', `/conversations/${conversationId}/messages`, {
      text: '@Ana olá',
      clientMessageId,
      mentions: [ANA_LID],
    });
    expect(res.statusCode).toBe(202);
    const job = (await sendJobs()).find((j) => j.data.clientMessageId === clientMessageId);
    expect(job?.data).toMatchObject({ to: GROUP, mentions: [ANA_LID] });
    const allId = randomUUID();
    expect(
      (
        await post('ana', `/conversations/${conversationId}/messages`, {
          text: '@todos aviso',
          clientMessageId: allId,
          mentionAll: true,
        })
      ).statusCode,
    ).toBe(202);
    const all = (await sendJobs()).find((j) => j.data.clientMessageId === allId);
    expect([...(all?.data.mentions ?? [])].sort()).toEqual([ANA_LID, BIA_LID]);
    const one = await receivedFile({ store: false });
    const bad = await post('ana', `/conversations/${one.conversationId}/messages`, {
      text: 'x',
      clientMessageId: randomUUID(),
      mentions: [ANA_LID],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'invalid_mentions' });
  });

  it('a file caption keeps its mentions (criterion 30)', async () => {
    const { conversationId } = await groupIn();
    const clientMessageId = randomUUID();
    const res = await upload(
      'ana',
      conversationId,
      {
        kind: 'image',
        clientMessageId,
        fileName: 'a.jpg',
        caption: '@Bia veja',
        mentions: BIA_LID,
      },
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
      'image/jpeg',
    );
    expect(res.statusCode).toBe(202);
    const job = (await sendJobs()).find((j) => j.data.clientMessageId === clientMessageId);
    expect(job?.data).toMatchObject({ to: GROUP, mentions: [BIA_LID] });
  });

  it('a group document waits for "Download": the fetch queues a job with the author, once (criterion 13)', async () => {
    const { messageId } = await groupIn({
      kind: 'document',
      text: undefined,
      media: {
        mimetype: 'application/pdf',
        fileName: 'a.pdf',
        directPath: '/g/p',
        mediaKey: 'a2V5',
        fileLength: 10,
      },
    });
    const q = new Queue(waMediaQueueName(id.nx), { connection: redis, prefix });
    const before = (await q.getJobs(['waiting', 'delayed', 'prioritized'])).length;
    expect((await post('davi', `/messages/${messageId}/media/fetch`)).statusCode).toBe(404);
    const res = await post('ana', `/messages/${messageId}/media/fetch`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'pending' });
    const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.length).toBe(before + 1);
    // asked by a person: it gives up in about two minutes (59-inbox-media-v2 criterion 6)
    expect(jobs.at(-1)?.opts).toMatchObject({ attempts: 3, backoff: { delay: 10_000 } });
    expect(jobs.find((j) => j.data.participant === ANA_LID)?.data).toMatchObject({
      chatJid: GROUP,
      directPath: '/g/p',
    });
    const again = await post('ana', `/messages/${messageId}/media/fetch`);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'not_on_demand' });
    await q.obliterate({ force: true });
    await q.close();
  });
});
