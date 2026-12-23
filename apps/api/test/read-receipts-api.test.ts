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
  type WaRead,
  waReadQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 07-read-receipts criteria 1-10, 17, 17a: who may mark a conversation read on WhatsApp.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const listener = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = { agency: '', x: '', y: '', nx: '', ana: '', bruno: '', mara: '' };
const email = (n: string) => `${n}-${run}@x.com`;
const events: { conversationId?: string }[] = [];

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
    const [ana, bruno, mara] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Mara'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !mara) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'agent' },
    ]);
    await tx
      .insert(schema.agencyMembers)
      .values({ agencyId: a.id, userId: mara.id, role: 'master' });
    const [nx] = await tx
      .insert(schema.waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Balcão' })
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      nx: nx?.id,
      ana: ana.id,
      bruno: bruno.id,
      mara: mara.id,
    });
  });
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
  app = buildApp({ checks: {}, inbox: { db: appDb.db, redis, queuePrefix: prefix } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  const q = new Queue(waReadQueueName(id.nx), { connection: redis, prefix });
  await q.obliterate({ force: true }).catch(() => undefined);
  await q.close();
  listener.disconnect();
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
    headers: { ...CSRF, 'x-forwarded-for': `10.1.0.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  return String(res.headers['set-cookie']).split(';')[0] as string;
}

function api(cookie: string, on: FastifyInstance = app) {
  return {
    get: (url: string) => on.inject({ method: 'GET', url, headers: { cookie } }),
    post: (url: string, payload?: unknown) =>
      on.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    patch: (url: string, payload?: unknown) =>
      on.inject({ method: 'PATCH', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
  };
}

let seq = 0;
async function inbound(over: { chatJid?: string; fromMe?: boolean } = {}) {
  seq += 1;
  const r = await ingestInbound(appDb.db, {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.nx,
    waMessageId: `RR-${run}-${seq}`,
    chatJid: over.chatJid ?? '5511900000001@s.whatsapp.net',
    fromMe: over.fromMe ?? false,
    timestamp: Math.floor(Date.now() / 1000) + seq,
    kind: 'text',
    text: `mensagem ${seq}`,
  });
  return { conversationId: r?.conversationId as string, waMessageId: `RR-${run}-${seq}` };
}

/** A fresh customer (own chat) with `n` messages; returns its conversation id. */
let customer = 0;
async function conversationWith(n: number) {
  customer += 1;
  const chatJid = `55119${String(customer).padStart(8, '0')}@s.whatsapp.net`;
  let conversationId = '';
  for (let i = 0; i < n; i++) conversationId = (await inbound({ chatJid })).conversationId;
  return { conversationId, chatJid };
}

const queue = () => new Queue(waReadQueueName(id.nx), { connection: redis, prefix });
async function readJobs(): Promise<WaRead[]> {
  const q = queue();
  const jobs = await q.getJobs(['wait', 'delayed', 'active', 'completed', 'failed']);
  await q.close();
  return jobs.map((j) => j.data as WaRead);
}
async function clearJobs() {
  const q = queue();
  await q.obliterate({ force: true }).catch(() => undefined);
  await q.close();
}
const stampedCount = async (conversationId: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.conversationId, conversationId)),
    )
  ).filter((m) => m.waReadSentAt !== null).length;

describe('preference (criterion 2)', () => {
  it('starts off, is saved per person and returned by /me', async () => {
    const ana = api(await login('ana'));
    expect((await ana.get('/me')).json().preferences).toEqual({
      markReadOnWhatsApp: false,
      botOnResolve: 'ask',
      signMessages: false,
      signature: null,
      locale: null,
      receiving: true,
      onboarding: {},
    });
    const res = await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    expect(res.statusCode).toBe(200);
    expect(res.json().preferences).toMatchObject({ markReadOnWhatsApp: true, botOnResolve: 'ask' });
    expect((await ana.get('/me')).json().preferences.markReadOnWhatsApp).toBe(true);
    const bruno = api(await login('bruno'));
    expect((await bruno.get('/me')).json().preferences.markReadOnWhatsApp).toBe(false);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('refuses a bad body with 400 and no session with 401', async () => {
    const ana = api(await login('ana'));
    expect((await ana.patch('/me/preferences', { markReadOnWhatsApp: 'yes' })).statusCode).toBe(
      400,
    );
    expect((await ana.patch('/me/preferences', {})).statusCode).toBe(400);
    const anon = await app.inject({
      method: 'PATCH',
      url: '/me/preferences',
      headers: CSRF,
      payload: { markReadOnWhatsApp: true },
    });
    expect(anon.statusCode).toBe(401);
  });
});

describe('who marks (criteria 1, 3-9, 17)', () => {
  it('stores the chat id of a customer message, not of our own (criterion 1)', async () => {
    const lid = await inbound({ chatJid: '987654321@lid' });
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, lid.conversationId)),
    );
    expect(rows[0]?.payload).toMatchObject({ chatJid: '987654321@lid' });
    const mine = await inbound({ chatJid: '987654321@lid', fromMe: true });
    const all = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.conversationId, mine.conversationId)),
    );
    const out = all.find((m) => m.waMessageId === mine.waMessageId);
    expect(out?.payload).not.toHaveProperty('chatJid');
  });

  it('the owner with the box checked queues one job with the unmarked customer messages, then nothing more (criteria 3, 7, 8, 17)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    const { conversationId, chatJid } = await conversationWith(3);
    expect((await ana.post(`/conversations/${conversationId}/take`)).statusCode).toBe(200);
    await ana.post(`/conversations/${conversationId}/messages`, {
      text: 'resposta',
      clientMessageId: crypto.randomUUID(),
    });
    await ana.post(`/conversations/${conversationId}/messages`, {
      text: 'nota',
      note: true,
      clientMessageId: crypto.randomUUID(),
    });
    expect((await ana.get(`/conversations/${conversationId}`)).json().whatsappUnread).toBe(3);
    expect((await ana.post(`/conversations/${conversationId}/read`)).statusCode).toBe(204);
    const jobs = await readJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.keys).toHaveLength(3);
    expect(new Set(jobs[0]?.keys.map((k) => k.chatJid))).toEqual(new Set([chatJid]));
    expect(await stampedCount(conversationId)).toBe(3);
    expect((await ana.get(`/conversations/${conversationId}`)).json().whatsappUnread).toBe(0);
    expect((await ana.post(`/conversations/${conversationId}/read`)).statusCode).toBe(204);
    expect(await readJobs()).toHaveLength(1);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('marks the newest 100 first and the rest on the next call (criterion 3)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    const { conversationId } = await conversationWith(103);
    await ana.post(`/conversations/${conversationId}/take`);
    await ana.post(`/conversations/${conversationId}/read`);
    let jobs = await readJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.keys).toHaveLength(100);
    expect(jobs[0]?.keys.map((k) => k.waMessageId)).not.toContain(`RR-${run}-${seq - 102}`);
    await ana.post(`/conversations/${conversationId}/read`);
    jobs = await readJobs();
    expect(jobs.map((j) => j.keys.length).sort((a, b) => a - b)).toEqual([3, 100]);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('nobody but the owner marks: a colleague, a master viewing, a waiting conversation, one the bot holds; whatsappUnread is 0 for them (criteria 4, 17)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    const bruno = api(await login('bruno'));
    const mara = api(await login('mara'));
    for (const who of [ana, bruno, mara]) {
      await who.patch('/me/preferences', { markReadOnWhatsApp: true });
    }
    const waiting = (await conversationWith(2)).conversationId;
    expect((await ana.get(`/conversations/${waiting}`)).json().whatsappUnread).toBe(0);
    expect((await ana.post(`/conversations/${waiting}/read`)).statusCode).toBe(204);
    expect((await ana.get(`/conversations/${waiting}`)).json().unreadCount).toBe(0);

    const owned = (await conversationWith(2)).conversationId;
    await ana.post(`/conversations/${owned}/take`);
    expect((await bruno.get(`/conversations/${owned}`)).json().whatsappUnread).toBe(0);
    expect((await mara.get(`/conversations/${owned}`)).json().whatsappUnread).toBe(0);
    expect((await bruno.post(`/conversations/${owned}/read`)).statusCode).toBe(204);
    expect((await mara.post(`/conversations/${owned}/read`)).statusCode).toBe(204);
    expect(await readJobs()).toHaveLength(0);
    expect(await stampedCount(waiting)).toBe(0);
    expect(await stampedCount(owned)).toBe(0);

    // held by the bot: nothing either
    const byBot = (await conversationWith(2)).conversationId;
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.conversations)
        .set({ status: 'open', ownerType: 'bot', ownerUserId: null })
        .where(eq(schema.conversations.id, byBot)),
    );
    expect((await ana.get(`/conversations/${byBot}`)).json().whatsappUnread).toBe(0);
    expect((await ana.post(`/conversations/${byBot}/read`)).statusCode).toBe(204);
    expect(await readJobs()).toHaveLength(0);
    expect(await stampedCount(byBot)).toBe(0);

    // resolved: nothing either
    await ana.post(`/conversations/${owned}/resolve`);
    expect((await ana.post(`/conversations/${owned}/read`)).statusCode).toBe(204);
    expect(await readJobs()).toHaveLength(0);
    for (const who of [ana, bruno, mara]) {
      await who.patch('/me/preferences', { markReadOnWhatsApp: false });
    }
  });

  it('a master who took the conversation marks it like anyone else (criterion 3)', async () => {
    await clearJobs();
    const mara = api(await login('mara'));
    await mara.patch('/me/preferences', { markReadOnWhatsApp: true });
    const { conversationId } = await conversationWith(1);
    expect((await mara.post(`/conversations/${conversationId}/take`)).statusCode).toBe(200);
    await mara.post(`/conversations/${conversationId}/read`);
    expect(await readJobs()).toHaveLength(1);
    await mara.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('the owner with the box unchecked marks nothing (criterion 5)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
    const { conversationId } = await conversationWith(2);
    await ana.post(`/conversations/${conversationId}/take`);
    expect((await ana.get(`/conversations/${conversationId}`)).json().whatsappUnread).toBe(0);
    await ana.post(`/conversations/${conversationId}/read`);
    expect(await readJobs()).toHaveLength(0);
  });

  it('a reply never marks, whatever the preference (criterion 6)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    const { conversationId } = await conversationWith(2);
    const r = await ana.post(`/conversations/${conversationId}/messages`, {
      text: 'olá',
      clientMessageId: crypto.randomUUID(),
    });
    expect(r.statusCode).toBe(202);
    expect(await readJobs()).toHaveLength(0);
    expect(await stampedCount(conversationId)).toBe(0);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('messages stored without a chat id are never queued (criterion 7)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    const { conversationId } = await conversationWith(2);
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.messages)
        .set({ payload: {} })
        .where(eq(schema.messages.conversationId, conversationId)),
    );
    await ana.post(`/conversations/${conversationId}/take`);
    expect((await ana.get(`/conversations/${conversationId}`)).json().whatsappUnread).toBe(0);
    await ana.post(`/conversations/${conversationId}/read`);
    expect(await readJobs()).toHaveLength(0);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('an invisible conversation answers 404 and queues nothing (criterion 9)', async () => {
    await clearJobs();
    const outsider = await withSystem(owner.db, async (tx) => {
      const [u] = await tx
        .insert(schema.users)
        .values({ name: 'Out', email: email('out'), passwordHash: await hashPassword(PASSWORD) })
        .returning();
      await tx
        .insert(schema.companyMembers)
        .values({ agencyId: id.agency, companyId: id.y, userId: u?.id as string, role: 'agent' });
      return u?.id as string;
    });
    expect(outsider).toBeTruthy();
    const out = api(await login('out'));
    const { conversationId } = await conversationWith(1);
    expect((await out.post(`/conversations/${conversationId}/read`)).statusCode).toBe(404);
    expect((await out.get(`/conversations/${conversationId}`)).statusCode).toBe(404);
    expect(await readJobs()).toHaveLength(0);
  });
});

describe('realtime and failures (criteria 10, 17a)', () => {
  const eventsFor = (conversationId: string) =>
    events.filter((e) => e.conversationId === conversationId).length;
  const settle = () => new Promise((r) => setTimeout(r, 150));

  it('publishes only when the call changed something (criterion 17a)', async () => {
    await clearJobs();
    const ana = api(await login('ana'));
    const { conversationId } = await conversationWith(1);
    await ana.post(`/conversations/${conversationId}/take`);
    await settle();
    const before = eventsFor(conversationId);
    await ana.post(`/conversations/${conversationId}/read`); // count 1 -> 0
    await settle();
    expect(eventsFor(conversationId)).toBe(before + 1);
    await ana.post(`/conversations/${conversationId}/read`); // nothing to change
    await ana.post(`/conversations/${conversationId}/read`);
    await settle();
    expect(eventsFor(conversationId)).toBe(before + 1);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
    await ana.post(`/conversations/${conversationId}/read`); // count 0, receipts queued
    await settle();
    expect(eventsFor(conversationId)).toBe(before + 2);
    await ana.post(`/conversations/${conversationId}/read`);
    await settle();
    expect(eventsFor(conversationId)).toBe(before + 2);
    await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
  });

  it('a queue failure answers 503, leaves rows unstamped and the panel count zeroed (criterion 10)', async () => {
    const broken = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    broken.on('error', () => undefined);
    const app2 = buildApp({
      checks: {},
      inbox: { db: appDb.db, redis: broken, queuePrefix: prefix, queueTimeoutMs: 300 },
    });
    await app2.ready();
    try {
      const cookie = await login('ana');
      const ana = api(cookie);
      await ana.patch('/me/preferences', { markReadOnWhatsApp: true });
      const { conversationId } = await conversationWith(2);
      await ana.post(`/conversations/${conversationId}/take`);
      const res = await api(cookie, app2).post(`/conversations/${conversationId}/read`);
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'queue_unavailable' });
      expect(await stampedCount(conversationId)).toBe(0);
      expect((await ana.get(`/conversations/${conversationId}`)).json()).toMatchObject({
        unreadCount: 0,
        whatsappUnread: 2,
      });
      await ana.patch('/me/preferences', { markReadOnWhatsApp: false });
    } finally {
      await app2.close();
      broken.disconnect();
    }
  }, 20_000);
});
