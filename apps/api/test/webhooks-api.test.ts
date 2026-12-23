import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import {
  createDb,
  createSecretCipher,
  type DbHandle,
  hashPassword,
  schema,
  WEBHOOK_CIPHER_INFO,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { BOT_HOOKS_QUEUE } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 51-http-integrations S3 through the api: who manages webhooks (21, 22), and the public receiver
// another system calls without a session (23-25, 34).

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const run = randomBytes(3).toString('hex');
const queuePrefix = `test-${run}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const APP_SECRET = 'y'.repeat(40);
const PASSWORD = 'correct horse battery';
const SIGN = 'chave-do-remetente';
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
let hooks: Queue;
let numberId = '';
let flowId = '';
const logs: string[] = [];
const id = { a: '', b: '', x: '', y: '' };
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Agência', slug: `a-${run}` },
        { name: 'Outra', slug: `b-${run}` },
      ])
      .returning();
    if (!a || !b) throw new Error('seed');
    const [x, y] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: b.id, name: 'Mercado' },
      ])
      .returning();
    if (!x || !y) throw new Error('seed');
    const users = await tx
      .insert(schema.users)
      .values(
        ['Mara', 'Olga', 'Bruno', 'Ana', 'Yuri'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    const u = Object.fromEntries(users.map((r) => [r.name, r.id])) as Record<string, string>;
    await tx.insert(schema.agencyMembers).values([
      { agencyId: a.id, userId: u.Mara as string },
      { agencyId: b.id, userId: u.Olga as string },
    ]);
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.Bruno as string, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: u.Ana as string, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: u.Yuri as string, role: 'admin' },
    ]);
    Object.assign(id, { a: a.id, b: b.id, x: x.id, y: y.id });
  });
  hooks = new Queue(BOT_HOOKS_QUEUE, { connection: redis, prefix: queuePrefix });
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      ownerDb: owner.db,
      redis,
      queuePrefix,
      ai: {
        cfg: { cipher: createSecretCipher(APP_SECRET, 'ai_connections/v1'), privateHosts: [] },
        client: createAiClient({ privateHosts: [], timeoutMs: 2000 }),
        settingsCipher: createSecretCipher(APP_SECRET, 'ai_settings/v1'),
        webhookCipher: createSecretCipher(APP_SECRET, WEBHOOK_CIPHER_INFO),
      },
    },
  });
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logs.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  await app.ready();
  numberId = await withSystem(owner.db, async (tx) => {
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ agencyId: id.a, companyId: id.x, label: 'Loja' })
      .returning();
    return n?.id as string;
  });
  const made = await (await as('Bruno')).post('/bot-agents', { companyId: id.x, name: 'Pedidos' });
  flowId = made.json().id;
});

afterAll(async () => {
  await app.close();
  await hooks.obliterate({ force: true });
  await hooks.close();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});
beforeEach(async () => {
  await withSystem(owner.db, async (tx) => {
    await tx.delete(schema.botWebhookCalls);
    await tx.delete(schema.botWebhooks);
  });
  await hooks.drain(true);
});

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();
async function as(name: string) {
  let cookie = cookies.get(name) ?? '';
  if (!cookie) {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-for': `10.9.6.${name.length}` },
      payload: { email: email(name.toLowerCase()), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers['set-cookie']).split(';')[0] as string;
    cookies.set(name, cookie);
  }
  const send = (method: 'POST' | 'PATCH' | 'DELETE') => (url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { cookie, ...CSRF },
      ...(method === 'DELETE' ? {} : { payload: (payload ?? {}) as object }),
    });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: send('POST'),
    patch: send('PATCH'),
    del: send('DELETE'),
  };
}

const make = async (over: Record<string, unknown> = {}) => {
  const r = await (await as('Bruno')).post(`/bot-agents/${flowId}/webhooks`, {
    name: 'Pedido pago',
    numberId,
    phonePath: 'telefone',
    ...over,
  });
  expect(r.statusCode).toBe(201);
  return r.json() as { id: string; secret: string };
};
const list = async () => (await (await as('Bruno')).get(`/bot-agents/${flowId}/webhooks`)).json();
/** What another system sends: no cookie, no CSRF header. */
const call = (
  w: { id: string; secret: string },
  payload: string | Buffer = '{"telefone":"11987654321"}',
  headers: Record<string, string> = {},
) =>
  app.inject({
    method: 'POST',
    url: `/hooks/${w.id}/${w.secret}`,
    headers: { 'content-type': 'application/json', ...headers },
    payload,
  });

describe('who manages webhooks (21, 22)', () => {
  it('admins and masters; not agents, other companies or agencies', async () => {
    const w = await make();
    const url = `/bot-agents/${flowId}/webhooks`;
    expect((await (await as('Mara')).get(url)).statusCode).toBe(200);
    expect((await (await as('Mara')).get(`/bot-webhooks/${w.id}/address`)).json()).toEqual({
      secret: w.secret,
    });
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    for (const [who, status] of [
      ['Ana', 403],
      ['Yuri', 404],
      ['Olga', 404],
    ] as const) {
      const s = await as(who);
      const answers = [
        await s.get(url),
        await s.post(url, { name: 'N', numberId }),
        await s.patch(`/bot-webhooks/${w.id}`, { name: 'N' }),
        await s.get(`/bot-webhooks/${w.id}/address`),
        await s.post(`/bot-webhooks/${w.id}/rotate`),
        await s.del(`/bot-webhooks/${w.id}`),
      ];
      expect(answers.map((r) => r.statusCode)).toEqual(Array(6).fill(status));
    }
    expect((await call(w)).statusCode).toBe(202);
  });

  it('only its own route tells the address again (105), and nothing the signature secret', async () => {
    const w = await make({ signing: { header: 'X-S', secret: SIGN } });
    expect(w.secret).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(w)).not.toContain(SIGN);
    const patched = await (await as('Bruno')).patch(`/bot-webhooks/${w.id}`, { allowNew: true });
    expect(patched.json()).toMatchObject({ allowNew: true, signHeader: 'X-S' });
    for (const body of [patched.body, JSON.stringify(await list())]) {
      expect(body).not.toContain(w.secret);
      expect(body).not.toContain(SIGN);
    }
    const told = await (await as('Bruno')).get(`/bot-webhooks/${w.id}/address`);
    expect(told.json()).toEqual({ secret: w.secret });
    expect(told.headers['cache-control']).toBe('no-store');
    const again = await (await as('Bruno')).post(`/bot-webhooks/${w.id}/rotate`);
    expect(again.headers['cache-control']).toBe('no-store');
    expect((await call(w)).statusCode).toBe(404);
    const extra = await (await as('Bruno')).patch(`/bot-webhooks/${w.id}`, { secret: 'x' });
    expect(extra.statusCode).toBe(400);
  });
});

describe('the public address (23-25)', () => {
  it('answers 202 with the call id, without session or CSRF header, and queues ids only', async () => {
    const w = await make();
    const r = await call(w, '{"telefone":"11987654321","total":"segredo-do-corpo"}');
    expect(r.statusCode).toBe(202);
    expect(r.headers['set-cookie']).toBeUndefined();
    const jobs = await hooks.getWaiting();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.data).toEqual({
      type: 'bot.hook',
      agencyId: id.a,
      companyId: id.x,
      callId: r.json().id,
      at: expect.any(String),
    });
    // other content types carry JSON too
    const text = await call(w, '{"telefone":"11987654321","n":2}', {
      'content-type': 'text/plain',
    });
    expect(text.statusCode).toBe(202);
    const odd = await call(w, 'x', { 'content-type': 'garbage' });
    expect([odd.statusCode, odd.json().error]).toEqual([400, 'invalid_json']);
    // only this route is open: the rest still wants the header
    const other = await app.inject({ method: 'POST', url: `/bot-webhooks/${w.id}/rotate` });
    expect(other.statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: `/hooks/${w.id}/${w.secret}` })).statusCode,
    ).toBe(404);
  });

  it('a wrong id, a wrong secret and a company that is off look the same', async () => {
    const w = await make();
    const wrong = [
      await call({ id: randomUUID(), secret: w.secret }),
      await call({ id: w.id, secret: 'errado' }),
      await call({ id: 'nada', secret: w.secret }),
    ];
    await withSystem(owner.db, (tx) =>
      tx.update(schema.companies).set({ status: 'archived' }).where(eq(schema.companies.id, id.x)),
    );
    wrong.push(await call(w));
    await withSystem(owner.db, (tx) =>
      tx.update(schema.companies).set({ status: 'active' }).where(eq(schema.companies.id, id.x)),
    );
    expect(new Set(wrong.map((r) => `${r.statusCode} ${r.body}`))).toEqual(
      new Set(['404 {"error":"not_found"}']),
    );
    expect(await hooks.getWaitingCount()).toBe(0);
  });

  it('gives each refusal its status and lists it', async () => {
    const w = await make({ signing: { header: 'X-Hub-Signature-256', secret: SIGN } });
    const body = '{"telefone": "11987654321", "nome": "Conceição"}';
    const mac = createHmac('sha256', SIGN).update(body).digest('hex');
    expect((await call(w, body)).statusCode).toBe(401);
    expect((await call(w, `${body} `, { 'x-hub-signature-256': `sha256=${mac}` })).statusCode).toBe(
      401,
    );
    expect((await call(w, body, { 'x-hub-signature-256': `sha256=${mac}` })).statusCode).toBe(202);
    await (await as('Bruno')).patch(`/bot-webhooks/${w.id}`, { signing: null });
    const statuses = [
      await call(w, 'telefone=1'),
      await call(w, '{"fone":1}'),
      await call(w, `"${'a'.repeat(64 * 1024)}"`),
    ].map((r) => [r.statusCode, r.json().error]);
    expect(statuses).toEqual([
      [400, 'invalid_json'],
      [422, 'invalid_phone'],
      [413, 'too_large'],
    ]);
    const { items } = await list();
    expect(items[0].calls.map((c: { status: string; reason: string }) => c.reason)).toEqual([
      'too_large',
      'invalid_phone',
      'invalid_json',
      null,
      'invalid_signature',
      'invalid_signature',
    ]);
    expect((await call(w, 'x'.repeat(1024 * 1024 + 1))).statusCode).toBe(413);
  });

  it('repeats give the first id and queue nothing more (25)', async () => {
    const w = await make();
    const key = { 'idempotency-key': 'evt_9' };
    const both = await Promise.all([call(w, undefined, key), call(w, undefined, key)]);
    expect(both.map((r) => r.statusCode)).toEqual([202, 202]);
    expect(both[0]?.json().id).toBe(both[1]?.json().id);
    expect(await hooks.getWaitingCount()).toBe(1);
    // the first request died before queueing: the repeat queues the same call
    await hooks.drain();
    const again = await call(w, undefined, key);
    expect((await hooks.getWaiting()).map((j) => j.data.callId)).toEqual([again.json().id]);
  });

  it('takes 60 calls a minute per webhook, and lists the excess once (24)', async () => {
    const w = await make();
    const minute = Math.floor(Date.now() / 60_000);
    for (const m of [minute, minute + 1]) {
      await redis.set(`bot-hooks:minute:${w.id}:${m}`, 60, 'EX', 120);
    }
    // the id in capitals is the same webhook
    const upper = { ...w, id: w.id.toUpperCase() };
    expect([(await call(w)).statusCode, (await call(upper)).statusCode]).toEqual([429, 429]);
    const { items } = await list();
    expect(items[0].calls.length).toBeGreaterThanOrEqual(1);
    expect(items[0].calls[0]).toMatchObject({ status: 'refused', reason: 'rate_limited' });
    expect((await call(await make({ name: 'Outro' }))).statusCode).toBe(202);
  });

  it('no log has the address, the phone, the body or a secret (34)', async () => {
    const w = await make({ signing: { header: 'X-S', secret: SIGN } });
    await call(w, '{"telefone":"11912341234","total":"segredo-do-corpo"}');
    await call({ id: w.id, secret: 'endereco-errado' });
    const all = logs.join('');
    expect(all).not.toMatch(
      new RegExp(`${w.secret}|11912341234|segredo-do-corpo|endereco-errado|${SIGN}`),
    );
  });
});
