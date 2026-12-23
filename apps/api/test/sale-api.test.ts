import { randomBytes } from 'node:crypto';
import {
  applySaleAnswer,
  claimSale,
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  STORE_CIPHER_INFO,
  schema,
  storeForSweep,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { REALTIME_CHANNEL, STORE_SEND_QUEUE, waSendQueueName } from '@superbaileys/shared';
import { sendSaleEvent } from '@superbaileys/store';
import {
  SIM_READ_KEY,
  SIM_SEND_SECRET,
  type SimStore,
  simProducts,
  startSimStore,
} from '@superbaileys/store/sim';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { SALE_READS_PER_MINUTE } from '../src/sale-routes.js';

// 70-store-sale-link through the api, against the simulated store: turning it on (criteria 1-4), the
// terms (5-7) and the sale on the deal page (19-28).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const PASSWORD = 'correct horse battery';
const cipher = createSecretCipher('y'.repeat(40), STORE_CIPHER_INFO);
const queuePrefix = `test-${run}`;
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let sim: SimStore;
const logs: string[] = [];
const events: { kind: string; companyId: string; dealId?: string }[] = [];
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
  // one deal at a time in the queue
  await withSystem(owner.db, async (tx) => {
    await tx.delete(schema.deals);
    await tx.delete(schema.dealSales);
  });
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
  return async (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { cookie, ...CSRF },
      ...(method === 'GET' ? {} : { payload: (payload ?? {}) as object }),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };
}
const [shirt] = simProducts() as [ReturnType<typeof simProducts>[number]];
const inAgency = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(appDb.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
let storeId = '';

/** What the worker does with one sale. */
async function deliver(): Promise<void> {
  const store = await inAgency((tx) => storeForSweep(tx, cipher, storeId));
  if (!store) throw new Error('the store waits');
  const t = await inAgency((tx) => claimSale(tx, store));
  if (!t) throw new Error('nothing to send');
  const askedAt = new Date();
  const r = await sendSaleEvent(
    { baseUrl: store.baseUrl, sendSecret: store.sendSecret as string },
    t.messageId,
    t.event,
    { mode: 'test', simHosts: ['127.0.0.1'] },
  );
  if (!r.ok) throw new Error(JSON.stringify(r));
  await inAgency((tx) =>
    applySaleAnswer(tx, cipher, { dealId: t.dealId, sent: t, sale: r.sale, askedAt }),
  );
}
const jobs = async (name: string) => {
  const q = new Queue(name, { connection: redis, prefix: queuePrefix });
  const all = await q.getJobs();
  await q.close();
  return all.filter(Boolean);
};
const terms = { discountCents: 0, shippingCents: null, receivedCents: null };

describe('won deals in the store', () => {
  it('is turned on by an admin after a good read (1, 4)', async () => {
    const [bruno, ana, yuri] = [await as('Bruno'), await as('Ana'), await as('Yuri')];
    const made = await bruno('POST', '/stores', {
      companyId: id.x,
      baseUrl: sim.baseUrl,
      secrets: { readKey: SIM_READ_KEY },
    });
    storeId = made.body.id;
    const set = (sending: boolean, who = bruno) =>
      who('POST', `/stores/${storeId}/sending`, { sending });
    // it goes by itself with the store, so off here is a choice (AD-128)
    expect((await set(true)).body.sales).toMatchObject({ sending: false, paused: false });
    await bruno('POST', `/stores/${storeId}/active`, { active: true });
    const secretless = await set(true);
    expect([secretless.status, secretless.body]).toEqual([409, { error: 'store_secret_required' }]);
    const secrets = { sendSecret: SIM_SEND_SECRET };
    const signed = await bruno('PATCH', `/stores/${storeId}`, { secrets });
    expect(signed.body.sales.sending).toBe(true);
    expect((await set(false)).body.sales).toMatchObject({ sending: false, paused: true });
    for (const [who, status] of [
      [ana, 403],
      [yuri, 404],
    ] as const) {
      expect((await set(true, who)).status).toBe(status);
      expect((await set(false, who)).status).toBe(status);
      expect((await who('PATCH', `/stores/${storeId}/sales`, {})).status).toBe(status);
      expect((await who('POST', `/stores/${storeId}/retry`)).status).toBe(status);
    }
    sim.state.fault = 503;
    const down = await set(true);
    expect([down.status, down.body]).toEqual([409, { error: 'store_check_failed', code: 'busy' }]);
    sim.reset();
    const on = await set(true);
    expect(on.body.sales).toEqual({
      sending: true,
      paused: false,
      agentDiscountPercent: 10,
      agentsMarkReceived: false,
      emailField: null,
      maxDiscountPercent: 50,
    });
    const rules = await bruno('PATCH', `/stores/${storeId}/sales`, { agentDiscountPercent: 20 });
    expect(rules.body.sales.agentDiscountPercent).toBe(20);
    const odd = await bruno('PATCH', `/stores/${storeId}/sales`, { agentDiscountPercent: 1.5 });
    expect([odd.status, odd.body]).toEqual([
      400,
      { error: 'invalid_store', field: 'agentDiscountPercent' },
    ]);
  });

  describe('a deal', () => {
    let dealId = '';
    let ana: Awaited<ReturnType<typeof as>>;
    beforeEach(async () => {
      ana = await as('Ana');
      dealId = (await ana('POST', '/deals', { contactId: id.contact, title: 'Sale' })).body.id;
      await ana('PUT', `/deals/${dealId}/items`, {
        base: [],
        items: [{ variantId: shirt.variantId, quantity: 2, seenPriceCents: shirt.priceCents }],
      });
    });
    const sale = async () => (await ana('GET', `/deals/${dealId}/sale`)).body.sale;
    const win = () => ana('PATCH', `/deals/${dealId}`, { status: 'won' });

    it('takes discount and shipping from an agent, within the limit (5, 6, 7)', async () => {
      const put = (next: object, base: object = terms, who = ana) =>
        who('PUT', `/deals/${dealId}/terms`, { base, terms: { ...terms, ...next } });
      const over = await put({ discountCents: 2601 });
      expect([over.status, over.body]).toEqual([
        422,
        { error: 'invalid_terms', reason: 'discount_too_high', max: 2600 },
      ]);
      expect((await put({ discountCents: 2600, shippingCents: 0 })).status).toBe(200);
      expect((await put({ receivedCents: 1 }, { ...terms, discountCents: 2600 })).body).toEqual({
        error: 'terms_changed',
      });
      const now = { discountCents: 2600, shippingCents: 0, receivedCents: null };
      expect((await put({ ...now, receivedCents: 10_400 }, now)).status).toBe(403);
      expect((await put({ ...now, receivedCents: 1.5 }, now)).status).toBe(400);
      expect((await put(now, now, await as('Yuri'))).status).toBe(404);
      const deal = await ana('GET', `/deals/${dealId}`);
      expect(deal.body).toMatchObject({
        valueCents: 10_400,
        products: {
          terms: now,
          can: { discountPercent: 20, receive: false },
          sending: true,
          hasSale: false,
        },
      });
    });

    it('takes products and terms in one save, or neither (85-deal-page 1, 2)', async () => {
      const line = { variantId: shirt.variantId, quantity: 2 };
      const put = (quantity: number, next: object, from: object = terms) =>
        ana('PUT', `/deals/${dealId}/items`, {
          base: [{ ...line, priceCents: shirt.priceCents }],
          items: [{ ...line, quantity }],
          terms: { base: from, terms: { ...terms, ...next } },
        });
      const deal = async () => (await ana('GET', `/deals/${dealId}`)).body;
      const over = await put(1, { discountCents: 1301 });
      expect([over.status, over.body.error, over.body.max]).toEqual([422, 'invalid_terms', 1300]);
      expect((await put(1, {}, { ...terms, shippingCents: 1 })).body).toEqual({
        error: 'terms_changed',
      });
      expect((await put(1, { receivedCents: shirt.priceCents })).status).toBe(403);
      expect((await put(1, { discountCents: 1.5 })).status).toBe(400);
      expect((await deal()).valueCents).toBe(13_000);
      expect((await put(1, { discountCents: 1300, shippingCents: 500 })).status).toBe(200);
      expect(await deal()).toMatchObject({
        valueCents: 5700,
        products: { items: [{ quantity: 1 }], terms: { discountCents: 1300, shippingCents: 500 } },
      });
    });

    it('is won, asks the worker at once, and shows the link only on its own route (19, 26)', async () => {
      expect(await sale()).toBeNull();
      await win();
      await expect.poll(async () => (await jobs(STORE_SEND_QUEUE)).length).toBeGreaterThan(0);
      expect(await sale()).toMatchObject({ status: 'sending', link: null });
      await deliver();
      const s = await sale();
      expect(s).toMatchObject({ status: 'settled', state: 'waiting', itemsCents: 13_000 });
      expect(s.link).toContain(`/venda/${dealId}#`);
      const key = s.link.split('#')[1];
      const elsewhere = [
        await ana('GET', `/deals/${dealId}`),
        await ana('GET', `/deals/${dealId}/activity`),
        await ana('GET', `/board?companyId=${id.x}&status=won`),
        await (await as('Bruno'))('GET', `/stores?companyId=${id.x}`),
      ];
      for (const r of elsewhere) {
        expect(r.status).toBe(200);
        expect(r.raw).not.toContain(key);
      }
      expect((await (await as('Yuri'))('GET', `/deals/${dealId}/sale`)).status).toBe(404);
      expect(logs.join('')).not.toContain(key);
      expect(JSON.stringify(events)).not.toContain(key);
    });

    it('reads its state in the store, and keeps the last one when that fails (21)', async () => {
      const refresh = () => ana('POST', `/deals/${dealId}/sale/refresh`);
      // nothing was sent: there is nothing to ask
      expect((await refresh()).body).toEqual({ sale: null });
      await win();
      await deliver();
      sim.pay(dealId);
      expect((await refresh()).body.sale).toMatchObject({ state: 'ordered', link: null });
      sim.state.fault = 500;
      const down = await refresh();
      expect([down.status, down.body]).toEqual([503, { error: 'store_unavailable', code: 'busy' }]);
      expect(await sale()).toMatchObject({ state: 'ordered' });
      // twice the limit: also over it when the minute turns in the middle
      const many = Array.from({ length: SALE_READS_PER_MINUTE * 2 }, refresh);
      const all = await Promise.all(many);
      expect(all.map((r) => r.status)).toContain(429);
    });

    it('renews an expired link on the same address (22)', async () => {
      await win();
      await deliver();
      const before = (await sale()).link;
      expect((await ana('POST', `/deals/${dealId}/sale/renew`)).body).toEqual({
        error: 'cannot_renew',
      });
      sim.expire(dealId);
      const old = (await ana('POST', `/deals/${dealId}/sale/refresh`)).body.sale;
      expect(old).toMatchObject({ problem: 'link_expired', link: null, can: { renew: true } });
      expect((await ana('POST', `/deals/${dealId}/sale/renew`)).status).toBe(200);
      await deliver();
      expect(await sale()).toMatchObject({ link: before, problem: null });
      expect((await ana('POST', `/deals/${dealId}/sale/retry`)).body).toEqual({
        error: 'cannot_retry',
      });
    });

    it('sends the link as one message of who clicked (24)', async () => {
      await win();
      await deliver();
      const clientMessageId = '7b1f7f5e-3f0a-4d0e-9f5e-1c2d3e4f5a6b';
      const send = (body: unknown = { clientMessageId }) =>
        ana('POST', `/deals/${dealId}/sale/send`, body);
      expect((await send({})).status).toBe(400);
      expect((await send()).body).toEqual({ error: 'no_conversation' });
      const [c] = await withSystem(owner.db, (tx) =>
        tx
          .insert(schema.conversations)
          .values({
            agencyId: id.agency,
            companyId: id.x,
            waNumberId: id.number,
            contactId: id.contact,
          })
          .returning(),
      );
      const [one, two] = [await send(), await send()];
      expect([one.status, one.body.conversationId]).toEqual([202, c?.id]);
      expect(two.body).toEqual(one.body);
      const all = await withSystem(owner.db, (tx) =>
        tx
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.conversationId, c?.id as string)),
      );
      // answering an open conversation also takes it, as when typing there
      const sent = all.filter((m) => m.kind !== 'event');
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ authorType: 'user', status: 'pending' });
      const queued = await jobs(waSendQueueName(id.number));
      expect(queued.map((j) => j.data.clientMessageId)).toEqual([clientMessageId]);
      expect(queued[0]?.data.text).toBe(sent[0]?.text);
      expect((await sale()).sent).toMatchObject({ by: 'Ana', conversationId: c?.id });
      // beside a conversation, all three name it (88-chat-sales-panel 13)
      const beside = `/deals/${dealId}/sale?conversationId=`;
      expect((await ana('GET', beside + c?.id)).body.sale.to.conversationId).toBe(c?.id);
      expect((await ana('GET', beside + id.contact)).body.error).toBe('invalid_conversation');
      expect((await ana('GET', `${beside}x`)).status).toBe(400);
      for (const [what, body] of [
        ['refresh', {}],
        ['send', { clientMessageId: crypto.randomUUID() }],
      ] as const) {
        const url = `/deals/${dealId}/sale/${what}`;
        const other = await ana('POST', url, { ...body, conversationId: id.contact });
        expect([what, other.status, other.body.error]).toEqual([what, 422, 'invalid_conversation']);
      }
      expect(logs.join('')).not.toContain('/venda/');
    });

    it('tells the store of a deleted deal (8)', async () => {
      await win();
      await deliver();
      const bruno = await as('Bruno');
      expect((await bruno('DELETE', `/deals/${dealId}`)).status).toBe(204);
      expect((await bruno('GET', `/stores?companyId=${id.x}`)).body.queue).toMatchObject({
        waiting: expect.any(Number),
        hold: null,
      });
      await deliver();
      expect(sim.events.at(-1)).toMatchObject({ type: 'sale.lost', data: { id: dealId } });
      expect((await bruno('POST', `/stores/${storeId}/retry`)).body).toEqual({ id: storeId });
    });
  });
});
