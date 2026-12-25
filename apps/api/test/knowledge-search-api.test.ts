import { randomBytes, randomUUID } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  withSystem,
} from '@superbaileys/db';
import { allowConnections, createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { KB_INDEX_QUEUE } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 132-knowledge-by-meaning criteria 6, 8: the routes of the choice, and the work they leave for the worker.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = { x: '', conn: '' };
let provider: FakeProvider;
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  provider = await startFakeProvider();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x, y] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Padaria' }, { name: 'Oficina' }])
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
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: ana.id, role: 'agent' },
      { workspaceId: x.id, userId: bia.id, role: 'admin' },
      { workspaceId: y.id, userId: caio.id, role: 'admin' },
    ]);
    const conn = randomUUID();
    await tx.insert(schema.aiConnections).values({
      id: conn,
      name: 'Fake',
      preset: 'custom',
      baseUrl: provider.url,
    });
    await allowConnections(tx);
    Object.assign(id, { x: x.id, conn });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      queuePrefix: prefix,
      ai: {
        cfg: {
          cipher: createSecretCipher('z'.repeat(40), 'ai_connections/v1'),
          privateHosts: ['127.0.0.1'],
        },
        client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher('z'.repeat(40), 'ai_settings/v1'),
      },
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await provider.close();
  const q = new Queue(KB_INDEX_QUEUE, { connection: redis, prefix });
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

describe('the search by meaning', () => {
  it('is tried, stored and left to the worker; a wrong model is told and not stored', async () => {
    const q = new Queue(KB_INDEX_QUEUE, { connection: redis, prefix });
    const url = `/workspaces/${id.x}/knowledge-search`;
    const body = { connectionId: id.conn, model: 'bge-m3' };
    const bia = api(await login('bia'));
    provider.on('/embeddings', { status: 404, json: { error: { message: 'no such model' } } });
    const wrong = await bia.put(url, body);
    expect([wrong.statusCode, wrong.json().error]).toEqual([400, 'ai_model_not_found']);
    expect((await bia.get(url)).json()).toMatchObject({ connectionId: null, documents: 0 });
    expect(await q.count()).toBe(0);

    provider.on('/embeddings', { json: { data: [{ index: 0, embedding: [0.1, 0.2] }] } });
    const saved = await bia.put(url, body);
    expect(saved.json()).toMatchObject({ connectionId: id.conn, model: 'bge-m3', error: null });
    expect(await q.count()).toBe(1);
    await bia.post('/kb/documents', { workspaceId: id.x, title: 'Trocas', content: 'Em 7 dias.' });
    expect(await q.count()).toBe(2);
    expect((await bia.get(url)).json()).toMatchObject({ documents: 1, ready: 0 });
    await q.close();

    expect((await api(await login('ana')).put(url, body)).statusCode).toBe(403);
    expect((await api(await login('caio')).get(url)).statusCode).toBe(404);
  });
});
