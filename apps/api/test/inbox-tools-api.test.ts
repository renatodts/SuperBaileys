// 57-inbox-replies through the api: quick replies, signature, who is viewing, customer typing;
// and the queues of 58-inbox-queues.

import { randomBytes, randomUUID } from 'node:crypto';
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
  panelOnline,
  REALTIME_CHANNEL,
  type RealtimeEvent,
  SUBSCRIBER_REDIS,
  waPresenceQueueName,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { RealtimeHub } from '../src/realtime.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const run = randomBytes(3).toString('hex');
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const subscriber = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
const hub = new RealtimeHub(subscriber);
let tdb: TestDatabase;
let owner: DbHandle;
let appDb: DbHandle;
let app: FastifyInstance;
const PASSWORD = 'correct horse battery';
const id = {
  agency: '',
  agency2: '',
  x: '',
  y: '',
  w: '',
  nx: '',
  nx2: '',
  ny: '',
  ana: '',
  bruno: '',
  carla: '',
};
const email = (n: string) => `${n}-${run}@x.com`;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 4 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [a, a2] = await tx
      .insert(schema.agencies)
      .values([
        { name: 'Agência A', slug: `a-${run}` },
        { name: 'Agência B', slug: `b-${run}` },
      ])
      .returning();
    if (!a || !a2) throw new Error('seed');
    const [x, y, w] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: a2.id, name: 'Loja' },
      ])
      .returning();
    if (!x || !y || !w) throw new Error('seed');
    const [ana, bruno, carla] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Carla'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !carla) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: bruno.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: carla.id, role: 'admin' },
      { agencyId: a2.id, companyId: w.id, userId: ana.id, role: 'agent' },
    ]);
    const nums = await tx
      .insert(schema.waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'Balcão' },
        { agencyId: a.id, companyId: x.id, label: 'Entregas' },
        { agencyId: a.id, companyId: y.id, label: 'Oficina' },
      ])
      .returning();
    Object.assign(id, {
      agency: a.id,
      agency2: a2.id,
      x: x.id,
      y: y.id,
      w: w.id,
      nx: nums[0]?.id,
      nx2: nums[1]?.id,
      ny: nums[2]?.id,
      ana: ana.id,
      bruno: bruno.id,
      carla: carla.id,
    });
  });
  await hub.start();
  app = buildApp({
    checks: {},
    inbox: {
      db: appDb.db,
      redis,
      hub,
      queuePrefix: prefix,
      recheckMs: 200,
      pingMs: 60_000,
    },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await app.close();
  for (const n of [id.nx, id.nx2, id.ny]) {
    for (const name of [waSendQueueName(n), waPresenceQueueName(n)]) {
      const q = new Queue(name, { connection: redis, prefix });
      await q.obliterate({ force: true }).catch(() => undefined);
      await q.close();
    }
  }
  const keys = await redis.keys(`auth:fail:*${run}*`);
  if (keys.length) await redis.del(...keys);
  subscriber.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const CSRF = { 'x-sb-csrf': '1' };

async function login(name: string, ip = '10.0.0.1') {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': ip },
    payload: { email: email(name).toUpperCase(), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  return cookie;
}

function api(cookie: string) {
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: (url: string, payload?: unknown) =>
      app.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    put: (url: string, payload: object) =>
      app.inject({ method: 'PUT', url, headers: { cookie, ...CSRF }, payload }),
    patch: (url: string, payload: object) =>
      app.inject({ method: 'PATCH', url, headers: { cookie, ...CSRF }, payload }),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

let seq = 0;
async function newConversation(numberId = id.nx, companyId = id.x) {
  seq += 1;
  const r = await ingestInbound(appDb.db, {
    agencyId: id.agency,
    companyId,
    numberId,
    waMessageId: `API-${run}-${seq}`,
    chatJid: `55119${String(seq).padStart(8, '0')}@s.whatsapp.net`,
    fromMe: false,
    pushName: `Cliente ${seq}`,
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text: `mensagem ${seq}`,
  });
  return r?.conversationId as string;
}

async function events<T>(fn: () => Promise<T>): Promise<{ result: T; seen: RealtimeEvent[] }> {
  const seen: RealtimeEvent[] = [];
  const sub = redis.duplicate(SUBSCRIBER_REDIS);
  await sub.subscribe(REALTIME_CHANNEL);
  sub.on('message', (_c, m: string) => {
    const e = JSON.parse(m) as RealtimeEvent;
    if (e.companyId === id.x) seen.push(e);
  });
  const result = await fn();
  await new Promise((r) => setTimeout(r, 100));
  sub.disconnect();
  return { result, seen };
}

async function sentText(numberId: string, clientMessageId: string) {
  const q = new Queue(waSendQueueName(numberId), { connection: redis, prefix });
  const job = await q.getJob(clientMessageId);
  await q.close();
  return job?.data.text as string | undefined;
}

const auditOf = (action: string) =>
  withSystem(owner.db, (tx) =>
    tx.select().from(schema.auditLog).where(eq(schema.auditLog.action, action)),
  );

describe('quick replies (criteria 1-4)', () => {
  it('an admin writes them, everyone lists them, and the audit never has the text', async () => {
    const carla = api(await login('carla'));
    const ana = api(await login('ana'));
    const made = await carla.post('/quick-replies', {
      companyId: id.x,
      shortcut: '/Oi',
      text: ' Olá, {{nome}}! ',
    });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ shortcut: 'oi', text: 'Olá, {{nome}}!' });
    const rid = made.json().id as string;
    expect((await ana.get(`/quick-replies?companyId=${id.x}`)).json()).toHaveLength(1);

    const again = await carla.post('/quick-replies', {
      companyId: id.x,
      shortcut: 'OI',
      text: 'x',
    });
    expect([again.statusCode, again.json().error]).toEqual([409, 'name_taken']);
    for (const [shortcut, text] of [
      ['bom dia', 'x'],
      ['', 'x'],
      ['a'.repeat(31), 'x'],
      ['ok', '  '],
      ['ok', 'x'.repeat(4097)],
    ]) {
      const r = await carla.post('/quick-replies', { companyId: id.x, shortcut, text });
      expect([r.statusCode, r.json().error]).toEqual([400, 'invalid_quick_reply']);
    }

    const edited = await carla.patch(`/quick-replies/${rid}`, { shortcut: 'saudação' });
    expect(edited.json()).toMatchObject({ shortcut: 'saudação', text: 'Olá, {{nome}}!' });
    expect((await carla.del(`/quick-replies/${rid}`)).statusCode).toBe(204);
    expect((await carla.del(`/quick-replies/${rid}`)).statusCode).toBe(404);
    const rows = [
      ...(await auditOf('quick_reply.created')),
      ...(await auditOf('quick_reply.updated')),
      ...(await auditOf('quick_reply.deleted')),
    ];
    expect(rows.map((r) => r.detail)).toEqual([
      { shortcut: 'oi' },
      { shortcut: 'saudação' },
      { shortcut: 'saudação' },
    ]);
  });

  it('refuses a member, and hides a company the caller cannot see', async () => {
    const carla = api(await login('carla'));
    const ana = api(await login('ana'));
    const made = await carla.post('/quick-replies', {
      companyId: id.x,
      shortcut: 'fim',
      text: 'x',
    });
    const rid = made.json().id as string;
    const body = { companyId: id.x, shortcut: 'b', text: 'b' };
    expect((await ana.post('/quick-replies', body)).statusCode).toBe(403);
    expect((await ana.patch(`/quick-replies/${rid}`, { text: 'b' })).statusCode).toBe(403);
    expect((await ana.del(`/quick-replies/${rid}`)).statusCode).toBe(403);
    expect((await carla.get(`/quick-replies?companyId=${id.y}`)).statusCode).toBe(404);
    expect((await carla.post('/quick-replies', { ...body, companyId: id.y })).statusCode).toBe(404);
  });

  it('stops at 200 per company', async () => {
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.quickReplies).values(
        Array.from({ length: 199 }, (_, i) => ({
          agencyId: id.agency,
          companyId: id.x,
          shortcut: `cheio-${i}`,
          text: 'x',
        })),
      ),
    );
    const carla = api(await login('carla'));
    const r = await carla.post('/quick-replies', { companyId: id.x, shortcut: 'mais', text: 'x' });
    expect([r.statusCode, r.json().error]).toEqual([409, 'limit_reached']);
  });
});

describe('signature (criteria 10-14)', () => {
  it('goes only to the customer, stays the same on a repeat, and never on a note', async () => {
    const ana = api(await login('ana'));
    const c = await newConversation();
    const send = (clientMessageId: string, extra: object = {}) =>
      ana.post(`/conversations/${c}/messages`, { text: 'Tudo certo', clientMessageId, ...extra });

    const plain = randomUUID();
    expect((await send(plain)).json().signed).toBe(false);
    expect(await sentText(id.nx, plain)).toBe('Tudo certo');

    const on = await ana.patch('/me/preferences', { signMessages: true });
    expect(on.json().preferences).toMatchObject({ signMessages: true, signature: null });
    const first = randomUUID();
    expect((await send(first)).json()).toMatchObject({ text: 'Tudo certo', signed: true });
    expect(await sentText(id.nx, first)).toBe('*Ana:*\nTudo certo');

    await ana.patch('/me/preferences', { signature: ' Ana da Padaria ' });
    const q = new Queue(waSendQueueName(id.nx), { connection: redis, prefix });
    await (await q.getJob(first))?.remove();
    await q.close();
    expect((await send(first)).statusCode).toBe(202);
    expect(await sentText(id.nx, first)).toBe('*Ana:*\nTudo certo');
    const second = randomUUID();
    await send(second);
    expect(await sentText(id.nx, second)).toBe('*Ana da Padaria:*\nTudo certo');

    const note = await send(randomUUID(), { note: true });
    expect(note.json()).toMatchObject({ kind: 'note', signed: false });
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, c)),
    );
    expect(row?.lastMessagePreview).toBe('Tudo certo');
  });

  it('queues a poll without text or signature (62-special-messages criterion 13)', async () => {
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { signMessages: true });
    const c = await newConversation();
    const clientMessageId = randomUUID();
    const poll = { question: 'Dia?', options: ['Seg', 'Ter'], multiple: true };
    const r = await ana.post(`/conversations/${c}/messages`, { poll, clientMessageId });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toMatchObject({ signed: false, special: { ...poll, votes: [0, 0] } });
    const q = new Queue(waSendQueueName(id.nx), { connection: redis, prefix });
    const job = await q.getJob(clientMessageId);
    await q.close();
    expect(job?.data).toMatchObject({ poll });
    expect(job?.data.text).toBeUndefined();
    const bad = await ana.post(`/conversations/${c}/messages`, {
      poll: { ...poll, options: [] },
      clientMessageId: randomUUID(),
    });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_poll']);
    const none = await ana.post(`/conversations/${c}/messages`, { clientMessageId: randomUUID() });
    expect([none.statusCode, none.json().error]).toEqual([400, 'invalid_request']);
    await ana.patch('/me/preferences', { signMessages: false });
  });

  it('takes the longest text with the longest signature, and refuses formatting', async () => {
    const ana = api(await login('ana'));
    await ana.patch('/me/preferences', { signMessages: true, signature: 'A'.repeat(40) });
    const c = await newConversation();
    const long = randomUUID();
    const r = await ana.post(`/conversations/${c}/messages`, {
      text: 'x'.repeat(4096),
      clientMessageId: long,
    });
    expect(r.statusCode).toBe(202);
    expect((await sentText(id.nx, long))?.length).toBe(4096 + 44);
    for (const signature of ['*Ana*', 'a_b', 'a\nb', 'x'.repeat(41)]) {
      const bad = await ana.patch('/me/preferences', { signature });
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_signature']);
    }
    await ana.patch('/me/preferences', { signMessages: false, signature: null });
  });
});

describe('who is viewing (criteria 15-18)', () => {
  it('names the others, once per person, and tells only when somebody else is there', async () => {
    const ana = api(await login('ana'));
    const bruno = api(await login('bruno'));
    const c = await newConversation();
    const url = `/conversations/${c}/viewing`;
    const [t1, t2, t3] = [randomUUID(), randomUUID(), randomUUID()];

    const alone = await events(async () => {
      await ana.post(url, { tab: t1 });
      return ana.post(url, { tab: t2 });
    });
    expect(alone.result.json()).toEqual({ viewers: [] });
    expect(alone.seen).toEqual([]);

    const joined = await events(() => bruno.post(url, { tab: t3 }));
    expect(joined.result.json().viewers).toEqual([{ id: id.ana, name: 'Ana' }]);
    expect(joined.seen).toEqual([
      { agencyId: id.agency, companyId: id.x, conversationId: c, kind: 'viewing' },
    ]);
    const beat = await events(() => ana.post(url, { tab: t1 }));
    expect(beat.result.json().viewers).toEqual([{ id: id.bruno, name: 'Bruno' }]);
    expect(beat.seen).toEqual([]);

    // one of two tabs closed: still there
    expect((await events(() => ana.del(`${url}?tab=${t1}`))).seen).toEqual([]);
    const left = await events(() => ana.del(`${url}?tab=${t2}`));
    expect(left.result.statusCode).toBe(204);
    expect(left.seen.map((e) => e.kind)).toEqual(['viewing']);
    expect((await bruno.post(url, { tab: t3 })).json().viewers).toEqual([]);
  });

  it('answers 404 and stores nothing for a conversation of another company', async () => {
    const ana = api(await login('ana'));
    const c = await newConversation(id.ny, id.y);
    const tab = randomUUID();
    expect((await ana.post(`/conversations/${c}/viewing`, { tab })).statusCode).toBe(404);
    expect((await ana.del(`/conversations/${c}/viewing?tab=${tab}`)).statusCode).toBe(404);
    expect(await redis.exists(`inbox:viewing:${c}`)).toBe(0);
  });
});

describe('customer typing (criteria 20, 21)', () => {
  it('queues a watch only for a connected number an admin switched on', async () => {
    const ana = api(await login('ana'));
    const carla = api(await login('carla'));
    const c = await newConversation(id.nx2);
    const look = () => ana.post(`/conversations/${c}/viewing`, { tab: randomUUID() });
    const q = new Queue(waPresenceQueueName(id.nx2), { connection: redis, prefix });
    await look();
    expect(await q.count()).toBe(0);

    expect((await ana.patch(`/numbers/${id.nx2}`, { showTyping: true })).statusCode).toBe(403);
    expect((await carla.patch(`/numbers/${id.ny}`, { showTyping: true })).statusCode).toBe(404);
    expect((await carla.patch(`/numbers/${id.nx2}`, { showTyping: true })).json()).toEqual({
      id: id.nx2,
      showTyping: true,
    });
    expect((await auditOf('number.typing')).map((r) => r.detail)).toEqual([
      { label: 'Entregas', on: true },
    ]);
    await look();
    expect(await q.count()).toBe(0);

    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.waNumbers)
        .set({ status: 'connected' })
        .where(eq(schema.waNumbers.id, id.nx2)),
    );
    await look();
    const jobs = await q.getJobs();
    await q.close();
    expect(jobs.map((j) => j.data)).toEqual([
      expect.objectContaining({
        type: 'wa.presence.watch',
        numberId: id.nx2,
        conversationId: c,
        jids: [expect.stringMatching(/@s\.whatsapp\.net$/)],
      }),
    ]);
  });
});

describe('attendant typing (AD-078)', () => {
  it('shows the customer "typing…" from whoever could answer, renewed at most every 4 s', async () => {
    const ana = api(await login('ana'));
    const c = await newConversation(id.nx);
    const type = (state: string) => ana.post(`/conversations/${c}/typing`, { state });
    const q = new Queue(waPresenceQueueName(id.nx), { connection: redis, prefix });
    // a number that is not connected sends nothing
    expect((await type('composing')).json()).toEqual({ sent: false });
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.waNumbers)
        .set({ status: 'connected' })
        .where(eq(schema.waNumbers.id, id.nx)),
    );
    expect((await type('composing')).json()).toEqual({ sent: true });
    expect((await type('composing')).json()).toEqual({ sent: true });
    expect((await type('paused')).json()).toEqual({ sent: false });
    const jobs = (await q.getJobs()).map((j) => j.data);
    expect(jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'wa.presence',
          state: 'composing',
          to: expect.stringMatching(/@s\.whatsapp\.net$/),
        }),
        expect.objectContaining({ type: 'wa.presence', state: 'paused' }),
      ]),
    );
    expect(jobs).toHaveLength(2);
    // never over the bot or another person
    for (const set of [
      { ownerType: 'bot' as const, ownerUserId: null },
      { ownerType: 'user' as const, ownerUserId: id.bruno },
    ]) {
      await withSystem(owner.db, (tx) =>
        tx.update(schema.conversations).set(set).where(eq(schema.conversations.id, c)),
      );
      await redis.del(`inbox:typing:${c}:${id.ana}`);
      expect((await type('composing')).json()).toEqual({ sent: false });
    }
    expect(await q.count()).toBe(2);
    // a "paused" still takes back what is out, whoever owns it now
    await type('paused');
    expect(await q.count()).toBe(3);
    await q.close();
    expect((await type('typing')).statusCode).toBe(400);
    const other = await newConversation(id.ny, id.y);
    expect(
      (await ana.post(`/conversations/${other}/typing`, { state: 'composing' })).statusCode,
    ).toBe(404);
  });
});

describe('queues (58-inbox-queues)', () => {
  it('admins write them, members read and filter, a conversation moves to one', async () => {
    const carla = api(await login('carla'));
    const ana = api(await login('ana'));
    const body = {
      companyId: id.x,
      name: 'Vendas',
      autoAssign: false,
      maxOpen: 20,
      memberIds: [id.ana],
    };
    expect((await ana.post('/queues', body)).statusCode).toBe(403);
    expect((await ana.get(`/queues/assignees?companyId=${id.x}`)).statusCode).toBe(403);
    const people = (await carla.get(`/queues/assignees?companyId=${id.x}`)).json();
    expect(people.map((p: { name: string }) => p.name)).toEqual(['Ana', 'Bruno', 'Carla']);
    const made = await carla.post('/queues', body);
    expect(made.statusCode).toBe(201);
    const q = made.json();
    expect(q).toMatchObject({
      name: 'Vendas',
      members: [{ id: id.ana, name: 'Ana' }],
      mine: false,
    });
    expect((await carla.post('/queues', body)).json().error).toBe('name_taken');
    const bad = await carla.patch(`/queues/${q.id}`, { maxOpen: 0 });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'invalid_queue']);
    expect((await carla.post('/queues', { ...body, companyId: id.y })).statusCode).toBe(404);
    // the inbox asks with no company
    expect((await ana.get('/queues')).json()).toMatchObject([
      { id: q.id, mine: true, full: false },
    ]);
    expect((await ana.get(`/queues?companyId=${id.y}`)).statusCode).toBe(404);

    const c = await newConversation();
    const { result: moved, seen } = await events(() =>
      ana.post(`/conversations/${c}/queue`, { queueId: q.id }),
    );
    expect(moved.json()).toMatchObject({ status: 'waiting', queue: { id: q.id, name: 'Vendas' } });
    expect(seen).toMatchObject([{ kind: 'conversation', conversationId: c }]);
    const wrong = await ana.post(`/conversations/${c}/queue`, { queueId: randomUUID() });
    expect([wrong.statusCode, wrong.json().error]).toEqual([422, 'invalid_queue']);
    for (const queue of [q.id, 'mine']) {
      const list = (await ana.get(`/conversations?view=all&queue=${queue}`)).json();
      expect(list.items.map((i: { id: string }) => i.id)).toEqual([c]);
    }
    const none = (await ana.get('/conversations?view=all&queue=none')).json();
    expect(none.items.map((i: { id: string }) => i.id)).not.toContain(c);
    expect((await ana.get('/conversations?queue=other')).statusCode).toBe(400);

    expect((await ana.patch(`/numbers/${id.nx}`, { queueId: q.id })).statusCode).toBe(403);
    expect((await carla.patch(`/numbers/${id.nx}`, {})).statusCode).toBe(400);
    expect((await carla.patch(`/numbers/${id.nx}`, { queueId: q.id })).statusCode).toBe(200);
    const numbers = (await ana.get('/numbers')).json();
    expect(numbers.find((n: { id: string }) => n.id === id.nx).queueId).toBe(q.id);
    expect((await auditOf('number.queue')).map((r) => r.detail)).toEqual([
      { label: 'Balcão', queueName: 'Vendas' },
    ]);
    expect((await carla.del(`/queues/${q.id}`)).statusCode).toBe(204);
    expect((await ana.get(`/conversations/${c}`)).json().queue).toBeNull();
  });

  it('presence counts in the active agency; the switch is per person', async () => {
    const ana = api(await login('ana'));
    const me = (await ana.get('/me')).json();
    expect(me.preferences.receiving).toBe(true);
    expect((await ana.post('/me/presence')).statusCode).toBe(204);
    expect(await panelOnline(redis, me.activeAgencyId)).toEqual([id.ana]);
    expect(await panelOnline(redis, me.activeAgencyId, Date.now() + 61_000)).toEqual([]);
    const off = await ana.patch('/me/preferences', { receiving: false });
    expect(off.json().preferences.receiving).toBe(false);
    await ana.patch('/me/preferences', { receiving: true });
  });

  it("the owner's viewing keeps a conversation round-robin gave; a colleague's does not", async () => {
    const ana = api(await login('ana'));
    const bruno = api(await login('bruno'));
    const c = await newConversation();
    await ana.post(`/conversations/${c}/take`);
    const stamp = async () =>
      (
        await withSystem(owner.db, (tx) =>
          tx.select().from(schema.conversations).where(eq(schema.conversations.id, c)),
        )
      )[0]?.autoAssignedAt;
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.conversations)
        .set({ autoAssignedAt: new Date() })
        .where(eq(schema.conversations.id, c)),
    );
    await bruno.post(`/conversations/${c}/viewing`, { tab: randomUUID() });
    expect(await stamp()).toBeInstanceOf(Date);
    await ana.post(`/conversations/${c}/viewing`, { tab: randomUUID() });
    expect(await stamp()).toBeNull();
  });
});
