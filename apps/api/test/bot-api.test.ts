import { randomBytes } from 'node:crypto';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { REALTIME_CHANNEL, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 11-bot: agent routes, number links, "Test", "Don't use bot" and the human taking a bot
// conversation, through the api against real Postgres and Redis (criteria 1-6, 10, 30, 33-38).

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
const id = { x: '', y: '', other: '', nx: '', ny: '', contact: '', conv: '' };
const email = (n: string) => `${n}-${run}@x.com`;
const events: { kind: string; workspaceId: string; conversationId?: string }[] = [];

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  appDb = createDb(tdb.appUrl, { max: 6 });
  const hash = await hashPassword(PASSWORD);
  await withSystem(owner.db, async (tx) => {
    const [x, y, other] = await tx
      .insert(schema.workspaces)
      .values([{ name: 'Padaria' }, { name: 'Oficina' }, { name: 'Alheia' }])
      .returning();
    if (!x || !y || !other) throw new Error('seed');
    const [ana, bruno, olga] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Olga'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !olga) throw new Error('seed');
    await tx.insert(schema.workspaceMembers).values([
      { workspaceId: x.id, userId: ana.id, role: 'agent' },
      { workspaceId: x.id, userId: bruno.id, role: 'admin' },
      { workspaceId: other.id, userId: olga.id, role: 'admin' },
    ]);
    const [nx, ny] = await tx
      .insert(schema.waNumbers)
      .values([
        { workspaceId: x.id, label: 'Balcão' },
        { workspaceId: y.id, label: 'Oficina' },
      ])
      .returning();
    const [k] = await tx
      .insert(schema.contacts)
      .values({
        workspaceId: x.id,
        name: 'Cliente',
        phone: '5511900000002',
        jid: '5511900000002@s.whatsapp.net',
      })
      .returning();
    const [cv] = await tx
      .insert(schema.conversations)
      .values({
        workspaceId: x.id,
        waNumberId: nx?.id as string,
        contactId: k?.id as string,
        status: 'open',
        ownerType: 'bot',
      })
      .returning();
    Object.assign(id, {
      x: x.id,
      y: y.id,
      other: other.id,
      nx: nx?.id,
      ny: ny?.id,
      contact: k?.id,
      conv: cv?.id,
    });
  });
  await listener.subscribe(REALTIME_CHANNEL);
  listener.on('message', (_ch, raw) => events.push(JSON.parse(raw)));
  app = buildApp({ checks: {}, inbox: { db: appDb.db, redis, queuePrefix: prefix } });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  listener.disconnect();
  redis.disconnect();
  await appDb.close();
  await owner.close();
  await tdb.drop();
});

const CSRF = { 'x-sb-csrf': '1', 'x-sb-names': '3' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.1.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  const send = (method: 'POST' | 'PATCH' | 'PUT') => (url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie, ...CSRF }, payload: payload ?? {} });
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: send('POST'),
    patch: send('PATCH'),
    put: send('PUT'),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 50 && !pred(); i++) await new Promise((r) => setTimeout(r, 20));
};

let agentId = '';

describe('bot agents through the api', () => {
  it('an admin creates an inactive agent with the starter flow; attendants get 403 (2, 37)', async () => {
    const bruno = await as('bruno');
    const ana = await as('ana');
    expect((await ana.post('/bot-agents', { workspaceId: id.x, name: 'Atende' })).statusCode).toBe(
      403,
    );
    expect((await bruno.post('/bot-agents', { workspaceId: id.x, name: '' })).statusCode).toBe(400);
    const res = await bruno.post('/bot-agents', { workspaceId: id.x, name: 'Atende' });
    expect(res.statusCode).toBe(201);
    agentId = res.json().id;
    const got = (await bruno.get(`/bot-agents/${agentId}`)).json();
    expect(got).toMatchObject({
      name: 'Atende',
      active: false,
      canManage: true,
      entry: { mode: 'always' },
    });
    expect(got.flow.start).toBe('ia');
    expect(got).toMatchObject({ numbers: [], groups: [] });
    // attendants read the list without manage rights (criterion 1)
    const list = (await ana.get('/bot-agents')).json();
    expect(list).toMatchObject({ canManage: false, items: [{ id: agentId, active: false }] });
    const audit = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, agentId)),
    );
    expect(audit.map((a) => a.action)).toEqual(['bot_agent.create']);
    // no AI agent in this workspace, so the starter flow waits for one (112-ai-starter-flow); the tests
    // below need a flow that can be saved and turned on
    const steps = {
      oi: { type: 'message', text: 'Obrigado por entrar em contato.', next: 'menu' },
      menu: { type: 'menu', text: 'Escolha', options: [{ label: 'Falar', next: 'fim' }] },
      fim: { type: 'handoff', text: 'Certo, já vou chamar um atendente.' },
    };
    const saved = await bruno.patch(`/bot-agents/${agentId}`, {
      flow: { version: 2, start: 'oi', steps },
    });
    expect(saved.statusCode).toBe(200);
  });

  it('refuses an invalid flow with its problems and an unknown key (4)', async () => {
    const bruno = await as('bruno');
    const bad = await bruno.patch(`/bot-agents/${agentId}`, {
      flow: { version: 1, start: 'a', steps: { a: { type: 'message', text: 'x', next: 'z' } } },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toEqual({
      error: 'invalid_flow',
      problems: [{ stepId: 'a', code: 'missing_step' }],
    });
    expect((await bruno.patch(`/bot-agents/${agentId}`, { nope: 1 })).statusCode).toBe(400);
    expect(
      (await (await as('ana')).patch(`/bot-agents/${agentId}`, { active: true })).statusCode,
    ).toBe(403);
  });

  it('stores a deal step with an owner only while the worker reads it (87-bot-deal-fields 3, 17)', async () => {
    const bruno = await as('bruno');
    const key = 'flow:reads:deal-data';
    const before = await redis.get(key);
    const flow = (deal: object) => ({
      flow: {
        version: 2,
        start: 'd',
        steps: { d: { type: 'deal', title: { from: 'text', text: 'Pedido' }, ...deal } },
      },
    });
    const url = `/bot-agents/${agentId}`;
    const stored = (await bruno.get(url)).json().flow;
    try {
      await redis.del(key);
      const late = await bruno.patch(url, flow({ closeOn: { from: 'days', days: 7 } }));
      expect([late.statusCode, late.json()]).toEqual([503, { error: 'updating' }]);
      expect((await bruno.get(url)).json().flow).toEqual(stored);
      // one without the new keys saves as always
      expect((await bruno.patch(url, flow({}))).statusCode).toBe(200);
      await redis.set(key, '1', 'EX', 90);
      expect(
        (await bruno.patch(url, flow({ closeOn: { from: 'days', days: 7 } }))).statusCode,
      ).toBe(200);
      const bad = await bruno.patch(
        url,
        flow({ fields: [{ key: 'nada', fill: { from: 'text', text: 'x' } }] }),
      );
      expect([bad.statusCode, bad.json()]).toEqual([
        422,
        { error: 'invalid_flow', problems: [{ stepId: 'd', code: 'missing_field' }] },
      ]);
    } finally {
      if (before) await redis.set(key, before, 'EX', 90);
      else await redis.del(key);
      expect((await bruno.patch(url, { flow: stored })).statusCode).toBe(200);
    }
  });

  it('activates and sets entry hours (5, 32)', async () => {
    const bruno = await as('bruno');
    expect((await bruno.patch(`/bot-agents/${agentId}`, { active: true })).statusCode).toBe(200);
    const hours = await bruno.patch(`/bot-agents/${agentId}`, {
      entry: { mode: 'off_hours', timezone: 'America/Sao_Paulo', hours: { '1': ['08:00-18:00'] } },
    });
    expect(hours.statusCode).toBe(200);
    const badTz = await bruno.patch(`/bot-agents/${agentId}`, {
      entry: { mode: 'always', timezone: 'Mars/Base' },
    });
    expect(badTz.statusCode).toBe(400);
  });

  it('a number chooses its one flow (54-number-bot criteria 1, 3, 4)', async () => {
    const bruno = await as('bruno');
    const botOf = async () =>
      ((await bruno.get('/numbers')).json() as { id: string; botAgent: unknown }[]).find(
        (n) => n.id === id.nx,
      )?.botAgent;
    const nowhere = '00000000-0000-4000-8000-000000000000';
    const put = async (who: string, number: string, agent: unknown) =>
      (await (await as(who)).put(`/numbers/${number}/bot`, { agentId: agent })).statusCode;
    // who may not manage the number learns nothing about flows
    expect(await put('ana', id.nx, nowhere)).toBe(403);
    expect(await put('olga', id.nx, nowhere)).toBe(404);
    expect(await put('bruno', id.ny, agentId)).toBe(404);
    expect(await put('bruno', id.nx, undefined)).toBe(400);
    const [foreign] = await withSystem(owner.db, (tx) =>
      tx
        .insert(schema.botAgents)
        .values({ workspaceId: id.y, name: 'De outra', flow: {} })
        .returning(),
    );
    for (const agent of [nowhere, foreign?.id]) {
      const res = await bruno.put(`/numbers/${id.nx}/bot`, { agentId: agent });
      expect([res.statusCode, res.json()]).toEqual([422, { error: 'invalid_agent' }]);
    }
    expect(await botOf()).toBeNull();

    events.length = 0;
    expect(await put('bruno', id.nx, agentId)).toBe(204);
    expect(await botOf()).toEqual({ id: agentId, name: 'Atende', active: true });
    await waitFor(() => events.some((e) => e.kind === 'number'));
    expect(events.some((e) => e.kind === 'number')).toBe(true);
    // a choice that ends a conversation's run tells the inbox
    await withSystem(owner.db, async (tx) => {
      await tx.insert(schema.botRuns).values({
        workspaceId: id.x,
        conversationId: id.conv,
        agentId,
        agentName: 'Atende',
        flowVersion: 1,
        state: { stepId: 'menu', vars: {}, answers: [], retries: 0 },
      });
    });
    events.length = 0;
    expect(await put('bruno', id.nx, null)).toBe(204);
    await waitFor(() => events.some((e) => e.kind === 'message' && e.conversationId === id.conv));
    expect(events.some((e) => e.kind === 'message' && e.conversationId === id.conv)).toBe(true);
    await withSystem(owner.db, (tx) =>
      tx
        .update(schema.conversations)
        .set({ status: 'open', ownerType: 'bot', botHold: false })
        .where(eq(schema.conversations.id, id.conv)),
    );
    expect(await put('bruno', id.nx, agentId)).toBe(204);
    // the page of the flow no longer sets numbers
    const old = await bruno.put(`/bot-agents/${agentId}/numbers`, { numberIds: [] });
    expect(old.statusCode).toBe(404);
    expect((await bruno.get(`/bot-agents/${agentId}`)).json().numbers).toEqual([
      { id: id.nx, label: 'Balcão' },
    ]);

    // the Numbers page shows whether the flow is on, so both switches reach it
    for (const active of [false, true]) {
      events.length = 0;
      await bruno.patch(`/bot-agents/${agentId}`, { active });
      expect(await botOf()).toMatchObject({ active });
      await waitFor(() => events.some((e) => e.kind === 'number'));
      expect(events.some((e) => e.kind === 'number')).toBe(true);
    }
  });

  it('"Test" keeps the department between turns and the departments tell their flows (74-flow-queue-step 11, 13)', async () => {
    const bruno = await as('bruno');
    const made = await bruno.post('/departments', {
      workspaceId: id.x,
      name: 'Suporte',
      autoAssign: false,
      maxOpen: 20,
      memberIds: [],
    });
    expect(made.statusCode).toBe(201);
    const departmentId = made.json().id;
    const flow = {
      version: 2,
      start: 'p',
      steps: {
        p: { type: 'question', text: 'Nome?', save: { to: 'var', name: 'n' }, next: 'f' },
        f: { type: 'department', departmentId },
      },
    };
    const first = await bruno.post('/bot-agents/simulate', { workspaceId: id.x, flow });
    const state = first.json().state;
    // a state that already carries a department, as an AI chat's does
    const r = await bruno.post('/bot-agents/simulate', {
      workspaceId: id.x,
      flow,
      state: { ...state, run: { ...state.run, departmentId } },
      text: 'Bia',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().ended).toEqual({ reason: 'handoff', department: 'Suporte' });
    const bot = (await bruno.post('/bot-agents', { workspaceId: id.x, name: 'Setor' })).json().id;
    expect((await bruno.patch(`/bot-agents/${bot}`, { flow })).statusCode).toBe(200);
    const list = (await bruno.get(`/departments?workspaceId=${id.x}`)).json();
    expect(list).toMatchObject([{ id: departmentId, flows: ['Setor'] }]);
    // the bot of a department (75-queue-bot criterion 1)
    const patch = (botAgentId: unknown) =>
      bruno.patch(`/departments/${departmentId}`, { botAgentId });
    expect((await patch(bot)).json()).toMatchObject({
      id: departmentId,
      bot: { id: bot, name: 'Setor', active: false, entryMode: 'always' },
    });
    const bots = (await bruno.get(`/bot-agents?workspaceId=${id.x}`)).json().items;
    expect(bots.find((b: { id: string }) => b.id === bot).departments).toEqual([
      { id: departmentId, name: 'Suporte' },
    ]);
    const lost = await patch('00000000-0000-4000-8000-00000000dead');
    expect([lost.statusCode, lost.json().error]).toEqual([422, 'invalid_agent']);
    expect((await patch('x')).statusCode).toBe(400);
    // a change that says nothing of the bot keeps it
    expect((await bruno.patch(`/departments/${departmentId}`, { maxOpen: 5 })).json().bot.id).toBe(
      bot,
    );
    expect((await patch(null)).json().bot).toBeNull();
    await bruno.del(`/bot-agents/${bot}`);
    expect((await bruno.del(`/departments/${departmentId}`)).statusCode).toBeLessThan(300);
  });

  it.each([{}, { 'x-sb-names': '2' }])(
    'a page of before uses queues, their flows and their addresses %j (124-departments criterion 6)',
    async (names) => {
      const cookie = await login('bruno');
      const old = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
        app.inject({
          method,
          url,
          headers: { cookie, 'x-sb-csrf': '1', ...names },
          ...(payload ? { payload } : {}),
        });
      const input = { name: 'Old page', autoAssign: false, maxOpen: 20, memberIds: [] };
      const made = await old('POST', '/queues', { workspaceId: id.x, ...input });
      expect(made.statusCode).toBe(201);
      const queueId = made.json().id;
      const bad = await old('PATCH', `/queues/${queueId}`, { maxOpen: 0 });
      expect(bad.json().error).toBe('invalid_queue');
      expect((await old('GET', `/queues/assignees?workspaceId=${id.x}`)).statusCode).toBe(200);

      const flow = {
        version: 2,
        start: 'p',
        steps: {
          p: { type: 'question', text: 'Nome?', save: { to: 'var', name: 'n' }, next: 'f' },
          f: { type: 'queue', queueId },
        },
      };
      const body = { workspaceId: id.x, flow };
      const state = (await old('POST', '/bot-agents/simulate', body)).json().state;
      const end = await old('POST', '/bot-agents/simulate', {
        ...body,
        state: { ...state, run: { ...state.run, queueId } },
        text: 'Bia',
      });
      expect(end.json().ended).toMatchObject({ reason: 'handoff', queue: 'Old page' });
      const bot = (await old('POST', '/bot-agents', { workspaceId: id.x, name: 'Old' })).json().id;
      expect((await old('PATCH', `/bot-agents/${bot}`, { flow })).statusCode).toBe(200);
      expect((await old('GET', `/bot-agents/${bot}`)).json().flow).toEqual(flow);
      const lost = { ...flow, steps: { ...flow.steps, f: { type: 'queue', queueId: '' } } };
      const refused = await old('PATCH', `/bot-agents/${bot}`, { flow: lost });
      expect(refused.json().problems).toEqual([{ stepId: 'f', code: 'missing_queue' }]);

      expect((await old('PATCH', `/numbers/${id.nx}`, { queueId })).json()).toMatchObject({
        queueId,
      });
      const moved = await old('POST', `/conversations/${id.conv}/queue`, { queueId });
      expect(moved.json()).toMatchObject({ queue: { id: queueId } });
      const list = await old('GET', `/conversations?view=all&queue=${queueId}`);
      expect(list.json().items).toMatchObject([{ id: id.conv, queue: { name: 'Old page' } }]);
      const lines = (await old('GET', `/conversations/${id.conv}/messages`)).json().items;
      expect(JSON.stringify(lines)).toContain('"queueName":"Old page"');
      expect(JSON.stringify(lines)).toContain('"event":"queue"');
      await old('DELETE', `/bot-agents/${bot}`);
      expect((await old('DELETE', `/queues/${queueId}`)).statusCode).toBeLessThan(300);
    },
  );

  it('"Test" runs the edited flow and writes nothing; attendants 403 (33, 34, 37)', async () => {
    const bruno = await as('bruno');
    const flow = (await bruno.get(`/bot-agents/${agentId}`)).json().flow;
    const first = await bruno.post('/bot-agents/simulate', { workspaceId: id.x, flow });
    expect(first.statusCode).toBe(200);
    expect(first.json().replies[0]).toContain('Obrigado por entrar em contato.');
    const second = await bruno.post('/bot-agents/simulate', {
      workspaceId: id.x,
      flow,
      state: first.json().state,
      text: '1',
    });
    expect(second.json()).toMatchObject({
      replies: ['Certo, já vou chamar um atendente.'],
      ended: { reason: 'handoff' },
    });
    const invalid = await bruno.post('/bot-agents/simulate', {
      workspaceId: id.x,
      flow: { version: 1, start: 'x', steps: {} },
    });
    expect(invalid.statusCode).toBe(422);
    expect(
      (await (await as('ana')).post('/bot-agents/simulate', { workspaceId: id.x, flow }))
        .statusCode,
    ).toBe(403);
  });

  it('another workspace sees nothing (36)', async () => {
    const olga = await as('olga');
    expect((await olga.get(`/bot-agents/${agentId}`)).statusCode).toBe(404);
    expect((await olga.patch(`/bot-agents/${agentId}`, { active: false })).statusCode).toBe(404);
    expect((await olga.get(`/bot-agents?workspaceId=${id.x}`)).statusCode).toBe(404);
  });

  it('"Don\'t use bot" on a contact ends its run at once and is audited (30, 38)', async () => {
    await withSystem(owner.db, (tx) =>
      tx.insert(schema.botRuns).values({
        workspaceId: id.x,
        conversationId: id.conv,
        agentId,
        agentName: 'Atende',
        flowVersion: 1,
        state: { stepId: 'menu', vars: {}, answers: [], retries: 0 },
      }),
    );
    events.length = 0;
    const ana = await as('ana');
    const res = await ana.patch(`/contacts/${id.contact}`, { botDisabled: true });
    expect(res.statusCode).toBe(200);
    const [k] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.contacts).where(eq(schema.contacts.id, id.contact)),
    );
    expect(k?.botDisabled).toBe(true);
    const [cv] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, id.conv)),
    );
    expect(cv).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    await waitFor(() => events.some((e) => e.kind === 'message' && e.conversationId === id.conv));
    expect(events.some((e) => e.kind === 'contact')).toBe(true);
    const audit = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'contact.bot')),
    );
    expect(audit).toHaveLength(1);
  });

  it('deleting the agent unlinks its numbers (23)', async () => {
    const bruno = await as('bruno');
    expect((await (await as('ana')).del(`/bot-agents/${agentId}`)).statusCode).toBe(403);
    expect((await bruno.del(`/bot-agents/${agentId}`)).statusCode).toBe(204);
    const [n] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, id.nx)),
    );
    expect(n?.botAgentId).toBeNull();
  });
});

describe('33-bot-fixes-reports through the api', () => {
  it('saves the re-entry hours and refuses a bad value with 422 (criterion 12)', async () => {
    const bruno = await as('bruno');
    agentId = (await bruno.post('/bot-agents', { workspaceId: id.x, name: 'Janela' })).json().id;
    const bad = await bruno.patch(`/bot-agents/${agentId}`, { reentryHours: 0 });
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ error: 'invalid_reentry' });
    expect((await bruno.patch(`/bot-agents/${agentId}`, { reentryHours: 6 })).statusCode).toBe(200);
    expect((await bruno.get(`/bot-agents/${agentId}`)).json().reentryHours).toBe(6);
    const daily = { on: true, dailyMessages: 501 };
    const over = await bruno.patch(`/bot-agents/${agentId}`, { continuous: daily });
    expect([over.statusCode, over.json().error]).toEqual([422, 'invalid_daily_messages']);
    const continuous = { on: true, dailyMessages: 40 };
    expect((await bruno.patch(`/bot-agents/${agentId}`, { continuous })).statusCode).toBe(200);
    expect((await bruno.get(`/bot-agents/${agentId}`)).json().continuous).toEqual(continuous);
  });

  it('reports to admins only, per workspace, and refuses bad periods (criteria 14-17)', async () => {
    const bruno = await as('bruno');
    const ok = await bruno.get(`/bot-reports?workspaceId=${id.x}`);
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body).toMatchObject({ workspace: { id: id.x, name: 'Padaria' }, by: 'start' });
    expect(body.totals.runs).toBe(
      body.agents.reduce((n: number, a: { runs: number }) => n + a.runs, 0),
    );
    const custom = await bruno.get(
      `/bot-reports?workspaceId=${id.x}&from=2026-12-01&to=2026-12-07&by=end`,
    );
    expect(custom.json()).toMatchObject({ from: '2026-12-01', to: '2026-12-07', by: 'end' });
    for (const q of ['from=2026-12-07&to=2026-12-01', 'from=2026-12-01', 'days=367', 'by=x']) {
      expect((await bruno.get(`/bot-reports?workspaceId=${id.x}&${q}`)).statusCode).toBe(400);
    }
    expect((await (await as('ana')).get(`/bot-reports?workspaceId=${id.x}`)).statusCode).toBe(403);
    expect((await (await as('olga')).get(`/bot-reports?workspaceId=${id.x}`)).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: `/bot-reports?workspaceId=${id.x}` })).statusCode,
    ).toBe(401);
  });
});

describe('the group bot through the api (25-group-bots criteria 30, 31)', () => {
  it('admins save it, attendants 403, other workspaces 404, 1:1 404, no session 401', async () => {
    const gconv = await withSystem(owner.db, async (tx) => {
      const [g] = await tx
        .insert(schema.waGroups)
        .values({
          workspaceId: id.x,
          waNumberId: id.nx,
          jid: '120363000000009999@g.us',
          subject: 'Clientes',
        })
        .returning();
      const [c] = await tx
        .insert(schema.conversations)
        .values({
          workspaceId: id.x,
          waNumberId: id.nx,
          groupId: g?.id as string,
        })
        .returning();
      return c?.id as string;
    });
    const flow = (
      await (await as('bruno')).post('/bot-agents', { workspaceId: id.x, name: 'Grupo' })
    ).json().id as string;
    const body = {
      agentId: flow,
      keywords: ['preço'],
      participantMode: 'except',
      participants: ['5511999990000@s.whatsapp.net'],
    };
    const bruno = await as('bruno');
    const ana = await as('ana');
    const olga = await as('olga');
    const url = `/conversations/${gconv}/group/bot`;
    expect(
      (await app.inject({ method: 'PUT', url, headers: CSRF, payload: body })).statusCode,
    ).toBe(401);
    expect((await ana.put(url, body)).statusCode).toBe(403);
    expect((await olga.put(url, body)).statusCode).toBe(404);
    expect((await bruno.put(`/conversations/${id.conv}/group/bot`, body)).statusCode).toBe(404);
    expect((await bruno.put(url, { ...body, keywords: ['x'] })).statusCode).toBe(400);
    expect((await bruno.put(url, { ...body, extra: 1 })).statusCode).toBe(400);
    events.length = 0;
    const res = await bruno.put(url, body);
    expect(res.statusCode).toBe(200);
    expect(res.json().bot).toMatchObject({
      agentId: flow,
      agentName: 'Grupo',
      keywords: ['preço'],
    });
    await waitFor(() => events.some((e) => e.conversationId === gconv));
    expect(events.some((e) => e.kind === 'conversation' && e.conversationId === gconv)).toBe(true);
    const panel = (await ana.get(`/conversations/${gconv}/group`)).json();
    expect(panel).toMatchObject({
      canManageBot: false,
      bot: { agentName: 'Grupo', participantMode: 'except' },
    });
    expect((await bruno.get(`/conversations/${gconv}/group`)).json().canManageBot).toBe(true);
  });
});
