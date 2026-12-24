import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  applyMessageUpdate,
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
  answerQuestion,
  WA_KEYS,
  type WaAsk,
  type WaSend,
  waAskQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import {
  newMessage,
  newSale,
  SIM_READ_KEY,
  SIM_RECEIVE_SECRET,
  SIM_SEND_SECRET,
  type SimStore,
  sendOrder,
  startSimStore,
} from '@superbaileys/store/sim';
import { type Job, Queue, Worker } from 'bullmq';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 78-store-messages over the network, with a simulated store that asks and a simulated gateway.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const prefix = `test-${run}`;
const cipher = createSecretCipher('y'.repeat(40), STORE_CIPHER_INFO);
const PASSWORD = 'correct horse battery';
const PHONE = '5548988887777';
const HOST = { 'x-forwarded-host': 'panel.example', 'x-forwarded-proto': 'https' };
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let sim: SimStore;
let base = '';
let storeId = '';
let cookie = '';
const id = { x: '', number: '' };
const logs: string[] = [];
const workers: Worker[] = [];

beforeAll(async () => {
  sim = await startSimStore();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const passwordHash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x] = await tx.insert(schema.workspaces).values({ name: 'X' }).returning();
    const workspaceId = x?.id as string;
    const [u] = await tx
      .insert(schema.users)
      .values({ name: 'Bruno', email: `b-${run}@x.com`, passwordHash })
      .returning();
    await tx
      .insert(schema.workspaceMembers)
      .values({ workspaceId, userId: u?.id as string, role: 'admin' });
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ workspaceId, label: 'N', desiredState: 'running', status: 'connected' })
      .returning();
    Object.assign(id, { x: workspaceId, number: n?.id });
  });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      queuePrefix: prefix,
      answerByMs: 1500,
      store: { cipher, mode: 'test', simHosts: ['127.0.0.1'], timeoutMs: 400 },
    },
  });
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { 'x-sb-csrf': '1' },
    payload: { email: `b-${run}@x.com`, password: PASSWORD },
  });
  cookie = String(login.headers['set-cookie']).split(';')[0] as string;
  const secrets = {
    readKey: SIM_READ_KEY,
    receiveSecret: SIM_RECEIVE_SECRET,
    sendSecret: SIM_SEND_SECRET,
  };
  const made = await panel('POST', '/stores', { workspaceId: id.x, baseUrl: sim.baseUrl, secrets });
  storeId = made.body.id;
  expect((await panel('POST', `/stores/${storeId}/active`, { active: true })).status).toBe(200);
  const rules = { defaultNumberId: id.number, testNumbers: [PHONE] };
  expect((await panel('PATCH', `/stores/${storeId}/messages`, rules)).body.messages).toEqual({
    ...rules,
    tellMessages: false,
  });
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.close()));
});
afterAll(async () => {
  await app.close();
  const left = await redis.keys(`${prefix}:*`);
  if (left.length) await redis.del(...left);
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
  await sim.close();
});
beforeEach(async () => {
  await withSystem(owner.db, async (tx) => {
    await tx.delete(schema.storeMessages);
    await tx.delete(schema.storeRequests);
    await tx.delete(schema.dealSales);
    await tx.delete(schema.deals);
    await tx.delete(schema.conversations);
    await tx.delete(schema.contacts);
    await tx.delete(schema.storeEvents);
    await tx.update(schema.waNumbers).set({ status: 'connected' });
  });
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length) await redis.del(...keys);
  logs.length = 0;
});

async function panel(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const res = await app.inject({
    method,
    url,
    headers: { cookie, 'x-sb-csrf': '1' },
    ...(method === 'GET' ? {} : { payload: payload ?? {} }),
  });
  return { status: res.statusCode, body: res.json() };
}
const ask = (data: unknown, o: Parameters<typeof sendOrder>[2] = {}) =>
  sendOrder(`${base}/stores/${storeId}/events`, data, {
    type: 'message.requested',
    headers: HOST,
    ...o,
  });
/**
 * A number that knows every phone, and does this with what it is asked to send. `jobs` is all it was
 * asked; `sent` is what leaves: like the real one it claims the id first, because two requests at once
 * may queue the same message again after the first job is done and gone.
 */
function gateway(result: 'sent' | 'failed' | 'silent' = 'sent') {
  const jobs: WaSend[] = [];
  const sent: WaSend[] = [];
  const o = { connection: redis.duplicate(), prefix };
  workers.push(
    new Worker(
      waAskQueueName(id.number),
      async (job: Job<WaAsk>) =>
        answerQuestion(redis, job.data.askId, {
          jid: `${job.data.phone}@s.whatsapp.net`,
          lid: null,
        }),
      o,
    ),
    new Worker(
      waSendQueueName(id.number),
      async (job: Job<WaSend>) => {
        jobs.push(job.data);
        const key = `${prefix}:${WA_KEYS.sent(job.data.clientMessageId)}`;
        if ((await redis.set(key, 'claimed', 'NX')) === 'OK') sent.push(job.data);
        if (result !== 'silent') await settle(job.data, result);
      },
      { ...o, connection: redis.duplicate() },
    ),
  );
  return { jobs, sent };
}
const settle = (m: WaSend, change: 'sent' | 'failed') =>
  applyMessageUpdate(appDb.db, {
    workspaceId: id.x,
    numberId: id.number,
    clientMessageId: m.clientMessageId,
    change,
    ...(change === 'sent' ? { waMessageId: `WA-${m.clientMessageId}` } : { reason: 'send_error' }),
  } as Parameters<typeof applyMessageUpdate>[1]);
const rows = () => withSystem(owner.db, (tx) => tx.select().from(schema.messages));
const queued = async () => {
  const q = new Queue(waSendQueueName(id.number), { connection: redis, prefix });
  try {
    return await q.getJobCounts('waiting', 'delayed', 'active', 'prioritized');
  } finally {
    await q.close();
  }
};

describe('a message the store asks for', () => {
  it('leaves once, however many times and at once it is asked (1, 2)', async () => {
    const { sent } = gateway();
    const m = newMessage({ text: 'Oi! https://store.example/v/secret-key  ' });
    const two = await Promise.all([ask(m), ask(m)]);
    const url = expect.stringMatching(/^https:\/\/panel\.example\/c\/[0-9a-f-]{36}$/);
    const answer = { status: 200, body: { status: 'sent', conversationUrl: url } };
    expect(two).toEqual([answer, answer]);
    expect(await ask(m)).toEqual(answer);
    expect(sent.map((s) => s.text)).toEqual([m.text]);
    expect(await rows()).toHaveLength(1);
    // kept with it, and neither the link nor the person in a log or an event
    const list = (await panel('GET', `/store-events?workspaceId=${id.x}`)).body.items;
    expect(list).toMatchObject([
      { type: 'message.requested', record: { kind: 'conversation', exists: true } },
      { type: 'message.requested' },
      { type: 'message.requested' },
    ]);
    expect(JSON.stringify(list) + logs.join('')).not.toMatch(/secret-key|Marina|98888/);
  });

  it('answers queued when nobody says anything, and the later end by its id (2)', async () => {
    const { jobs, sent } = gateway('silent');
    const m = newMessage();
    const askedAt = new Date(Date.now() - 60_000);
    const r = await ask(m, { askedAt });
    expect(r).toMatchObject({ status: 200, body: { status: 'queued' } });
    expect(sent[0]?.expiresAt).toBe(new Date(askedAt.getTime() + 600_000).toISOString());
    await settle(sent[0] as WaSend, 'failed');
    expect(await ask(m, { askedAt })).toMatchObject({
      body: { status: 'failed', error: 'send_error' },
    });
    // a failed one is not sent again by asking the same
    expect(jobs).toHaveLength(1);
  });

  it('is refused in Portuguese, or for now, and then nothing exists (1, 4-6)', async () => {
    gateway();
    const said = expect.any(String);
    const invalid = (field: string) => ({ error: 'invalid', message: said, field });
    const m = newMessage();
    const to = (whatsapp: string | null) => ({ contact: { id: null, name: 'M', whatsapp } });
    const late = { askedAt: new Date(Date.now() - 601_000) };
    const field = 'data.contact.whatsapp';
    const answers = [
      [await ask({ ...m, requestId: 'x' }), 422, invalid('data.requestId')],
      [await ask({ ...m, text: ' ' }), 422, invalid('data.text')],
      [await ask({ ...m, text: 'x'.repeat(4097) }), 422, invalid('data.text')],
      [await ask({ ...m, purpose: 'ad' }), 422, invalid('data.purpose')],
      [await ask({ ...m, ...to(null) }), 422, { error: 'no_whatsapp', message: said, field }],
      [
        await ask({ ...m, ...to('5511977776666') }),
        422,
        { error: 'test_number_only', message: said, field },
      ],
      [await ask(m, late), 422, { error: 'expired', message: said }],
    ] as const;
    for (const [got, status, body] of answers) expect(got).toEqual({ status, body });
    await withSystem(owner.db, (tx) => tx.update(schema.waNumbers).set({ status: 'disconnected' }));
    expect(await ask(m)).toEqual({ status: 503, body: { error: 'whatsapp_disconnected' } });
    expect(await rows()).toEqual([]);
    expect(await queued()).toEqual({ waiting: 0, delayed: 0, active: 0, prioritized: 0 });
    // the same request goes when it can; an unknown field is no problem
    await withSystem(owner.db, (tx) => tx.update(schema.waNumbers).set({ status: 'connected' }));
    expect(await ask({ ...m, extra: 1 })).toMatchObject({ body: { status: 'sent' } });
    const list = (await panel('GET', `/store-events?workspaceId=${id.x}`)).body.items;
    const results = new Set(
      list.map((e: { result: string; code: string }) => `${e.result} ${e.code}`),
    );
    expect(results).toContain('refused expired');
    expect(results).toContain('failed whatsapp_disconnected');
  });

  it('is not accepted from somebody else (1)', async () => {
    const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
    expect((await ask(newMessage(), { secret })).status).toBe(401);
    expect(await rows()).toEqual([]);
  });
});

describe('a sale the store asks for (79-store-sales)', () => {
  const sale = (d: unknown) => ask(d, { type: 'sale.requested' });
  const loss = (d: object) =>
    ask(
      { requestId: crypto.randomUUID(), requestedBy: 'Bia', ...d },
      { type: 'sale.loss_requested' },
    );
  const deals = () => withSystem(owner.db, (tx) => tx.select().from(schema.deals));
  beforeEach(async () => {
    sim.reset();
    const r = await panel('POST', `/stores/${storeId}/sending`, { sending: true });
    expect(r.status).toBe(200);
  });

  it('is written once, answered whole, changed and given up (1, 2, 6, 8)', async () => {
    const d = newSale();
    const [a, b] = await Promise.all([sale(d), sale(d)]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      status: 200,
      body: {
        sale: {
          version: 1,
          requestId: d.requestId,
          items: d.items,
          received: false,
          renewedAt: null,
          linkSentAt: null,
        },
      },
    });
    const { id: saleId } = (a.body as { sale: { id: string } }).sale;
    const c = newSale({ saleId, saleVersion: 1, discountCents: 100 });
    expect(await sale(c)).toMatchObject({ body: { sale: { version: 2, discountCents: 100 } } });
    expect(await sale({ ...c, requestId: crypto.randomUUID() })).toEqual({
      status: 422,
      body: { error: 'sale_changed', message: expect.stringContaining('mudou') },
    });
    expect(await loss({ saleId })).toEqual({ status: 200, body: { applied: true } });
    expect(await loss({ saleId })).toEqual({ status: 200, body: { applied: true } });
    expect(await sale(d)).toMatchObject({ status: 422, body: { error: 'sale_not_won' } });
    expect((await deals()).map((x) => x.status)).toEqual(['lost']);
    const list = (await panel('GET', `/store-events?workspaceId=${id.x}`)).body.items;
    expect(list).toContainEqual(
      expect.objectContaining({
        type: 'sale.loss_requested',
        result: 'done',
        record: { kind: 'deal', id: saleId, exists: true },
      }),
    );
    expect(list).toContainEqual(
      expect.objectContaining({ type: 'sale.requested', result: 'refused', code: 'sale_changed' }),
    );
    expect(JSON.stringify(list) + logs.join('')).not.toMatch(/Marina|98888/);
  });

  it('takes a buyer with only an e-mail, and nobody without one (93-store-email-buyer)', async () => {
    const contact = { id: null, name: null, whatsapp: null, email: 'olga@x.test' };
    expect(await sale(newSale({ contact, shippingCents: null }))).toMatchObject({
      status: 200,
      body: { sale: { contact: { name: null, whatsapp: null, email: 'olga@x.test' } } },
    });
    const nobody = { ...contact, name: 'Olga', email: '' };
    expect(await sale(newSale({ contact: nobody }))).toMatchObject({
      status: 422,
      body: { error: 'invalid' },
    });
  });

  it('says why in words, and names the product (4)', async () => {
    const [shirt] = sim.state.products;
    if (!shirt) throw new Error('no product');
    Object.assign(shirt, { status: 'off' });
    expect(await sale(newSale())).toEqual({
      status: 422,
      body: {
        error: 'not_for_sale',
        message: 'Camiseta básica (M) não está à venda.',
        field: 'data.items.0.variantId',
      },
    });
    expect(await sale(newSale({ items: [] }))).toMatchObject({
      status: 422,
      body: { error: 'invalid', field: 'data.items' },
    });
  });

  it('writes nothing while the store does not answer (9)', async () => {
    const d = newSale();
    for (const fault of [500, 'silent', 'garbage'] as const) {
      sim.state.fault = fault;
      expect(await sale(d)).toEqual({ status: 503, body: { error: 'store_unavailable' } });
    }
    const left = await withSystem(owner.db, async (tx) => [
      ...(await tx.select().from(schema.contacts)),
      ...(await tx.select().from(schema.storeRequests)),
    ]);
    expect([...left, ...(await deals())]).toEqual([]);
    sim.state.fault = 'none';
    // the same click works when the store is back
    expect((await sale(d)).status).toBe(200);
  });
});
