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
import { REALTIME_CHANNEL, STORE_CHECK_QUEUE, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import {
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  type SimOrder,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ORDER_EVENTS_PER_MINUTE } from '../src/order-routes.js';
import { inOneMinute } from './one-minute.js';

// 71-store-orders through the api, with the simulated store calling it over the network: signature, sizes,
// environment and answers (criteria 1-8), and the panel's routes (13, 15, 20-23).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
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
const logs: string[] = [];
const events: { kind: string; workspaceId: string; dealId?: string; contactId?: string }[] = [];
const id = { x: '', y: '', contact: '', number: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  sim = await startSimStore();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x, y] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Bakery' }, { name: 'Garage' }])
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
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: u.Bruno as string, role: 'admin' },
      { workspaceId: x.id, userId: u.Ana as string, role: 'agent' },
      { workspaceId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    const [c] = await tx
      .insert(schema.contacts)
      .values({
        workspaceId: x.id,
        name: 'Customer',
        phone: '5548999990000',
        jid: '5548999990000@s.whatsapp.net',
      })
      .returning();
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ workspaceId: x.id, label: 'N' })
      .returning();
    Object.assign(id, { x: x.id, y: y.id, contact: c?.id, number: n?.id });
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
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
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
  listener.disconnect();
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
    await tx.delete(schema.storeEvents);
    await tx
      .update(schema.stores)
      .set({ active: true, refusedAt: null, refusedCode: null, heardAt: null });
  });
  events.length = 0;
  logs.length = 0;
  const keys = await redis.keys('store:events:*');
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
  const secrets = { readKey: SIM_READ_KEY, receiveSecret: SIM_RECEIVE_SECRET };
  const made = await bruno('POST', '/stores', { workspaceId: id.x, baseUrl: sim.baseUrl, secrets });
  expect(made.status).toBe(201);
  expect((await bruno('POST', `/stores/${made.body.id}/active`, { active: true })).status).toBe(
    200,
  );
  return made.body.id;
}
const send = (data: unknown, o: Parameters<typeof sendOrder>[2] = {}, to = storeId) =>
  sendOrder(`${base}/stores/${to}/events`, data, o);
const stored = () => withSystem(owner.db, (tx) => tx.select().from(schema.storeOrders));
const refused = async () => {
  const bruno = await as('Bruno');
  return (await bruno('GET', `/stores?workspaceId=${id.x}`)).body.orders;
};
/** Realtime events arrive after the answer. */
const seen = (n: number) =>
  expect.poll(() => events.filter((e) => e.kind !== 'deal').length).toBe(n);

describe('the address the store calls', () => {
  it('stores an order once, and answers the same to a repeat (1, 5)', async () => {
    const o = sim.order({ status: 'paid', stage: 'paid' });
    const once = await Promise.all([send(o, { id: 'evt' }), send(o, { id: 'evt' })]);
    expect(once.map((r) => r.status)).toEqual([200, 200]);
    expect(once.map((r) => (r.body as { applied: boolean }).applied).sort()).toEqual([false, true]);
    expect(await send(sim.order({ number: o.number, stage: 'sent' }))).toEqual({
      status: 200,
      body: { applied: true },
    });
    expect(await send(o)).toEqual({ status: 200, body: { applied: false } });
    expect(await stored()).toMatchObject([{ number: o.number, version: 2 }]);
    // a new contact, and the two versions: ids only
    await seen(3);
    expect(events.filter((e) => e.kind === 'order')[0]).toEqual({
      companyId: id.x,
      agencyId: expect.any(String), // what v0.1.0 reads
      kind: 'order',
      contactId: expect.any(String),
    });
  });

  it('learns the domain it is called at from a signed message only (77 criterion 3)', async () => {
    const heard = async () =>
      (await withSystem(owner.db, (tx) => tx.select().from(schema.stores)))[0]?.panelHeard;
    const at = (host: string, proto = 'https') => ({
      headers: { 'x-forwarded-host': host, 'x-forwarded-proto': proto },
    });
    const other = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.workspaces).values({ name: 'Z', domain: 'z.example' }),
    );
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.workspaces).values({ name: 'S', domain: 's.example' }),
    );
    expect((await send({}, { ...at('evil.example'), secret: other })).status).toBe(401);
    await send(sim.order(), at('panel.example', 'http'));
    await send(sim.order(), at('localhost'));
    await send(sim.order(), at('z.example'));
    await send(sim.order(), at('s.example')); // another workspace (80)
    expect(await heard()).toBeNull();
    await send(sim.order(), at('panel.example'));
    expect(await heard()).toBe('https://panel.example');
    await send({ hello: 1 }, { ...at('other.example'), type: 'other.event' });
    expect(await heard()).toBe('https://other.example');
  });

  it('refuses a wrong, late or missing signature, and says so to the admin (1, 6)', async () => {
    const o = sim.order();
    const other = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
    for (const bad of [{ secret: other }, { at: new Date(Date.now() - 301_000) }]) {
      expect((await send(o, bad)).status).toBe(401);
    }
    const bare = await fetch(`${base}/stores/${storeId}/events`, { method: 'POST', body: '{}' });
    expect(bare.status).toBe(401);
    expect(await stored()).toEqual([]);
    expect(await refused()).toMatchObject({ receivedAt: null, refused: { code: 'bad_signature' } });
    await send(o);
    expect(await refused()).toMatchObject({ receivedAt: expect.any(String), refused: null });
  });

  it('answers by what is wrong, naming the field (2-4, 7)', async () => {
    const o = sim.order();
    const answers = [
      [await send({ ...o, version: '1' }), 400, { error: 'invalid_order', field: 'data.version' }],
      [await send({ ...o, test: false }), 400, { error: 'wrong_environment' }],
      [await send({ ...o, x: 'x'.repeat(70_000) }), 413, { error: 'too_large' }],
      [await send(o, {}, id.contact), 404, { error: 'not_found' }],
      [await send(o, {}, 'nope'), 404, { error: 'not_found' }],
      [await send({ hello: 1 }, { type: 'other.event' }), 200, { applied: false }],
      [
        await send({ ...o, customer: null, items: 5, tracking: { url: 'javascript:1' } }),
        200,
        { applied: true },
      ],
    ] as const;
    for (const [got, status, body] of answers) expect(got).toEqual({ status, body });
    expect(await stored()).toMatchObject([
      { contactId: null, data: { panelUrl: o.panelUrl, tracking: { url: null } } },
    ]);
  });

  it('writes each of them down once, by what became of it (73-store-check 11)', async () => {
    const o = sim.order();
    const eventsOf = async () => {
      const bruno = await as('Bruno');
      const r = await bruno('GET', `/store-events?workspaceId=${id.x}`);
      expect(r.status).toBe(200);
      return r.body.items as Record<string, unknown>[];
    };
    await send(o, { id: 'one' });
    await send(o, { id: 'one' });
    await send({ ...o, version: 'x' }, { id: 'two' });
    await send({ ...o, test: false }, { id: 'three' });
    for (let i = 0; i < 4; i++) await send(o, { at: new Date(0) });
    await send({ ...o, x: 'x'.repeat(70_000) });
    const list = await eventsOf();
    expect(list.map((e) => [e.type, e.result, e.code, e.field, e.number, e.count])).toEqual([
      ['message.refused', 'refused', 'too_large', null, null, 1],
      ['message.refused', 'refused', 'bad_signature', null, null, 4],
      ['order.changed', 'refused', 'wrong_environment', null, o.number, 1],
      ['order.changed', 'refused', 'invalid_order', 'data.version', null, 1],
      ['order.changed', 'done', null, null, o.number, 1],
    ]);
    expect(JSON.stringify(list)).not.toMatch(/Marina|5548988887777|marina@/);
    // only what the store signed moves a screen
    await expect.poll(() => events.filter((e) => e.kind === 'deal').length).toBe(2);
    const ana = await as('Ana');
    const yuri = await as('Yuri');
    expect((await ana('GET', `/store-events?workspaceId=${id.x}`)).status).toBe(403);
    expect((await yuri('GET', `/store-events?workspaceId=${id.x}`)).status).toBe(404);
    for (const q of ['', `workspaceId=${id.x}&limit=51`, `workspaceId=${id.x}&cursor=zz`]) {
      expect((await (await as('Bruno'))('GET', `/store-events?${q}`)).status).toBe(400);
    }
    const retry = await (await as('Bruno'))('POST', `/store-events/${list[0]?.id}/retry`);
    expect([retry.status, retry.body]).toEqual([409, { error: 'cannot_retry' }]);
  });

  it('takes an order corrected under the id of the one it refused, which the store repeats', async () => {
    const o = sim.order({ saleId: 'simulada-1', contactId: 'simulado-1' });
    const again = { id: 'same' };
    for (let i = 0; i < 2; i++) {
      expect((await send({ ...o, version: 'x' }, again)).status).toBe(400);
    }
    expect(await send(o, again)).toEqual({ status: 200, body: { applied: true } });
    const bruno = await as('Bruno');
    const list = (await bruno('GET', `/store-events?workspaceId=${id.x}`)).body.items;
    expect(list).toMatchObject([{ result: 'done', code: null, number: o.number, count: 3 }]);
    // ids that are not ours refuse nothing
    expect(await stored()).toMatchObject([{ number: o.number, saleId: 'simulada-1' }]);
  });

  it('reads the team again when the store says that it changed (122: 16)', async () => {
    const due = async () => {
      const [s] = await withSystem(owner.db, (tx) => tx.select().from(schema.stores));
      return (s?.teamDueAt.getTime() ?? 0) <= Date.now();
    };
    await withSystem(owner.db, (tx) =>
      tx.update(schema.stores).set({ teamDueAt: new Date(Date.now() + 3600_000) }),
    );
    const o = { type: 'team.changed' };
    const queue = new Queue(STORE_CHECK_QUEUE, { connection: redis, prefix: queuePrefix });
    await queue.drain();
    expect((await send({}, { ...o, at: new Date(0) })).status).toBe(401);
    expect(await due()).toBe(false);
    // what comes with it is not read, nor kept
    expect(await send({ email: 'bia@store.example' }, o)).toEqual({
      status: 200,
      body: { applied: true },
    });
    expect(await due()).toBe(true);
    const list = (await (await as('Bruno'))('GET', `/store-events?workspaceId=${id.x}`)).body.items;
    expect(list[0]).toMatchObject({ type: 'team.changed', result: 'done', code: null });
    expect(JSON.stringify(list)).not.toContain('bia@');
    // the sweep is asked for once, however many times the store says it before the reading
    await send({}, o);
    await expect.poll(() => queue.getWaitingCount()).toBe(1);
    await queue.close();
  });

  it('checks the orders when an admin asks, and only a store that is on (73-store-check 8)', async () => {
    const bruno = await as('Bruno');
    const ana = await as('Ana');
    const yuri = await as('Yuri');
    const path = `/stores/${storeId}/check`;
    expect((await ana('POST', path)).status).toBe(403);
    expect((await yuri('POST', path)).status).toBe(404);
    expect(await bruno('POST', path)).toEqual({ status: 200, body: { id: storeId } });
    const { check } = (await bruno('GET', `/stores?workspaceId=${id.x}`)).body;
    expect(check).toMatchObject({ at: null, running: true, code: null });
    await bruno('POST', `/stores/${storeId}/active`, { active: false });
    expect(await bruno('POST', path)).toEqual({ status: 409, body: { error: 'store_off' } });
  });

  it('asks the store to try later while it is off, only after a good signature (3)', async () => {
    const bruno = await as('Bruno');
    await bruno('POST', `/stores/${storeId}/active`, { active: false });
    const o = sim.order();
    expect(await send(o)).toEqual({ status: 503, body: { error: 'store_off' } });
    expect((await send(o, { at: new Date(0) })).status).toBe(401);
  });

  it('asks again when the contacts are held too long (8)', async () => {
    const o = sim.order();
    await withSystem(owner.db, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`contacts:${id.x}`}))`);
      expect(await send(o)).toEqual({ status: 503, body: { error: 'busy' } });
    });
    expect((await send(o)).status).toBe(200);
  }, 15_000);

  it('takes so many messages a minute (2)', () =>
    inOneMinute(async () => {
      const minute = Math.floor(Date.now() / 60_000);
      const [key] = await (async () => {
        await send({}, { secret: SIM_RECEIVE_SECRET });
        return redis.keys(`store:events:${storeId}*`);
      })();
      expect(key).toContain(String(minute).slice(0, 5));
      await redis.set(key as string, ORDER_EVENTS_PER_MINUTE, 'KEEPTTL');
      expect((await send(sim.order())).status).toBe(429);
    }));

  it('logs no message, header nor name (6)', async () => {
    const o = sim.order({ customer: { name: 'Zuleica', whatsapp: '5548977776666', email: null } });
    await send(o, { id: 'evt_secret_id' });
    await send({ ...o, version: 0 }, { id: 'evt_secret_id' });
    await send(o, { id: 'evt_secret_id', at: new Date(0) });
    const all = logs.join('');
    for (const word of ['Zuleica', '5548977776666', 'evt_secret_id', 'v1,', 'whsec_']) {
      expect(all).not.toContain(word);
    }
  });
});

describe('the panel', () => {
  it('reads the orders of a contact, a deal and the workspace, each member of their own (15-21)', async () => {
    const ana = await as('Ana');
    const yuri = await as('Yuri');
    const made = await ana('POST', '/deals', { contactId: id.contact, title: 'D' });
    const dealId = made.body.id as string;
    const o: SimOrder = sim.order({ status: 'paid', saleId: dealId, contactId: id.contact });
    await send(o);
    await send(sim.order({ customer: { name: 'Zé', whatsapp: null, email: null } }));
    for (const q of [`contactId=${id.contact}`, `dealId=${dealId}`]) {
      const r = await ana('GET', `/store-orders?${q}`);
      expect(r.body).toMatchObject({ total: 1, store: { name: 'Loja Simulada' }, unlinked: 1 });
      expect(r.body.items[0]).toMatchObject({ number: o.number, dealId, via: 'contact' });
      expect((await yuri('GET', `/store-orders?${q}`)).status).toBe(404);
    }
    const all = await ana('GET', `/store-orders?workspaceId=${id.x}`);
    expect(all.body.total).toBe(2);
    const loose = await ana('GET', `/store-orders?workspaceId=${id.x}&unlinked=1`);
    expect(loose.body.items).toMatchObject([{ contact: null, buyer: { name: 'Zé' } }]);
    expect((await yuri('GET', `/store-orders?workspaceId=${id.x}`)).status).toBe(404);
    // 88-chat-sales-panel 1
    const sales = `/contacts/${id.contact}/sales`;
    expect((await ana('GET', `${sales}?page=1`)).body).toMatchObject({ page: 1, pageSize: 20 });
    expect((await ana('GET', `${sales}?page=0`)).status).toBe(400);
    expect((await yuri('GET', sales)).status).toBe(404);
    expect((await app.inject({ method: 'GET', url: sales })).statusCode).toBe(401);
    expect((await ana('GET', '/store-orders')).status).toBe(400);

    // chosen by hand: both contacts hear of it (13)
    events.length = 0;
    const orderId = all.body.items.find((i: { number: number }) => i.number === o.number).id;
    const other = await ana('POST', '/contacts', {
      workspaceId: id.x,
      name: 'Bia',
      phone: '5548911112222',
    });
    const to = { contactId: other.body.id };
    expect((await yuri('PUT', `/store-orders/${orderId}/contact`, to)).status).toBe(404);
    expect((await ana('PUT', `/store-orders/${orderId}/contact`, to)).body).toEqual({
      id: orderId,
    });
    await expect
      .poll(() => events.filter((e) => e.kind === 'order').map((e) => e.contactId))
      .toEqual([other.body.id, id.contact]);
  });

  it('lists what the workspace sold, and one order (92-sales-tabs 1, 9)', async () => {
    const [ana, yuri] = [await as('Ana'), await as('Yuri')];
    const path = `/sales?workspaceId=${id.x}`;
    await send(sim.order({ status: 'paid', contactId: id.contact }));
    expect((await app.inject({ url: path })).statusCode).toBe(401);
    expect((await yuri('GET', path)).status).toBe(404);
    const { body } = await ana('GET', `${path}&state=paid&mine=0&page=1`);
    expect(body).toMatchObject({ page: 1, pageSize: 20, store: true });
    expect(body.counts.paid).toBe(body.total);
    for (const bad of ['state=x', 'page=0', 'mine=2', 'contact=1', 'payment=unpaid']) {
      expect((await ana('GET', `${path}&${bad}`)).status).toBe(400);
    }
    expect((await ana('GET', '/sales')).status).toBe(400);
    const all = await ana('GET', `/store-orders?workspaceId=${id.x}`);
    const order = all.body.items[0];
    expect((await ana('GET', `/store-orders/${order.id}`)).body).toEqual(order);
    expect((await yuri('GET', `/store-orders/${order.id}`)).status).toBe(404);
  });
});
