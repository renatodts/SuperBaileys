import { randomBytes } from 'node:crypto';
import {
  createDb,
  type DbHandle,
  hashPassword,
  ingestInbound,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  REALTIME_CHANNEL,
  SUBSCRIBER_REDIS,
  WA_HISTORY_KEYS,
  type WaHistoryFetch,
  waHistoryQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 26-history-sync criteria 14, 19, 20, 25: the history routes.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = { agency: '', x: '', y: '', nx: '', ny: '' };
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
        { agencyId: a.id, companyId: y.id, label: 'Oficina', status: 'disconnected' },
      ])
      .returning();
    Object.assign(id, { agency: a.id, x: x.id, y: y.id, nx: nx?.id, ny: ny?.id });
  });
  app = buildApp({ checks: {}, inbox: { db: appDb.db, redis, queuePrefix: prefix } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  for (const n of [id.nx, id.ny]) {
    const q = new Queue(waHistoryQueueName(n), { connection: redis, prefix });
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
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
    headers: { ...CSRF, 'x-forwarded-for': `10.2.0.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0] as string;
}
const api = (cookie: string) => ({
  get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
  post: (url: string, payload?: unknown) =>
    app.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
});

let seq = 0;
async function conversation(companyId = id.x, numberId = id.nx) {
  seq += 1;
  const r = await ingestInbound(appDb.db, {
    agencyId: id.agency,
    companyId,
    numberId,
    waMessageId: `HA-${run}-${seq}`,
    chatJid: `55119${String(seq).padStart(8, '0')}@s.whatsapp.net`,
    fromMe: false,
    timestamp: Math.floor(Date.now() / 1000) - 3600,
    kind: 'text',
    text: `oi ${seq}`,
  });
  return r?.conversationId as string;
}

async function jobs(numberId = id.nx): Promise<WaHistoryFetch[]> {
  const q = new Queue(waHistoryQueueName(numberId), { connection: redis, prefix });
  const list = await q.getJobs(['wait', 'prioritized', 'delayed', 'active']);
  await q.close();
  return list.map((j) => j.data as WaHistoryFetch);
}

describe('POST /conversations/:id/history (criteria 14, 19, 20)', () => {
  it('queues one attendant job, reports requested, and does not double it', async () => {
    const cid = await conversation();
    const ana = api(await login('ana'));
    const res = await ana.post(`/conversations/${cid}/history`);
    expect(res.statusCode).toBe(202);
    expect(res.json().history.state).toBe('requested');
    const again = await ana.post(`/conversations/${cid}/history`);
    expect(again.statusCode).toBe(202);
    const mine = (await jobs()).filter((j) => j.conversationId === cid);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.source).toBe('attendant');
    const detail = await ana.get(`/conversations/${cid}`);
    expect(detail.json().history.state).toBe('requested');
  });

  it('404 for a conversation of another company; 401 without a session', async () => {
    const cid = await conversation(id.y, id.ny);
    const ana = api(await login('ana'));
    expect((await ana.post(`/conversations/${cid}/history`)).statusCode).toBe(404);
    const anon = await app.inject({
      method: 'POST',
      url: `/conversations/${cid}/history`,
      headers: CSRF,
      payload: {},
    });
    expect(anon.statusCode).toBe(401);
  });

  it('409 history_exhausted when WhatsApp had nothing older', async () => {
    const cid = await conversation();
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.conversations)
        .set({ historyState: 'exhausted', historyAt: new Date() })
        .where(eq(schema.conversations.id, cid)),
    );
    const res = await api(await login('ana')).post(`/conversations/${cid}/history`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('history_exhausted');
  });
});

describe('POST /numbers/:id/history-sync (criteria 24, 25)', () => {
  it('a company admin queues admin jobs and writes the audit row', async () => {
    await conversation();
    const bia = api(await login('bia'));
    const res = await bia.post(`/numbers/${id.nx}/history-sync`, { days: 30, conversations: 20 });
    expect(res.statusCode).toBe(202);
    expect(res.json().queued).toBeGreaterThan(0);
    expect((await jobs()).some((j) => j.source === 'admin')).toBe(true);
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'number.history_sync')),
    );
    expect(rows[0]?.detail).toMatchObject({ days: 30, conversations: 20 });
  });

  it('403 for an agent, 400 for bad limits, 409 for a disconnected number, 404 for an invisible one', async () => {
    const ana = api(await login('ana'));
    expect(
      (await ana.post(`/numbers/${id.nx}/history-sync`, { days: 30, conversations: 5 })).statusCode,
    ).toBe(403);
    const bia = api(await login('bia'));
    expect(
      (await bia.post(`/numbers/${id.nx}/history-sync`, { days: 15, conversations: 5 })).statusCode,
    ).toBe(400);
    expect(
      (await bia.post(`/numbers/${id.nx}/history-sync`, { days: 30, conversations: 21 }))
        .statusCode,
    ).toBe(400);
    expect(
      (await bia.post(`/numbers/${id.ny}/history-sync`, { days: 30, conversations: 5 })).statusCode,
    ).toBe(404);
    const caio = api(await login('caio'));
    const off = await caio.post(`/numbers/${id.ny}/history-sync`, { days: 30, conversations: 5 });
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toBe('not_connected');
  });
});

// 28-history-progress criteria 4-7, 10, 11: the progress route and the `history` event.
describe('GET /numbers/history-progress', () => {
  it('401 without a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/numbers/history-progress' });
    expect(res.statusCode).toBe(401);
  });

  it('shows only visible numbers, counts a capped stale request as pending and a lost one as failed', async () => {
    const stale = await conversation();
    const lost = await conversation();
    const long = new Date(Date.now() - 90 * 60_000);
    await withSystem(owner.db, async (tx) => {
      await tx
        .update(schema.conversations)
        .set({ historyState: 'idle', historyAt: null })
        .where(eq(schema.conversations.waNumberId, id.nx));
      for (const c of [stale, lost]) {
        await tx
          .update(schema.conversations)
          .set({ historyState: 'requested', historyAt: long })
          .where(eq(schema.conversations.id, c));
      }
      await tx
        .update(schema.waNumbers)
        .set({ historyMessages: 1, historyConversations: 1 })
        .where(eq(schema.waNumbers.id, id.nx));
    });
    // the job of `stale` is still held by the gateway's pacing
    const q = new Queue(waHistoryQueueName(id.nx), { connection: redis, prefix });
    await q.obliterate({ force: true });
    await q.add('wa.history.fetch', {}, { jobId: `hist-${stale}`, delay: 600_000 });
    await q.close();
    const until = Date.now() + 600_000;
    await redis.set(
      WA_HISTORY_KEYS.wait(id.nx),
      JSON.stringify({ until, capped: true, cap: 20 }),
      'PX',
      600_000,
    );
    await redis.del(WA_HISTORY_KEYS.limits, WA_HISTORY_KEYS.requests(id.nx));
    await redis.zadd(
      WA_HISTORY_KEYS.requests(id.nx),
      Date.now() - 61 * 60_000,
      'old',
      Date.now() - 1000,
      'new',
    );

    const ana = api(await login('ana'));
    const res = await ana.get('/numbers/history-progress');
    expect(res.statusCode).toBe(200);
    const list = res.json() as { numberId: string }[];
    expect(list.map((r) => r.numberId)).toEqual([id.nx]);
    expect(list[0]).toMatchObject({
      state: 'waiting',
      pending: 1,
      failed: 1,
      messages: 1,
      conversations: 1,
      requestsUsed: 1,
      requestsPerHour: 40,
      adminPerHour: 20,
      waitCap: 20,
      nextWindowAt: new Date(until).toISOString(),
    });

    // the gateway's own limits win over the defaults (criterion 10)
    await redis.set(WA_HISTORY_KEYS.limits, JSON.stringify({ perHour: 10, intervalMs: 15_000 }));
    const again = (await ana.get('/numbers/history-progress')).json() as {
      requestsPerHour: number;
    }[];
    expect(again[0]?.requestsPerHour).toBe(10);
    await redis.del(
      WA_HISTORY_KEYS.limits,
      WA_HISTORY_KEYS.wait(id.nx),
      WA_HISTORY_KEYS.requests(id.nx),
    );
    const q2 = new Queue(waHistoryQueueName(id.nx), { connection: redis, prefix });
    await q2.obliterate({ force: true });
    await q2.close();
  });

  it('a request held over 24 h on a disconnected number reads paused while its job is queued (review F1)', async () => {
    const held = await conversation(id.y, id.ny);
    const forgotten = await conversation(id.y, id.ny);
    await withSystem(owner.db, async (tx) => {
      for (const c of [held, forgotten]) {
        await tx
          .update(schema.conversations)
          .set({ historyState: 'requested', historyAt: new Date(Date.now() - 25 * 3_600_000) })
          .where(eq(schema.conversations.id, c));
      }
    });
    const q = new Queue(waHistoryQueueName(id.ny), { connection: redis, prefix });
    await q.add('wa.history.fetch', {}, { jobId: `hist-${held}`, delay: 600_000 });
    await q.close();
    const caio = api(await login('caio'));
    const list = (await caio.get('/numbers/history-progress')).json() as Record<string, unknown>[];
    expect(list).toHaveLength(1);
    // the one with no job left is forgotten after 24 h: neither pending nor failed
    expect(list[0]).toMatchObject({ numberId: id.ny, state: 'paused', pending: 1, failed: 0 });
  });

  it('publishes a `history` event with ids only when a request is queued (criterion 7)', async () => {
    const sub = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
    const events: Record<string, unknown>[] = [];
    await sub.subscribe(REALTIME_CHANNEL);
    sub.on('message', (_c, raw) => events.push(JSON.parse(raw)));
    const cid = await conversation();
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.conversations)
        .set({ historyState: 'idle', historyAt: null })
        .where(eq(schema.conversations.id, cid)),
    );
    const res = await api(await login('ana')).post(`/conversations/${cid}/history`);
    expect(res.statusCode).toBe(202);
    await new Promise((r) => setTimeout(r, 200));
    expect(events).toContainEqual({
      agencyId: id.agency,
      companyId: id.x,
      kind: 'history',
      numberId: id.nx,
    });
    sub.disconnect();
  });
});
