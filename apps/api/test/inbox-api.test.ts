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
  publishRealtime,
  type RealtimeEvent,
  SUBSCRIBER_REDIS,
  WA_KEYS,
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
    const [x, y, w] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Padaria' }, { name: 'Oficina' }, { name: 'Loja' }])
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
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: ana.id, role: 'agent' },
      { workspaceId: x.id, userId: bruno.id, role: 'agent' },
      { workspaceId: y.id, userId: bruno.id, role: 'agent' },
      { workspaceId: x.id, userId: carla.id, role: 'admin' },
      { workspaceId: w.id, userId: ana.id, role: 'agent' },
    ]);
    const nums = await tx
      .insert(schema.waNumbers)
      .values([
        { workspaceId: x.id, label: 'Balcão' },
        { workspaceId: x.id, label: 'Entregas' },
        { workspaceId: y.id, label: 'Oficina' },
      ])
      .returning();
    Object.assign(id, {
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
    const q = new Queue(waSendQueueName(n), { connection: redis, prefix });
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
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
  };
}

let seq = 0;
async function newConversation(numberId = id.nx, workspaceId = id.x) {
  seq += 1;
  const r = await ingestInbound(appDb.db, {
    workspaceId,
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

describe('login and session (criteria 1-4, 7)', () => {
  it('logs in with any case, sets a safe cookie and stores only the hash', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-proto': 'https' },
      payload: { email: email('ana').toUpperCase(), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(
      /^sb_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/,
    );
    const token = cookie.split(';')[0]?.split('=')[1] as string;
    const rows = await withSystem(owner.db, (tx) => tx.select().from(schema.userSessions));
    expect(rows.some((r) => r.tokenHash.toString('utf8') === token)).toBe(false);
    expect(res.json()).toMatchObject({
      user: { name: 'Ana' },
      workspaces: [{ name: 'Loja' }, { name: 'Padaria' }],
    });
  });

  it('answers the same 401 for a wrong password and an unknown e-mail', async () => {
    const wrong = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: CSRF,
      payload: { email: email('bruno'), password: 'nope nope nope' },
    });
    const unknown = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: CSRF,
      payload: { email: email('nobody'), password: 'nope nope nope' },
    });
    expect([wrong.statusCode, unknown.statusCode]).toEqual([401, 401]);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('throttles 10 failures per IP + e-mail, even with the right password; another IP still works', async () => {
    const attempt = (password: string, ip: string) =>
      app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { ...CSRF, 'x-forwarded-for': ip },
        payload: { email: email('carla'), password },
      });
    for (let i = 0; i < 10; i++)
      expect((await attempt('bad password!', '10.9.9.9')).statusCode).toBe(401);
    const blocked = await attempt(PASSWORD, '10.9.9.9');
    expect([blocked.statusCode, blocked.json()]).toEqual([429, { error: 'too_many_attempts' }]);
    expect((await attempt(PASSWORD, '10.9.9.8')).statusCode).toBe(200);
  });

  it('throttles 30 failures per e-mail whatever the forwarded address', async () => {
    const target = email('bruno');
    for (let i = 0; i < 30; i++) {
      await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { ...CSRF, 'x-forwarded-for': `10.1.${i}.1` },
        payload: { email: target, password: 'bad password!' },
      });
    }
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { ...CSRF, 'x-forwarded-for': '10.200.0.1' },
      payload: { email: target, password: PASSWORD },
    });
    expect(res.statusCode).toBe(429);
    await redis.del(`auth:fail:email:${target}`);
  });

  it('refuses requests without a session and writes without the CSRF header', async () => {
    expect((await app.inject({ method: 'GET', url: '/me' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/me', headers: { cookie: 'sb_session=forged' } }))
        .statusCode,
    ).toBe(401);
    const cookie = await login('ana');
    const conv = await newConversation();
    const res = await app.inject({
      method: 'POST',
      url: `/conversations/${conv}/take`,
      headers: { cookie },
    });
    expect([res.statusCode, res.json()]).toEqual([403, { error: 'csrf' }]);
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, conv)),
    );
    expect(row?.status).toBe('waiting');
  });

  it('logout ends the session', async () => {
    const cookie = await login('ana');
    expect((await api(cookie).post('/auth/logout')).statusCode).toBe(204);
    expect((await api(cookie).get('/me')).statusCode).toBe(401);
  });

  it('shows the workspaces of two former organizations together (118 criterion 2)', async () => {
    const me = (await api(await login('ana')).get('/me')).json();
    expect(me.workspaces).toEqual([
      { id: id.w, name: 'Loja', role: 'agent', isDefault: false },
      { id: id.x, name: 'Padaria', role: 'agent', isDefault: false },
    ]);
  });
});

describe('inbox routes (criteria 5, 12, 16-19, 23, 25-27, 31)', () => {
  it('lists only visible workspaces; another workspace is 404', async () => {
    const mine = await newConversation();
    const other = await newConversation(id.ny, id.y);
    const ana = api(await login('ana'));
    const list = (await ana.get('/conversations?view=all')).json();
    const ids = list.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(other);
    expect((await ana.get(`/conversations/${other}`)).statusCode).toBe(404);
    expect((await ana.post(`/conversations/${other}/take`)).statusCode).toBe(404);
    expect((await ana.get('/conversations?view=bogus')).statusCode).toBe(400);
  });

  it('a reply is stored pending and queued on the conversation number, once per clientMessageId', async () => {
    const conv = await newConversation(id.nx2);
    const ana = api(await login('ana'));
    const clientMessageId = randomUUID();
    const res = await ana.post(`/conversations/${conv}/messages`, {
      text: 'Bom dia!',
      clientMessageId,
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ direction: 'out', status: 'pending', text: 'Bom dia!' });
    const q = new Queue(waSendQueueName(id.nx2), { connection: redis, prefix });
    const job = await q.getJob(clientMessageId);
    expect(job?.data).toMatchObject({
      to: expect.stringMatching(/@s\.whatsapp\.net$/),
      text: 'Bom dia!',
    });
    await job?.remove();
    // a repost while pending re-queues (break H1), without a second row
    await ana.post(`/conversations/${conv}/messages`, { text: 'Bom dia!', clientMessageId });
    expect(await q.getJob(clientMessageId)).toBeTruthy();
    await q.close();
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.messages).where(eq(schema.messages.clientMessageId, clientMessageId)),
    );
    expect(rows).toHaveLength(1);
    const detail = (await ana.get(`/conversations/${conv}`)).json();
    expect(detail).toMatchObject({ status: 'open', owner: { name: 'Ana' } });
  });

  it('refuses a reply on someone else conversation with 409 and the owner name', async () => {
    const conv = await newConversation();
    const ana = api(await login('ana'));
    const bruno = api(await login('bruno'));
    expect((await ana.post(`/conversations/${conv}/take`)).statusCode).toBe(200);
    const taken = await bruno.post(`/conversations/${conv}/take`);
    expect([taken.statusCode, taken.json()]).toEqual([
      409,
      { error: 'already_owned', ownerName: 'Ana' },
    ]);
    const reply = await bruno.post(`/conversations/${conv}/messages`, {
      text: 'oi',
      clientMessageId: randomUUID(),
    });
    expect([reply.statusCode, reply.json().error]).toEqual([409, 'not_owner']);
    const note = await bruno.post(`/conversations/${conv}/messages`, {
      text: 'cliente VIP',
      clientMessageId: randomUUID(),
      note: true,
    });
    expect(note.statusCode).toBe(202);
    expect(note.json()).toMatchObject({
      direction: 'internal',
      kind: 'note',
      author: { name: 'Bruno' },
    });
    expect(
      (
        await bruno.post(`/conversations/${conv}/messages`, {
          text: '',
          clientMessageId: randomUUID(),
        })
      ).statusCode,
    ).toBe(400);
  });

  it('transfer, release and resolve over HTTP, with history in the timeline', async () => {
    const conv = await newConversation();
    const ana = api(await login('ana'));
    const carla = api(await login('carla'));
    await ana.post(`/conversations/${conv}/take`);
    const assignees = (await ana.get(`/conversations/${conv}/assignees`)).json();
    expect(assignees.map((u: { name: string }) => u.name)).toEqual(['Ana', 'Bruno', 'Carla']);
    const t = await ana.post(`/conversations/${conv}/transfer`, { userId: id.bruno });
    expect(t.json()).toMatchObject({ owner: { name: 'Bruno' } });
    expect((await ana.post(`/conversations/${conv}/release`)).statusCode).toBe(403);
    expect((await carla.post(`/conversations/${conv}/release`)).json().status).toBe('waiting');
    expect((await ana.post(`/conversations/${conv}/resolve`)).json().status).toBe('resolved');
    expect((await ana.post(`/conversations/${conv}/resolve`)).statusCode).toBe(409);
    const timeline = (await ana.get(`/conversations/${conv}/messages`)).json();
    expect(
      timeline.items
        .filter((m: { kind: string }) => m.kind === 'event')
        .map((m: { event: { event: string } }) => m.event.event),
    ).toEqual(['take', 'transfer', 'release', 'resolve']);
  });

  it('resolve answers the bot question; the switch and "When resolving" (12-bot-resolve)', async () => {
    const conv = await newConversation();
    const other = await newConversation(id.ny, id.y);
    const ana = api(await login('ana'));
    expect((await ana.get(`/conversations/${conv}`)).json().bot).toEqual({
      available: false,
      off: false,
      agentName: null,
      contactDisabled: false,
    });
    await ana.post(`/conversations/${conv}/take`);
    expect((await ana.post(`/conversations/${conv}/resolve`, { bot: 'sim' })).statusCode).toBe(422);
    const r = await ana.post(`/conversations/${conv}/resolve`, { bot: false });
    expect(r.json()).toMatchObject({ status: 'resolved', bot: { off: true } });
    const on = await ana.put(`/conversations/${conv}/bot`, { on: true });
    expect(on.json().bot.off).toBe(false);
    expect((await ana.put(`/conversations/${conv}/bot`, {})).statusCode).toBe(422);
    expect((await ana.put(`/conversations/${other}/bot`, { on: false })).statusCode).toBe(404);
    const timeline = (await ana.get(`/conversations/${conv}/messages`)).json();
    expect(
      timeline.items
        .filter((m: { kind: string }) => m.kind === 'event')
        .map((m: { event: { event: string } }) => m.event.event),
    ).toEqual(['take', 'resolve', 'bot_off', 'bot_on']);
    const pref = await ana.patch('/me/preferences', { botOnResolve: 'off' });
    expect(pref.json().preferences).toMatchObject({ botOnResolve: 'off' });
    expect((await ana.patch('/me/preferences', {})).statusCode).toBe(400);
    expect((await ana.patch('/me/preferences', { botOnResolve: 'x' })).statusCode).toBe(400);
    await ana.patch('/me/preferences', { botOnResolve: 'ask' });
  });

  it('saves the panel language of the caller only (65-i18n-web criterion 3)', async () => {
    const ana = api(await login('ana'));
    expect((await ana.get('/me')).json().preferences.locale).toBeNull();
    const en = await ana.patch('/me/preferences', { locale: 'en' });
    expect(en.json().preferences.locale).toBe('en');
    expect((await ana.patch('/me/preferences', { locale: 'fr' })).statusCode).toBe(400);
    expect((await ana.get('/me')).json().preferences.locale).toBe('en');
    const others = await owner.db
      .select({ id: schema.users.id, locale: schema.users.locale })
      .from(schema.users);
    expect(others.filter((u) => u.locale !== null)).toHaveLength(1);
    const auto = await ana.patch('/me/preferences', { locale: null });
    expect(auto.json().preferences.locale).toBeNull();
  });

  it('remembers what each person ended of the welcome, one at a time (95-ux-review 13)', async () => {
    const ana = api(await login('ana'));
    const carla = api(await login('carla'));
    expect((await ana.get('/me')).json().preferences.onboarding).toEqual({});
    expect((await ana.patch('/me/preferences', { onboarding: 'x' })).statusCode).toBe(400);
    await Promise.all(
      ['tour', 'steps'].map((k) => ana.patch('/me/preferences', { onboarding: k })),
    );
    const mine = (await ana.get('/me')).json().preferences.onboarding;
    expect(Object.keys(mine).sort()).toEqual(['steps', 'tour']);
    expect((await carla.get('/me')).json().preferences.onboarding).toEqual({});
  });

  it('says the first steps only to who manages, only of what they manage (95-ux-review 14)', async () => {
    const ana = api(await login('ana'));
    const carla = api(await login('carla'));
    expect((await ana.get('/me/first-steps')).statusCode).toBe(403);
    const before = (await carla.get('/me/first-steps')).json();
    expect(before).toMatchObject({ team: true, flow: false });
    // of another workspace, which this admin does not manage
    const flow = { name: 'Outro', flow: { version: 1, start: '', steps: {} } };
    const [y] = await owner.db
      .insert(schema.botAgents)
      .values({ ...flow, workspaceId: id.y })
      .returning();
    expect((await carla.get('/me/first-steps')).json().flow).toBe(false);
    const [x] = await owner.db
      .insert(schema.botAgents)
      .values({ ...flow, workspaceId: id.x })
      .returning();
    expect((await carla.get('/me/first-steps')).json().flow).toBe(true);
    for (const b of [x, y])
      await owner.db.delete(schema.botAgents).where(eq(schema.botAgents.id, b?.id as string));
  });

  it('opening marks read', async () => {
    const conv = await newConversation();
    const ana = api(await login('ana'));
    expect((await ana.post(`/conversations/${conv}/read`)).statusCode).toBe(204);
    expect((await ana.get(`/conversations/${conv}`)).json().unreadCount).toBe(0);
  });
});

describe('numbers (criteria 32-34)', () => {
  it('agents see status only; admins add, start, stop and read the QR', async () => {
    const ana = api(await login('ana'));
    const carla = api(await login('carla'));
    const list = (await ana.get('/numbers')).json();
    expect(list.map((n: { label: string }) => n.label)).toEqual(['Balcão', 'Entregas']);
    expect(list.every((n: { canManage: boolean }) => !n.canManage)).toBe(true);
    expect((await ana.post(`/numbers/${id.nx}/start`)).statusCode).toBe(403);
    expect((await ana.get(`/numbers/${id.nx}/qr`)).statusCode).toBe(403);
    expect((await ana.post('/numbers', { workspaceId: id.x, label: 'Novo' })).statusCode).toBe(403);

    const added = await carla.post('/numbers', { workspaceId: id.x, label: 'Novo' });
    expect(added.statusCode).toBe(201);
    const nudges: string[] = [];
    const sub = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
    await sub.subscribe(WA_KEYS.control);
    sub.on('message', (_c, m) => nudges.push(m));
    const started = await carla.post(`/numbers/${added.json().id}/start`);
    expect(started.json()).toMatchObject({ desiredState: 'running' });
    await new Promise((r) => setTimeout(r, 100));
    expect(nudges).toContain(JSON.stringify({ numberId: added.json().id }));
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.waNumbers)
        .set({ status: 'qr' })
        .where(eq(schema.waNumbers.id, added.json().id)),
    );
    await redis.set(WA_KEYS.qr(added.json().id), '2@abc,def,ghi', 'EX', 60);
    const qr = (await carla.get(`/numbers/${added.json().id}/qr`)).json();
    expect(qr.status).toBe('qr');
    expect(qr.qrSvg).toMatch(/^<svg/);
    expect((await carla.post(`/numbers/${added.json().id}/stop`)).json().desiredState).toBe(
      'stopped',
    );

    // removing it (125-remove-number criteria 2 to 4)
    const removal = `/numbers/${added.json().id}/removal`;
    expect((await ana.get(removal)).statusCode).toBe(403);
    expect((await carla.get(removal)).json()).toMatchObject({
      label: 'Novo',
      phone: null,
      counts: { conversations: 0, open: 0, messages: 0, files: 0 },
      uses: { bot: null, department: null, webhooks: [], store: false },
    });
    nudges.length = 0;
    expect((await carla.post(removal, { label: 'Novo' })).statusCode).toBe(400);
    const changed = await carla.post(removal, { label: 'Old', phone: null });
    expect([changed.statusCode, changed.json().error]).toEqual([409, 'number_changed']);
    expect((await ana.post(removal, { label: 'Novo', phone: null })).statusCode).toBe(403);
    expect((await carla.post(removal, { label: 'Novo', phone: null })).statusCode).toBe(202);
    await expect.poll(() => nudges).toEqual([JSON.stringify({ numberId: added.json().id })]);
    expect((await carla.get('/numbers')).json()).toHaveLength(2);
    expect((await carla.post(`/numbers/${added.json().id}/start`)).statusCode).toBe(404);
    sub.disconnect();
  });
});

describe('realtime (criterion 8)', () => {
  async function stream(cookie: string) {
    const address = app.server.address() as { port: number };
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${address.port}/events`, {
      headers: { cookie },
      signal: ctrl.signal,
    });
    const events: RealtimeEvent[] = [];
    let ended = false;
    const reader = res.body?.getReader();
    (async () => {
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const chunk = await reader?.read();
          if (!chunk || chunk.done) break;
          buf += dec.decode(chunk.value);
          let i = buf.indexOf('\n\n');
          while (i >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block.split('\n').find((l) => l.startsWith('data: '));
            if (data) events.push(JSON.parse(data.slice(6)));
            i = buf.indexOf('\n\n');
          }
        }
      } catch {
        // aborted
      }
      ended = true;
    })();
    return { res, events, ended: () => ended, stop: () => ctrl.abort() };
  }

  const wait = async (check: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('timed out');
  };

  it('forwards only the events of the session workspaces, ids only', async () => {
    expect((await app.inject({ method: 'GET', url: '/events' })).statusCode).toBe(401);
    const ana = await stream(await login('ana'));
    const bruno = await stream(await login('bruno'));
    expect(ana.res.headers.get('content-type')).toMatch(/text\/event-stream/);
    await publishRealtime(redis, {
      workspaceId: id.y,
      kind: 'conversation',
      conversationId: randomUUID(),
    });
    const forX = {
      workspaceId: id.x,
      kind: 'message' as const,
      conversationId: randomUUID(),
    };
    await publishRealtime(redis, forX);
    await wait(() => ana.events.length >= 1 && bruno.events.length >= 2);
    expect(ana.events).toEqual([{ ...forX, companyId: id.x }]);
    expect(bruno.events.map((e) => e.workspaceId)).toEqual([id.y, id.x]);
    ana.stop();
    bruno.stop();
  });

  it('closes the stream after logout and stops a removed member', async () => {
    const cookie = await login('bruno');
    const s = await stream(cookie);
    await api(cookie).post('/auth/logout');
    await wait(() => s.ended());

    const cookie2 = await login('bruno');
    const s2 = await stream(cookie2);
    await withSystem(owner.db, (tx) =>
      tx.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, id.bruno)),
    );
    await wait(() => s2.ended());
    expect((await api(cookie2).get('/conversations')).json().items).toEqual([]);
  });

  it('ends every stream on shutdown, so browsers reconnect to the new instance (AD-030)', async () => {
    const a = await stream(await login('ana'));
    const b = await stream(await login('ana'));
    await wait(() => hub.size >= 2);
    hub.closeAll();
    await wait(() => a.ended() && b.ended());
    expect(hub.size).toBe(0);
  });
});
