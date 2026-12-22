import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  STORE_CIPHER_INFO,
  schema,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  SIM_FEED_KEY,
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  startSimStore,
} from '@superbaileys/store/sim';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { FEED_READS_PER_MINUTE } from '../src/feed-routes.js';

// 72-store-contacts S4 through the api, with the simulated store reading over the network: who may read
// (16), what it answers (13, 15, 17, 18), and what the store page gets (12, 19).

// everything the api logs, as it was given to the logger
const logs = vi.hoisted((): string[] => []);
vi.mock('@superbaileys/config', async (original) => {
  const keep = (...line: unknown[]) => {
    logs.push(JSON.stringify(line));
  };
  const log = { trace: keep, debug: keep, info: keep, warn: keep, error: keep, fatal: keep };
  return {
    ...(await original<typeof import('@superbaileys/config')>()),
    createLogger: () => ({ ...log, child: () => log }),
  };
});

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const PASSWORD = 'correct horse battery';
const cipher = createSecretCipher('y'.repeat(40), STORE_CIPHER_INFO);
const queuePrefix = `test-${run}`;
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let sim: SimStore;
let base = '';
let storeId = '';
const id = { agency: '', x: '', y: '', contact: '', number: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  sim = await startSimStore();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx
      .insert(schema.agencies)
      .values({ name: 'Agency', slug: `a-${run}` })
      .returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Bakery' },
        { agencyId: a.id, name: 'Garage' },
      ])
      .returning();
    if (!x || !y) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Bruno', 'Ana', 'Yuri'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    const [c] = await tx
      .insert(schema.contacts)
      .values({
        agencyId: a.id,
        companyId: x.id,
        name: 'Customer',
        phone: '5548999990000',
        jid: '5548999990000@s.whatsapp.net',
      })
      .returning();
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'N' })
      .returning();
    Object.assign(id, { agency: a.id, x: x.id, y: y.id, contact: c?.id, number: n?.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      queuePrefix,
      store: {
        cipher,
        mode: 'test',
        simHosts: ['127.0.0.1'],
        timeoutMs: 400,
      },
    },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  storeId = await connect();
});

afterAll(async () => {
  await app.close();
  const left = await redis.keys(`${queuePrefix}:*`);
  if (left.length) await redis.del(...left);
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await sim.close();
});

beforeEach(async () => {
  sim.reset();
  await withSystem(owner.db, async (tx) => {
    await tx.delete(schema.storeOrders);
    await tx.delete(schema.deals);
    await tx.delete(schema.dealSales);
    await tx.delete(schema.storeContacts);
    await tx
      .update(schema.stores)
      .set({ active: true, sending: true, sendingSince: new Date(0), feedPosition: 0 });
  });
  logs.length = 0;
  const keys = await redis.keys('store:feed:*');
  if (keys.length) await redis.del(...keys);
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();
async function as(name: string) {
  let cookie = cookies.get(name) ?? '';
  if (!cookie) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-for': `10.9.8.${name.length}` },
      payload: { email: email(name.toLowerCase()), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0] as string;
    cookies.set(name, cookie);
  }
  return async (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url,
      headers: { cookie, ...CSRF },
      ...(method === 'GET' ? {} : { payload: (payload ?? {}) as object }),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };
}

async function connect(): Promise<string> {
  const bruno = await as('Bruno');
  const secrets = { readKey: SIM_READ_KEY, sendSecret: SIM_SEND_SECRET };
  const made = await bruno('POST', '/stores', { companyId: id.x, baseUrl: sim.baseUrl, secrets });
  expect(made.status).toBe(201);
  expect((await bruno('POST', `/stores/${made.body.id}/active`, { active: true })).status).toBe(
    200,
  );
  return made.body.id;
}

const read = async (o: { key?: string | null; after?: string; to?: string } = {}) => {
  const { key = SIM_FEED_KEY, after, to = storeId } = o;
  const res = await fetch(
    `${base}/stores/${to}/changes${after === undefined ? '' : `?after=${after}`}`,
    key === null ? {} : { headers: { authorization: `Bearer ${key}` } },
  );
  return {
    status: res.status,
    body: (await res.json()) as { changes?: unknown[]; next?: string; error?: string },
    cache: res.headers.get('cache-control'),
  };
};
const saveKey = async (feedKey: string) => {
  const bruno = await as('Bruno');
  expect((await bruno('PATCH', `/stores/${storeId}`, { secrets: { feedKey } })).status).toBe(200);
};
const setStore = (set: Partial<typeof schema.stores.$inferInsert>) =>
  withSystem(owner.db, (tx) => tx.update(schema.stores).set(set));
/** The contact buys two shirts. */
const buy = () =>
  withSystem(owner.db, async (tx) => {
    const of = { agencyId: id.agency, companyId: id.x };
    const [p] = await tx
      .insert(schema.pipelines)
      .values({ ...of, name: `P${Math.random()}` })
      .returning();
    const [s] = await tx
      .insert(schema.stages)
      .values({ ...of, pipelineId: p?.id as string, name: 'S', position: 0 })
      .returning();
    const [d] = await tx
      .insert(schema.deals)
      .values({
        ...of,
        contactId: id.contact,
        pipelineId: p?.id as string,
        stageId: s?.id as string,
        title: 'D',
        status: 'won',
        closedAt: new Date(),
      })
      .returning();
    const dealId = d?.id as string;
    await tx.insert(schema.dealItems).values({
      ...of,
      dealId,
      storeId,
      variantId: sim.state.products[0]?.variantId as string,
      name: 'Shirt',
      priceCents: 6500,
      quantity: 2,
      position: 0,
      pricedAt: new Date(),
    });
    return dealId;
  });

describe('GET /stores/:id/changes', () => {
  it('gives nothing until a key is saved, and then only to it (16)', async () => {
    await buy();
    expect(await read()).toMatchObject({ status: 401, body: { error: 'no_key' } });
    await saveKey(SIM_FEED_KEY);
    for (const key of [null, '', 'x', SIM_READ_KEY, `${SIM_FEED_KEY}x`]) {
      expect(await read({ key })).toEqual({
        status: 401,
        body: { error: 'bad_key' },
        cache: 'no-store',
      });
    }
    // who did not prove to be the store is counted, by reason (73-store-check 11)
    const strangers = await withSystem(owner.db, (tx) => tx.select().from(schema.storeEvents));
    expect(strangers.map((e) => [e.type, e.code])).toEqual(
      expect.arrayContaining([
        ['changes.refused', 'no_key'],
        ['changes.refused', 'bad_key'],
      ]),
    );
    const ok = await read();
    expect(ok).toMatchObject({ status: 200, cache: 'no-store' });
    expect(ok.body.changes).toHaveLength(2);
    // a session of the panel is no key
    const bruno = await as('Bruno');
    expect((await bruno('GET', `/stores/${storeId}/changes`)).status).toBe(401);
    expect((await read({ to: '6b1f0a52-0000-4000-8000-000000000000' })).status).toBe(404);
    expect((await read({ to: 'x' })).status).toBe(404);
  });

  it('logs the store and a code, never a key, a name or a phone (18)', async () => {
    await buy();
    await read({ key: 'wrong-key-of-somebody' });
    await read();
    const all = logs.join('');
    expect(all).toContain('bad_key');
    for (const secret of ['wrong-key-of-somebody', SIM_FEED_KEY, 'Customer', '554899']) {
      expect(all).not.toContain(secret);
    }
  });

  it('heals a store that heard nothing, and goes on from its point (20)', async () => {
    const dealId = await buy();
    const address = `${base}/stores/${storeId}/changes`;
    expect(await sim.readChanges(address, SIM_FEED_KEY)).toBe(2);
    expect(sim.contacts.get(id.contact)).toMatchObject({
      name: 'Customer',
      whatsapp: '5548999990000',
    });
    expect(sim.sales.get(dealId)).toMatchObject({ version: 1, lost: false });
    await withSystem(owner.db, (tx) =>
      tx.update(schema.deals).set({ status: 'lost' }).where(sql`id = ${dealId}`),
    );
    expect(await sim.readChanges(address, SIM_FEED_KEY)).toBe(1);
    expect(sim.sales.get(dealId)).toMatchObject({ version: 2, lost: true });
    expect(await sim.readChanges(address, SIM_FEED_KEY)).toBe(0);
  });

  it('answers each thing that is wrong with its code (15, 16, 17)', async () => {
    await buy();
    for (const after of ['x', '-1', '99999999999']) {
      expect(await read({ after })).toMatchObject({
        status: 400,
        body: { error: 'invalid_after' },
      });
    }
    expect((await read({ after: '1&after=2' })).status).toBe(400);
    await setStore({ sending: false });
    expect(await read({ after: '0' })).toMatchObject({
      status: 200,
      body: { changes: [], next: '0' },
    });
    await setStore({ active: false });
    expect(await read()).toMatchObject({ status: 503, body: { error: 'store_off' } });
    // this minute's count and the next one's, should it turn meanwhile
    const minute = Math.floor(Date.now() / 60_000);
    for (const m of [minute, minute + 1]) {
      await redis.set(`store:feed:${storeId}:${m}`, FEED_READS_PER_MINUTE, 'EX', 70);
    }
    expect(await read()).toMatchObject({ status: 429, body: { error: 'rate_limited' } });
  });

  it('is of an active company only (16)', async () => {
    await withSystem(owner.db, (tx) => tx.update(schema.companies).set({ status: 'archived' }));
    expect((await read()).status).toBe(404);
    await withSystem(owner.db, (tx) => tx.update(schema.companies).set({ status: 'active' }));
  });
});

describe('the store page (12, 19)', () => {
  it('gets the counts and when the changes were read, only for its admin', async () => {
    await buy();
    const bruno = await as('Bruno');
    await setStore({ feedReadAt: null });
    const before = await bruno('GET', `/stores?companyId=${id.x}`);
    expect(before.body.contacts).toEqual({
      told: 0,
      waiting: 1,
      givenUp: 0,
      refused: 0,
      refusedContacts: [],
      hold: null,
      readAt: null,
    });
    await read();
    const after = await bruno('GET', `/stores?companyId=${id.x}`);
    expect(after.body.contacts.readAt).not.toBeNull();
    // an agent of the company, and the admin of another one
    expect((await (await as('Ana'))('GET', `/stores?companyId=${id.x}`)).status).toBe(403);
    expect((await (await as('Yuri'))('GET', `/stores?companyId=${id.x}`)).status).toBe(404);
  });
});
