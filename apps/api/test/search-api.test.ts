// 125-inbox-search through the api: who may search what, the body that carries the words, the index
// that is built after the start, and the stretch of a conversation around a message.

import { randomBytes } from 'node:crypto';
import {
  createDb,
  type DbHandle,
  ensureSearchIndex,
  hashPassword,
  ingestInbound,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { SUBSCRIBER_REDIS } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { RealtimeHub } from '../src/realtime.js';
import { keepSearchIndex } from '../src/search-index.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(4).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const subscriber = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
const PASSWORD = 'correct horse battery';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let cookie = '';
let mine = '';
let other = '';
let mineChat = '';

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const numbers = await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Bakery' }, { name: 'Garage' }])
      .returning();
    const [ana] = await tx
      .insert(schema.users)
      .values({
        name: 'Ana',
        email: `ana-${run}@x.com`,
        passwordHash: await hashPassword(PASSWORD),
      })
      .returning();
    if (!a || !b || !ana) throw new Error('seed');
    mine = a.id;
    other = b.id;
    await tx
      .insert(schema.workspaceMembers)
      .values({ workspaceId: a.id, userId: ana.id, role: 'agent' });
    return tx
      .insert(schema.waNumbers)
      .values([
        { workspaceId: a.id, label: 'A' },
        { workspaceId: b.id, label: 'B' },
      ])
      .returning();
  });
  for (const [i, n] of numbers.entries()) {
    const r = await ingestInbound(appDb.db, {
      workspaceId: n.workspaceId,
      numberId: n.id,
      waMessageId: `S-${run}-${i}`,
      chatJid: `551198765432${i}@s.whatsapp.net`,
      fromMe: false,
      pushName: 'Marina',
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: 'a blue candle',
    });
    if (n.workspaceId === mine) mineChat = r?.conversationId as string;
  }
  app = buildApp({
    checks: {},
    inbox: { db: appDb.db, redis, hub: new RealtimeHub(subscriber), queuePrefix: `test-${run}` },
  });
  await app.ready();
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'x-sb-csrf': '1' },
    payload: { email: `ana-${run}@x.com`, password: PASSWORD },
  });
  cookie = String(res.headers['set-cookie']).split(';')[0] as string;
});

afterAll(async () => {
  await app.close();
  subscriber.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const search = (kind: string, payload: object, as = cookie) =>
  app.inject({
    method: 'POST',
    url: `/search/${kind}`,
    headers: { 'x-sb-csrf': '1', ...(as ? { cookie: as } : {}) },
    payload,
  });

it('answers only a person signed in, with words, about workspaces they see (3, 12)', async () => {
  for (const kind of ['conversations', 'contacts', 'messages']) {
    expect((await search(kind, { q: 'marina' }, '')).statusCode).toBe(401);
    expect((await search(kind, { q: ' m ' })).statusCode).toBe(400);
    expect((await search(kind, { q: 'marina', more: 1 })).statusCode).toBe(400);
    expect((await search(kind, { q: 'marina', workspaceId: other })).statusCode).toBe(404);
  }
  const all = (await search('conversations', { q: 'marina' })).json();
  expect(all.items.map((c: { id: string }) => c.id)).toEqual([mineChat]);
  const picked = (await search('conversations', { q: 'marina', workspaceId: mine })).json();
  expect(picked.items).toHaveLength(1);
});

it('says the search of messages is being prepared until the index is there (23, 24)', async () => {
  const before = await search('messages', { q: 'candle' });
  expect([before.statusCode, before.json().error]).toEqual([503, 'search_preparing']);

  // a failure is tried again, and what is logged is its code
  const logger = { info: vi.fn(), warn: vi.fn() };
  let tries = 0;
  const build = async () => {
    tries += 1;
    if (tries === 1) throw Object.assign(new Error('secret words'), { code: '53100' });
    return ensureSearchIndex(tdb.ownerUrl);
  };
  await keepSearchIndex(build, logger as never, new AbortController().signal, [1]);
  expect(logger.warn.mock.calls).toEqual([[{ code: '53100' }, 'search index failed']]);
  expect(logger.info).toHaveBeenCalledOnce();

  const { items } = (await search('messages', { q: 'candle' })).json();
  expect(items).toHaveLength(1);
  const { message } = items[0];
  expect(message.excerpt).toEqual([
    { text: 'a blue ', hit: false },
    { text: 'candle', hit: true },
  ]);

  const ids = [message.id];
  expect((await search('messages/again', { q: 'candle', ids }, '')).statusCode).toBe(401);
  expect((await search('messages/again', { q: 'candle', ids })).json().items).toEqual(items);
  expect((await search('messages/again', { q: 'green', ids })).json().items).toEqual([]);

  const at = (part: string) =>
    app.inject({
      method: 'GET',
      url: `/conversations/${mineChat}/messages?${part}`,
      headers: { cookie },
    });
  const around = (await at(`around=${message.id}`)).json();
  expect([around.items.length, around.hasMore, around.hasNewer]).toEqual([1, false, false]);
  expect((await at(`around=${message.id}&before=${message.id}`)).statusCode).toBe(400);
});
