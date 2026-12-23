import { randomBytes, randomUUID } from 'node:crypto';
import {
  createDb,
  type DbHandle,
  hashPassword,
  ingestInbound,
  schema,
  withSystem,
} from '@superbaileys/db';
import { allowConnections, createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { TRANSCRIBE_QUEUE, type TranscribeJob } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 27-audio-transcription criteria 1, 2, 23: the setting routes and "Transcribe".

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = { agency: '', x: '', y: '', nx: '', ny: '', conn: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agência', slug: `a-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
      ])
      .returning();
    if (!x || !y) throw new Error('seed');
    const [ana, bia, caio] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bia', 'Caio'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bia || !caio) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bia.id, role: 'admin' },
      { agencyId: a.id, companyId: y.id, userId: caio.id, role: 'admin' },
    ]);
    const [nx, ny] = await tx
      .insert(schema.waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'Balcão', status: 'connected' },
        { agencyId: a.id, companyId: y.id, label: 'Oficina', status: 'connected' },
      ])
      .returning();
    const conn = randomUUID();
    await tx.insert(schema.aiConnections).values({
      id: conn,
      agencyId: a.id,
      name: 'Groq',
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
    });
    await allowConnections(tx);
    Object.assign(id, { agency: a.id, x: x.id, y: y.id, nx: nx?.id, ny: ny?.id, conn });
  });
  app = buildApp({ checks: {}, inbox: { db: appDb.db, redis, queuePrefix: prefix } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  const q = new Queue(TRANSCRIBE_QUEUE, { connection: redis, prefix });
  await q.obliterate({ force: true }).catch(() => undefined);
  await q.close();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const CSRF = { 'x-sb-csrf': '1' };
async function login(name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.3.0.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0] as string;
}
const api = (cookie: string) => ({
  get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
  post: (url: string, payload?: unknown) =>
    app.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
  put: (url: string, payload?: unknown) =>
    app.inject({ method: 'PUT', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
});

let seq = 0;
/** A received audio whose file is stored. */
async function storedAudio(companyId = id.x, numberId = id.nx) {
  seq += 1;
  const waMessageId = `TA-${run}-${seq}`;
  await ingestInbound(appDb.db, {
    agencyId: id.agency,
    companyId,
    numberId,
    waMessageId,
    chatJid: `55119${String(seq).padStart(8, '0')}@s.whatsapp.net`,
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'audio',
    text: null,
    media: { mimetype: 'audio/ogg', seconds: 4, directPath: '/x', mediaKey: 'k' },
  } as never);
  const [m] = await withSystem(owner.db, (tx) =>
    tx
      .update(schema.messages)
      .set({
        payload: {
          media: { status: 'stored', key: `k-${seq}`, mimetype: 'audio/ogg', seconds: 4 },
        },
      })
      .where(eq(schema.messages.waMessageId, waMessageId))
      .returning(),
  );
  return m as typeof schema.messages.$inferSelect;
}

async function jobs(): Promise<TranscribeJob[]> {
  const q = new Queue(TRANSCRIBE_QUEUE, { connection: redis, prefix });
  const list = await q.getJobs(['wait', 'delayed', 'active']);
  await q.close();
  return list.map((j) => j.data as TranscribeJob);
}

describe('GET and PUT /companies/:id/transcription (criteria 1, 2)', () => {
  it('an admin reads and saves; an attendant gets 403; another company 404; no session 401', async () => {
    const bia = api(await login('bia'));
    const first = await bia.get(`/companies/${id.x}/transcription`);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ enabled: false, connectionId: null });
    const saved = await bia.put(`/companies/${id.x}/transcription`, {
      enabled: true,
      connectionId: id.conn,
      model: 'whisper-large-v3-turbo',
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ enabled: true, connectionId: id.conn, limitMinutes: 300 });
    const ana = api(await login('ana'));
    expect((await ana.get(`/companies/${id.x}/transcription`)).statusCode).toBe(403);
    expect((await bia.get(`/companies/${id.y}/transcription`)).statusCode).toBe(404);
    const anon = await app.inject({ method: 'GET', url: `/companies/${id.x}/transcription` });
    expect(anon.statusCode).toBe(401);
  });

  it('refuses a bad body, an empty model and an unknown connection', async () => {
    const bia = api(await login('bia'));
    expect(
      (await bia.put(`/companies/${id.x}/transcription`, { enabled: 'yes' })).json(),
    ).toMatchObject({
      error: 'invalid_request',
    });
    const empty = await bia.put(`/companies/${id.x}/transcription`, {
      enabled: true,
      connectionId: id.conn,
      model: '',
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toBe('model_required');
    const unknown = await bia.put(`/companies/${id.x}/transcription`, {
      enabled: true,
      connectionId: randomUUID(),
      model: 'm',
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe('connection_not_found');
  });
});

describe('POST /messages/:id/transcription (criterion 23)', () => {
  it('an attendant asks; it answers 202 with one job; again is 409 busy', async () => {
    const bia = api(await login('bia'));
    await bia.put(`/companies/${id.x}/transcription`, {
      enabled: true,
      connectionId: id.conn,
      model: 'whisper-large-v3-turbo',
    });
    const m = await storedAudio();
    const ana = api(await login('ana'));
    const res = await ana.post(`/messages/${m.id}/transcription`);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ transcript: { status: 'pending' } });
    expect((await jobs()).filter((j) => j.messageId === m.id)).toHaveLength(1);
    const again = await ana.post(`/messages/${m.id}/transcription`);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('transcript_busy');
    const page = await ana.get(`/conversations/${m.conversationId}/messages`);
    expect(page.json().items.at(-1)).toMatchObject({
      transcript: { status: 'pending' },
      canTranscribe: false,
    });
  });

  it('another company or a missing message is 404; off is 409; no session 401', async () => {
    const m = await storedAudio(id.y, id.ny);
    const ana = api(await login('ana'));
    expect((await ana.post(`/messages/${m.id}/transcription`)).statusCode).toBe(404);
    expect((await ana.post(`/messages/${randomUUID()}/transcription`)).statusCode).toBe(404);
    const caio = api(await login('caio'));
    const off = await caio.post(`/messages/${m.id}/transcription`);
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toBe('transcription_off');
    const anon = await app.inject({
      method: 'POST',
      url: `/messages/${m.id}/transcription`,
      headers: CSRF,
      payload: {},
    });
    expect(anon.statusCode).toBe(401);
  });
});
