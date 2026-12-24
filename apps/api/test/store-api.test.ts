import { randomBytes, randomUUID } from 'node:crypto';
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
import { REALTIME_CHANNEL, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { SIM_READ_KEY, type SimStore, simProducts, startSimStore } from '@superbaileys/store/sim';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { STORE_SAVES_PER_MINUTE, STORE_TESTS_PER_MINUTE } from '../src/store-read.js';
import { inOneMinute } from './one-minute.js';

// 69-store-products through the api, against the simulated store: access and answers of the
// connection (criteria 2-11) and the products of a deal (criteria 12-21).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
const PASSWORD = 'correct horse battery';
const WHSEC = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let sim: SimStore;
const logs: string[] = [];
const events: { kind: string; companyId: string; dealId?: string }[] = [];
const id = { x: '', y: '', contact: '' };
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
      .values({ workspaceId: x.id, name: 'Customer' })
      .returning();
    Object.assign(id, { x: x.id, y: y.id, contact: c?.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      store: {
        cipher: createSecretCipher('y'.repeat(40), STORE_CIPHER_INFO),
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
  await app.ready();
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  listener.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await sim.close();
});
beforeEach(async () => {
  sim.reset();
  events.length = 0;
  const keys = await redis.keys(`store:*:${id.x}:*`);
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
      headers: { ...CSRF, 'x-forwarded-for': `10.9.7.${name.length}` },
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
    return { status: res.statusCode, body: res.json(), raw: res.body };
  };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(ok()).toBe(true);
};
const [shirtM, shirtG, , agenda] = simProducts() as [
  ReturnType<typeof simProducts>[number],
  ReturnType<typeof simProducts>[number],
  unknown,
  ReturnType<typeof simProducts>[number],
];

describe('the store of a workspace', () => {
  const secrets = { readKey: SIM_READ_KEY, sendSecret: WHSEC };
  let storeId = '';

  it('is saved by an admin, off, and shows no secret (2, 3, 10)', async () => {
    const bruno = await as('Bruno');
    expect((await bruno('GET', `/stores?workspaceId=${id.x}`)).body).toEqual({
      store: null,
      queue: null,
      contacts: null,
      mode: 'test',
      check: null,
      orders: null,
    });
    const made = await bruno('POST', '/stores', {
      workspaceId: id.x,
      baseUrl: `${sim.baseUrl}/`,
      secrets,
    });
    expect(made.status).toBe(201);
    storeId = made.body.id;
    expect(made.body).toMatchObject({ baseUrl: sim.baseUrl, active: false, check: null });
    const read = await bruno('GET', `/stores?workspaceId=${id.x}`);
    expect(read.body.store.secrets).toEqual({
      sendSecret: true,
      receiveSecret: false,
      readKey: true,
      feedKey: false,
    });
    expect(made.raw + read.raw).not.toMatch(/whsec_|simulated-store/);
    const twice = await bruno('POST', '/stores', {
      workspaceId: id.x,
      baseUrl: sim.baseUrl,
      secrets,
    });
    expect([twice.status, twice.body]).toEqual([409, { error: 'store_exists' }]);
    const wrong = await bruno('PATCH', `/stores/${storeId}`, { baseUrl: 'http://10.0.0.1' });
    expect([wrong.status, wrong.body]).toEqual([400, { error: 'invalid_store', field: 'baseUrl' }]);
  });

  it('is refused to an agent and unknown to another workspace (2)', async () => {
    const [ana, yuri] = [await as('Ana'), await as('Yuri')];
    expect((await ana('GET', `/stores?workspaceId=${id.x}`)).status).toBe(403);
    expect((await yuri('GET', `/stores?workspaceId=${id.x}`)).status).toBe(404);
    for (const path of ['test', 'active']) {
      const body = path === 'active' ? { active: true } : {};
      expect((await ana('POST', `/stores/${storeId}/${path}`, body)).status).toBe(403);
      expect((await yuri('POST', `/stores/${storeId}/${path}`, body)).status).toBe(404);
    }
    expect((await yuri('PATCH', `/stores/${storeId}`, { baseUrl: sim.baseUrl })).status).toBe(404);
    expect(sim.requests).toEqual([]);
  });

  it('says what the store answered, and keeps it (8, 9)', async () => {
    const bruno = await as('Bruno');
    const test = async () => (await bruno('POST', `/stores/${storeId}/test`)).body;
    expect(await test()).toMatchObject({
      ok: true,
      name: 'Loja Simulada',
      test: true,
      products: 5,
      view: { check: { code: null, name: 'Loja Simulada' } },
    });
    sim.state.fault = 401;
    expect(await test()).toMatchObject({ ok: false, code: 'unauthorized' });
    sim.state.fault = 'silent';
    expect(await test()).toMatchObject({ ok: false, code: 'timeout' });
    sim.reset();
    sim.state.info.test = false; // a live store, and this install is a test one
    expect(await test()).toMatchObject({ ok: false, code: 'other_environment' });
    const kept = await bruno('GET', `/stores?workspaceId=${id.x}`);
    expect(kept.body.store.check).toMatchObject({ code: 'other_environment', name: null });
  });

  it('turns on only after a good read, and off always (9, 10)', async () => {
    const bruno = await as('Bruno');
    const set = (active: boolean) => bruno('POST', `/stores/${storeId}/active`, { active });
    sim.state.info.test = false;
    const refused = await set(true);
    expect([refused.status, refused.body]).toEqual([
      409,
      { error: 'store_check_failed', code: 'other_environment' },
    ]);
    sim.reset();
    expect((await set(true)).body).toMatchObject({ active: true, check: { code: null } });
    await until(() => events.some((e) => e.kind === 'deal' && e.companyId === id.x));
    sim.state.fault = 500;
    expect((await set(false)).body).toMatchObject({ active: false });
    sim.reset();
    expect((await set(true)).body.active).toBe(true);
  });

  it('says who its people are, by e-mail and by hand, to an admin alone (122: 4, 7, 10)', async () => {
    const [bruno, ana, yuri] = [await as('Bruno'), await as('Ana'), await as('Yuri')];
    const list = `/store-people?workspaceId=${id.x}`;
    const put = { personId: 'user_2', userId: null };
    for (const [who, status] of [
      [ana, 403],
      [yuri, 404],
    ] as const) {
      expect((await who('GET', list)).status).toBe(status);
      expect((await who('PUT', `/stores/${storeId}/people`, put)).status).toBe(status);
      expect((await who('POST', `/stores/${storeId}/people/read`)).status).toBe(status);
    }
    // a store without the list: nothing changes and nothing fails
    sim.state.team = null;
    const read = async () => (await bruno('POST', `/stores/${storeId}/people/read`)).body;
    expect(await read()).toEqual({ read: false });
    expect((await bruno('POST', `/stores/${storeId}/test`)).body.ok).toBe(true);
    sim.reset();
    sim.state.team = [
      { id: 'user_1', name: 'Bia', email: email('ana').toUpperCase(), active: true },
      { id: 'user_2', name: 'Caio', email: 'caio@loja.example.com', active: true },
    ];
    expect((await bruno('POST', `/stores/${storeId}/active`, { active: true })).status).toBe(200);
    const people = async () => (await bruno('GET', list)).body.people;
    expect(await people()).toMatchObject([
      { id: 'user_2', state: 'waiting' },
      { id: 'user_1', state: 'linked', user: { name: 'Ana' } },
    ]);
    // the same id twice is a broken list, and a fault says nothing of anybody
    sim.state.team = [...sim.state.team, ...sim.state.team];
    expect(await read()).toEqual({ read: false });
    sim.state.fault = 503;
    expect(await read()).toEqual({ read: false });
    expect(await people()).toHaveLength(2);
    expect((await bruno('PUT', `/stores/${storeId}/people`, put)).body).toEqual({ sales: 0 });
    expect(await people()).toMatchObject([{ state: 'linked' }, { state: 'nobody' }]);
    expect(logs.join('')).not.toContain('caio@loja.example.com');
  });

  it('tests at most 20 times a minute (8)', () =>
    inOneMinute(async () => {
      const bruno = await as('Bruno');
      const all = await Promise.all(
        Array.from({ length: STORE_TESTS_PER_MINUTE + 1 }, () =>
          bruno('POST', `/stores/${storeId}/test`),
        ),
      );
      const refused = all.filter((r) => r.status === 429);
      expect(refused.length).toBeGreaterThan(0);
      expect(refused[0]?.body).toEqual({ error: 'store_rate_limited' });
    }));

  // 84-new-deal-form criteria 1 to 7
  describe('the form of a new deal', () => {
    const at = () => ({ contactId: id.contact, title: 'Order' });
    const shirt = (quantity = 1) => ({
      variantId: shirtM.variantId,
      quantity,
      seenPriceCents: shirtM.priceCents,
    });

    it('says what it shows without reading the store, and lists the products (1, 2)', async () => {
      const bruno = await as('Bruno');
      const field = { workspaceId: id.x, key: 'size', label: 'Size', type: 'text' };
      const made = await bruno('POST', '/deal-fields', { ...field, showOnCreate: false });
      expect(made.body.showOnCreate).toBe(false);
      sim.requests.length = 0;
      const ana = await as('Ana');
      const form = () => ana('GET', `/workspaces/${id.x}/deal-form`);
      expect((await form()).body).toMatchObject({ store: { name: 'Loja Simulada' }, fields: [] });
      await bruno('PATCH', `/deal-fields/${made.body.id}`, { showOnCreate: true });
      expect((await form()).body.fields).toMatchObject([{ key: 'size' }]);
      expect(sim.requests).toEqual([]);
      // a contact's field has no such mark (14)
      const contact = await bruno('POST', '/custom-fields', { ...field, showOnCreate: true });
      expect(contact.status).toBe(400);

      const list = await ana('GET', `/workspaces/${id.x}/store-products`);
      expect(list.body.products).toHaveLength(5);
      expect(Object.keys(list.body).sort()).toEqual([
        'can',
        'limits',
        'products',
        'readAt',
        'store',
      ]);
      expect(list.body.can).toEqual((await form()).body.can);
      const yuri = await as('Yuri');
      for (const path of ['deal-form', 'store-products']) {
        expect((await yuri('GET', `/workspaces/${id.x}/${path}`)).status).toBe(404);
      }
      expect((await yuri('GET', `/workspaces/${id.y}/store-products`)).body).toEqual({
        error: 'store_off',
      });
    });

    it('gives the photos from a copy that the picker renews, and none without a store (120: 4)', async () => {
      const ana = await as('Ana');
      const photos = async () =>
        (await ana('GET', `/workspaces/${id.x}/product-photos`)).body.photos;
      await ana('GET', `/workspaces/${id.x}/store-products`);
      sim.requests.length = 0;
      const got = await photos();
      expect(got).toHaveLength(5);
      expect(got[0]).toEqual({
        variantId: shirtM.variantId,
        name: shirtM.name,
        variant: shirtM.variant,
        url: shirtM.imageUrl,
      });
      // one without a photo comes too: its namesake's must not be shown for it
      expect(got.filter((p: { url: string | null }) => p.url === null)).toHaveLength(2);
      expect(sim.requests).toEqual([]);

      const forget = async () => redis.del(...(await redis.keys('store:photos:*')));
      await forget();
      expect(await photos()).toEqual(got);
      await forget();
      sim.state.fault = 503;
      expect(await photos()).toEqual([]);
      // a slow failure never replaces what a picker read meanwhile
      await forget();
      sim.requests.length = 0;
      sim.state.fault = 'silent';
      const slow = photos();
      await expect.poll(() => sim.requests.length).toBeGreaterThan(0);
      sim.state.fault = 'none';
      await ana('GET', `/workspaces/${id.x}/store-products`);
      expect(await slow).toEqual([]);
      expect(await photos()).toEqual(got);
      await forget();

      const yuri = await as('Yuri');
      expect((await yuri('GET', `/workspaces/${id.x}/product-photos`)).status).toBe(404);
      expect((await yuri('GET', `/workspaces/${id.y}/product-photos`)).body).toEqual({
        photos: [],
      });
    });

    it('creates it whole, once, with the store read for the save (3, 4, 6, 7)', async () => {
      const ana = await as('Ana');
      const body = {
        ...at(),
        requestId: randomUUID(),
        items: [shirt(2)],
        terms: { discountCents: 0, shippingCents: 1500, receivedCents: null },
        fields: { size: 'G' },
        won: true,
      };
      sim.state.fault = 503;
      const down = await ana('POST', '/deals', body);
      expect([down.status, down.body]).toEqual([503, { error: 'store_unavailable', code: 'busy' }]);
      sim.reset();
      const stale = { ...body, items: [{ ...shirt(), seenPriceCents: 1 }] };
      expect((await ana('POST', '/deals', stale)).body).toMatchObject({ reason: 'price_changed' });
      const made = await ana('POST', '/deals', body);
      expect(made.status).toBe(201);
      await until(() => events.some((e) => e.dealId === made.body.id));
      expect((await ana('GET', `/deals/${made.body.id}`)).body).toMatchObject({
        status: 'won',
        valueCents: 14_500,
        fields: { size: 'G' },
      });
      sim.requests.length = 0;
      const again = await ana('POST', '/deals', body);
      expect([again.status, again.body]).toEqual([409, { error: 'deal_exists', id: made.body.id }]);
      expect(sim.requests).toEqual([]);
      expect((await (await as('Yuri'))('POST', '/deals', body)).status).toBe(404);
      expect((await ana('POST', '/deals', { ...body, priceCents: 1 })).status).toBe(400);
    });

    it('needs no store without products (3)', async () => {
      const ana = await as('Ana');
      sim.state.fault = 503;
      sim.requests.length = 0;
      expect((await ana('POST', '/deals', { ...at(), valueCents: 500 })).status).toBe(201);
      expect(sim.requests).toEqual([]);
    });
  });

  describe('its products on a deal', () => {
    let dealId = '';
    beforeEach(async () => {
      const ana = await as('Ana');
      const made = await ana('POST', '/deals', { contactId: id.contact, title: 'Sale' });
      dealId = made.body.id;
      events.length = 0;
    });
    const put = async (body: unknown, who = 'Ana') =>
      (await as(who))('PUT', `/deals/${dealId}/items`, body);
    const one = (quantity: number, seenPriceCents = shirtM.priceCents) => ({
      variantId: shirtM.variantId,
      quantity,
      seenPriceCents,
    });

    it('lists them with the price of now to any member (12, 13)', async () => {
      const ana = await as('Ana');
      const list = await ana('GET', `/deals/${dealId}/store-products`);
      expect(list.body).toMatchObject({
        store: { name: 'Loja Simulada' },
        limits: { maxItems: 20 },
      });
      expect(list.body.products).toHaveLength(5);
      expect((await (await as('Yuri'))('GET', `/deals/${dealId}/store-products`)).status).toBe(404);
      sim.state.fault = 503;
      const down = await ana('GET', `/deals/${dealId}/store-products`);
      expect([down.status, down.body]).toEqual([503, { error: 'store_unavailable', code: 'busy' }]);
      // the deal itself never waits for the store (20)
      expect((await ana('GET', `/deals/${dealId}`)).status).toBe(200);
    });

    it('saves them with the price of the store, never one typed (14, 17, 18, 19)', async () => {
      const ana = await as('Ana');
      const typed = await put({ base: [], items: [{ ...one(1), priceCents: 1 }] });
      expect(typed.status).toBe(400);
      const stale = await put({ base: [], items: [one(2, 1)] });
      expect([stale.status, stale.body]).toEqual([
        422,
        { error: 'invalid_items', reason: 'price_changed', name: 'Camiseta básica (M)' },
      ]);
      expect((await put({ base: [], items: [one(2)] })).body).toEqual({ id: dealId });
      await until(() => events.some((e) => e.dealId === dealId));
      const d = await ana('GET', `/deals/${dealId}`);
      expect(d.body).toMatchObject({
        valueCents: 13_000,
        products: { store: { name: 'Loja Simulada' }, items: [{ quantity: 2, priceCents: 6500 }] },
      });
      const value = await ana('PATCH', `/deals/${dealId}`, { valueCents: 10 });
      expect([value.status, value.body]).toEqual([409, { error: 'value_from_products' }]);
      // a second screen that still shows no products
      expect((await put({ base: [], items: [] })).body).toEqual({ error: 'items_changed' });
      expect((await put({ base: [], items: [] }, 'Yuri')).status).toBe(404);
    });

    it('needs the store only for what is added (15, 17)', async () => {
      await put({ base: [], items: [one(2)] });
      const base = [{ variantId: shirtM.variantId, quantity: 2, priceCents: 6500 }];
      sim.state.fault = 500;
      sim.requests.length = 0;
      const more = await put({ base, items: [one(3)] });
      expect([more.status, more.body]).toEqual([503, { error: 'store_unavailable', code: 'busy' }]);
      sim.requests.length = 0;
      expect(
        (await put({ base, items: [{ variantId: shirtM.variantId, quantity: 1 }] })).status,
      ).toBe(200);
      expect(sim.requests).toEqual([]);
      sim.reset();
      const base1 = [{ ...base[0], quantity: 1 }];
      const refused = async (v: { variantId: string; priceCents: number }, quantity: number) =>
        (
          await put({
            base: base1,
            items: [
              { variantId: shirtM.variantId, quantity: 1 },
              { variantId: v.variantId, quantity, seenPriceCents: v.priceCents },
            ],
          })
        ).body;
      expect(await refused(agenda, 1)).toMatchObject({ reason: 'sold_out' });
      expect(await refused(shirtG, 3)).toMatchObject({ reason: 'short_stock', max: 2 });
      expect(await refused(shirtG, 11)).toMatchObject({ reason: 'too_many_units', max: 10 });
    });

    it('counts saves apart from the reads that only show (21)', async () => {
      const ana = await as('Ana');
      const minute = Math.floor(Date.now() / 60_000);
      for (const m of [minute, minute + 1]) {
        await redis.set(`store:save:${id.x}:${m}`, STORE_SAVES_PER_MINUTE, 'EX', 100);
      }
      const save = await put({ base: [], items: [one(1)] });
      expect([save.status, save.body]).toEqual([429, { error: 'store_rate_limited' }]);
      expect((await ana('GET', `/deals/${dealId}/store-products`)).status).toBe(200);
    });

    it('needs the store on (12)', async () => {
      const bruno = await as('Bruno');
      await bruno('POST', `/stores/${storeId}/active`, { active: false });
      const list = await bruno('GET', `/deals/${dealId}/store-products`);
      expect([list.status, list.body]).toEqual([409, { error: 'store_off' }]);
      expect((await put({ base: [], items: [one(1)] })).body).toEqual({ error: 'store_off' });
    });
  });

  it('left no secret in the history or the logs (3, 7)', async () => {
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.workspaceId, id.x)),
    );
    expect(rows.some((r) => r.action === 'store.create')).toBe(true);
    expect(JSON.stringify(rows) + logs.join('')).not.toMatch(/whsec_|simulated-store/);
  });
});
