import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, type DbHandle, hashPassword, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { REALTIME_CHANNEL, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

// 09-sales: the funnel board, deals, their history, deals of a contact and stage management,
// through the api against real Postgres and Redis.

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
const id = {
  agency: '',
  x: '',
  y: '',
  z: '',
  w: '',
  ox: '',
  ana: '',
  bruno: '',
  carla: '',
  mara: '',
  dora: '',
};
const c = { ana: '', bruno: '', alvaro: '', loose: '', inY: '', inZ: '', inOther: '', inW: '' };
const conv = { ana: '', bruno: '' };
const email = (n: string) => `${n}-${run}@x.com`;
const events: { kind: string; companyId: string; dealId?: string; contactId?: string }[] = [];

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
    const [x, y, z, w, ox] = await tx
      .insert(schema.companies)
      .values([
        { agencyId: a.id, name: 'Padaria' },
        { agencyId: a.id, name: 'Oficina' },
        { agencyId: a.id, name: 'Antiga', status: 'archived' },
        { agencyId: a.id, name: 'Wagner' },
        { agencyId: b.id, name: 'Alheia' },
      ])
      .returning();
    if (!x || !y || !z || !w || !ox) throw new Error('seed');
    const [ana, bruno, carla, mara, dora] = await tx
      .insert(schema.users)
      .values(
        ['Ana', 'Bruno', 'Carla', 'Mara', 'Dora'].map((name) => ({
          name,
          email: email(name.toLowerCase()),
          passwordHash: hash,
        })),
      )
      .returning();
    if (!ana || !bruno || !carla || !mara || !dora) throw new Error('seed');
    await tx.insert(schema.companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: x.id, userId: bruno.id, role: 'admin' },
      { agencyId: a.id, companyId: x.id, userId: dora.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: carla.id, role: 'agent' },
      { agencyId: a.id, companyId: y.id, userId: ana.id, role: 'agent' },
      { agencyId: a.id, companyId: z.id, userId: ana.id, role: 'agent' },
    ]);
    await tx
      .insert(schema.agencyMembers)
      .values({ agencyId: a.id, userId: mara.id, role: 'master' });
    const [nx] = await tx
      .insert(schema.waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Balcão' })
      .returning();
    if (!nx) throw new Error('seed');
    const ins = async (row: typeof schema.contacts.$inferInsert) => {
      const [r] = await tx.insert(schema.contacts).values(row).returning();
      if (!r) throw new Error('seed');
      return r.id;
    };
    const ax = { agencyId: a.id, companyId: x.id };
    c.ana = await ins({
      ...ax,
      name: 'Ana Cliente',
      phone: '5511900000002',
      jid: '5511900000002@s.whatsapp.net',
    });
    c.bruno = await ins({
      ...ax,
      name: 'Bruno Cliente',
      phone: '5511900000003',
      jid: '5511900000003@s.whatsapp.net',
    });
    c.alvaro = await ins({ ...ax, name: 'Álvaro Souza', phone: '5511987654321' });
    c.loose = await ins({ ...ax, name: 'Sem conversa', phone: '5511911111111' });
    c.inY = await ins({ agencyId: a.id, companyId: y.id, name: 'Yara', phone: '5521900000001' });
    c.inZ = await ins({ agencyId: a.id, companyId: z.id, name: 'Zuleica', phone: '5531900000001' });
    c.inW = await ins({ agencyId: a.id, companyId: w.id, name: 'Wanda', phone: '5541900000009' });
    c.inOther = await ins({
      agencyId: b.id,
      companyId: ox.id,
      name: 'Olga',
      phone: '5541900000001',
    });
    const convs = await tx
      .insert(schema.conversations)
      .values([
        {
          ...ax,
          waNumberId: nx.id,
          contactId: c.ana,
          status: 'open',
          ownerType: 'user',
          ownerUserId: ana.id,
        },
        { ...ax, waNumberId: nx.id, contactId: c.bruno },
      ])
      .returning();
    conv.ana = convs[0]?.id ?? '';
    conv.bruno = convs[1]?.id ?? '';
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      z: z.id,
      w: w.id,
      ox: ox.id,
      ana: ana.id,
      bruno: bruno.id,
      carla: carla.id,
      mara: mara.id,
      dora: dora.id,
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

const CSRF = { 'x-sb-csrf': '1' };
const cookies = new Map<string, string>();

async function login(name: string) {
  const cached = cookies.get(name);
  if (cached) return cached;
  const res = await app.inject({
    method: 'POST',
    url: '/auth/login',
    headers: { ...CSRF, 'x-forwarded-for': `10.9.0.${name.length}` },
    payload: { email: email(name), password: PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookie = String(res.headers['set-cookie']).split(';')[0] as string;
  cookies.set(name, cookie);
  return cookie;
}

async function as(name: string) {
  const cookie = await login(name);
  return {
    get: (url: string) => app.inject({ method: 'GET', url, headers: { cookie } }),
    post: (url: string, payload?: unknown) =>
      app.inject({ method: 'POST', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    patch: (url: string, payload?: unknown) =>
      app.inject({ method: 'PATCH', url, headers: { cookie, ...CSRF }, payload: payload ?? {} }),
    del: (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie, ...CSRF } }),
  };
}

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 50 && !pred(); i++) await new Promise((r) => setTimeout(r, 20));
};

type Board = {
  company: { id: string; name: string };
  pipeline: { id: string; name: string };
  canManage: boolean;
  stages: {
    id: string;
    name: string;
    count: number;
    valueCents: number;
    hasMore: boolean;
    items: { id: string; title: string; valueCents: number | null; owner: { id: string } | null }[];
  }[];
};

async function board(name: string, query = ''): Promise<Board> {
  const res = await (await as(name)).get(`/board${query}`);
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function newDeal(name: string, payload: Record<string, unknown>) {
  const res = await (await as(name)).post('/deals', payload);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const auditRows = (targetId: string) =>
  withSystem(owner.db, (tx) =>
    tx.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, targetId)),
  );

describe('S1: the board and creating and moving deals', () => {
  it('creates the default funnel once, even on two first opens at once (2)', async () => {
    const [one, two] = await Promise.all([
      board('mara', `?companyId=${id.w}`),
      board('mara', `?companyId=${id.w}`),
    ]);
    expect(one.pipeline.name).toBe('Funil de vendas');
    expect(one.stages.map((s) => s.name)).toEqual([
      'Novo',
      'Qualificação',
      'Proposta',
      'Negociação',
    ]);
    expect(two.pipeline.id).toBe(one.pipeline.id);
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.pipelines).where(eq(schema.pipelines.companyId, id.w)),
    );
    expect(rows).toHaveLength(1);
    const st = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.stages).where(eq(schema.stages.companyId, id.w)),
    );
    expect(st).toHaveLength(4);
  });

  it('defaults to the first company by name and switches with companyId (6)', async () => {
    const ana = await board('ana');
    expect(ana.company.name).toBe('Oficina');
    const bakery = await board('ana', `?companyId=${id.x}`);
    expect(bakery.company.name).toBe('Padaria');
    expect(bakery.canManage).toBe(false);
    expect((await board('bruno', `?companyId=${id.x}`)).canManage).toBe(true);
  });

  it('answers 404 for a company, deal or stage the caller cannot see (5)', async () => {
    const ana = await as('ana');
    expect((await ana.get(`/board?companyId=${id.w}`)).statusCode).toBe(404);
    expect((await ana.get(`/board?companyId=${id.z}`)).statusCode).toBe(404);
    expect((await ana.get(`/board?companyId=${id.ox}`)).statusCode).toBe(404);
    const wBoard = await board('mara', `?companyId=${id.w}`);
    const dw = await newDeal('mara', { contactId: c.inW, title: 'Do Wagner' });
    expect((await ana.get(`/deals/${dw}`)).statusCode).toBe(404);
    expect((await ana.patch(`/deals/${dw}`, { title: 'x' })).statusCode).toBe(404);
    expect((await ana.get(`/deals?stageId=${wBoard.stages[0]?.id}`)).statusCode).toBe(404);
    expect((await ana.post('/deals', { contactId: c.inOther, title: 'x' })).statusCode).toBe(404);
    expect((await ana.post('/deals', { contactId: c.inZ, title: 'x' })).statusCode).toBe(404);
  });

  it('creates an open deal in the first stage owned by the caller (7)', async () => {
    const before = await board('ana', `?companyId=${id.x}`);
    const dealId = await newDeal('ana', { contactId: c.alvaro, title: '  Bolo de casamento  ' });
    const after = await board('ana', `?companyId=${id.x}`);
    const first = after.stages[0];
    expect(first?.items[0]).toMatchObject({
      id: dealId,
      title: 'Bolo de casamento',
      valueCents: null,
      owner: { id: id.ana },
    });
    expect(first?.count).toBe((before.stages[0]?.count ?? 0) + 1);
    const d = (await (await as('ana')).get(`/deals/${dealId}`)).json();
    expect(d.status).toBe('open');
    expect(d.stage.name).toBe('Novo');
    const rows = await auditRows(dealId);
    expect(rows.map((r) => r.action)).toEqual(['deal.create']);
  });

  it('counts deals per column and sums their values, no value as 0 (3)', async () => {
    const carla = await board('carla');
    const prop = carla.stages[2];
    for (const v of [10000, 50, null]) {
      await newDeal('carla', {
        contactId: c.inY,
        title: `v${v}`,
        valueCents: v,
        stageId: prop?.id,
      });
    }
    const after = (await board('carla')).stages[2];
    expect(after?.count).toBe(3);
    expect(after?.valueCents).toBe(10050);
  });

  it('validates value, owner, stage, conversation and title (8-12)', async () => {
    const ana = await as('ana');
    const post = (p: Record<string, unknown>) =>
      ana.post('/deals', { contactId: c.ana, title: 'T', ...p });
    expect((await post({ valueCents: 0 })).statusCode).toBe(201);
    expect((await post({ valueCents: 99999999999 })).statusCode).toBe(201);
    expect((await post({ valueCents: 100000000000 })).statusCode).toBe(400);
    expect((await post({ valueCents: 12.5 })).statusCode).toBe(400);
    expect((await post({ valueCents: -1 })).statusCode).toBe(400);
    expect((await post({ ownerUserId: id.carla })).json()).toEqual({ error: 'invalid_owner' });
    expect((await post({ ownerUserId: id.mara })).statusCode).toBe(201); // master of the agency
    expect((await post({ ownerUserId: null })).statusCode).toBe(201);
    const yStage = (await board('carla')).stages[0]?.id;
    expect((await post({ stageId: yStage })).json()).toEqual({ error: 'invalid_stage' });
    expect((await post({ conversationId: conv.bruno })).json()).toEqual({
      error: 'invalid_conversation',
    });
    expect((await post({ conversationId: conv.ana })).statusCode).toBe(201);
    expect((await post({ title: '   ' })).statusCode).toBe(400);
    expect((await post({ title: 'x'.repeat(121) })).statusCode).toBe(400);
    expect((await post({ title: 'a\u0000b' })).statusCode).toBe(400);
    expect((await post({ title: 'x'.repeat(120) })).statusCode).toBe(201);
    expect((await post({ surprise: 1 })).statusCode).toBe(400);
  });

  it('moves a deal to another stage, writes deal.move and publishes kind deal (13, 15, 22)', async () => {
    const b = await board('ana', `?companyId=${id.x}`);
    const dealId = await newDeal('ana', { contactId: c.bruno, title: 'Mover' });
    events.length = 0;
    const res = await (await as('ana')).patch(`/deals/${dealId}`, { stageId: b.stages[2]?.id });
    expect(res.statusCode).toBe(200);
    const after = await board('ana', `?companyId=${id.x}`);
    expect(after.stages[2]?.items[0]?.id).toBe(dealId);
    await waitFor(() => events.some((e) => e.dealId === dealId));
    expect(events.find((e) => e.dealId === dealId)).toEqual({
      agencyId: id.agency,
      companyId: id.x,
      kind: 'deal',
      dealId,
      contactId: c.bruno,
    });
    const rows = await auditRows(dealId);
    const move = rows.find((r) => r.action === 'deal.move');
    expect(move?.detail).toEqual({ from: 'Novo', to: 'Proposta' });
  });

  it('shows 50 per column with hasMore, and the next page through /deals (4)', async () => {
    const b = await board('mara', `?companyId=${id.w}`);
    const stage = b.stages[3];
    await withSystem(owner.db, async (tx) => {
      const p = b.pipeline.id;
      await tx.insert(schema.deals).values(
        Array.from({ length: 52 }, (_, i) => ({
          agencyId: id.agency,
          companyId: id.w,
          pipelineId: p,
          stageId: stage?.id ?? '',
          contactId: c.inW,
          title: `Lote ${i}`,
          updatedAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
          // the stage's manual order (48-screen-layout criterion 24): Lote 51 on top
          position: 51 - i,
        })),
      );
    });
    const after = (await board('mara', `?companyId=${id.w}`)).stages[3];
    expect(after?.count).toBe(52);
    expect(after?.items).toHaveLength(50);
    expect(after?.hasMore).toBe(true);
    expect(after?.items[0]?.title).toBe('Lote 51');
    const page2 = (await (await as('mara')).get(`/deals?stageId=${stage?.id}&page=2`)).json();
    expect(page2.items.map((i: { title: string }) => i.title)).toEqual(['Lote 1', 'Lote 0']);
    expect(page2.total).toBe(52);
  });
});

describe('S2: edit, win, lose, reopen and history', () => {
  it('stores only changed fields; a PATCH that changes nothing writes and publishes nothing (18, 22)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Editar', valueCents: 100 });
    await waitFor(() => events.some((e) => e.dealId === dealId));
    await new Promise((r) => setTimeout(r, 50));
    events.length = 0;
    expect(
      (await ana.patch(`/deals/${dealId}`, { title: 'Editar', valueCents: 100 })).statusCode,
    ).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    expect(events.filter((e) => e.dealId === dealId)).toHaveLength(0);
    expect((await auditRows(dealId)).map((r) => r.action)).toEqual(['deal.create']);
    await ana.patch(`/deals/${dealId}`, { valueCents: null, ownerUserId: id.dora });
    const d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.valueCents).toBeNull();
    expect(d.owner).toEqual({ id: id.dora, name: 'Dora', active: true });
    expect(d.title).toBe('Editar');
    const upd = (await auditRows(dealId)).find((r) => r.action === 'deal.update');
    expect(upd?.detail).toEqual({
      changes: { valueCents: { from: 100, to: null }, owner: { from: 'Ana', to: 'Dora' } },
    });
  });

  it('wins, loses with a reason and reopens (19-21)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Status' });
    await ana.patch(`/deals/${dealId}`, { status: 'won' });
    let d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.status).toBe('won');
    expect(d.closedAt).not.toBeNull();
    const open = await board('ana', `?companyId=${id.x}`);
    expect(open.stages.flatMap((s) => s.items).some((i) => i.id === dealId)).toBe(false);
    const won = await board('ana', `?companyId=${id.x}&status=won`);
    expect(won.stages[0]?.items.some((i) => i.id === dealId)).toBe(true);
    await ana.patch(`/deals/${dealId}`, { status: 'open' });
    d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.status).toBe('open');
    expect(d.closedAt).toBeNull();
    await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: '  preço  ' });
    d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.status).toBe('lost');
    expect(d.lostReason).toBe('preço');
    await ana.patch(`/deals/${dealId}`, { status: 'open' });
    d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.lostReason).toBeNull();
    expect(d.stage.name).toBe('Novo');
    const actions = (await auditRows(dealId)).map((r) => r.action);
    expect(actions.filter((a) => a === 'deal.status')).toHaveLength(4);
  });

  it('takes won→lost, and refuses lost→won and a status equal to the current one (21b, PO condition 1)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Transições' });
    expect((await ana.patch(`/deals/${dealId}`, { status: 'open' })).json()).toEqual({
      error: 'invalid_transition',
    });
    await ana.patch(`/deals/${dealId}`, { status: 'won' });
    // a page that still showed it open does not undo the sale somebody closed
    const stale = await ana.patch(`/deals/${dealId}`, { status: 'lost', from: 'open' });
    expect(stale.json()).toEqual({ error: 'invalid_transition' });
    const wl = await ana.patch(`/deals/${dealId}`, {
      status: 'lost',
      from: 'won',
      lostReason: 'x',
    });
    // 111-deal-actions criterion 7
    expect(wl.statusCode).toBe(200);
    expect((await ana.get(`/deals/${dealId}`)).json()).toMatchObject({
      status: 'lost',
      lostReason: 'x',
    });
    const lw = await ana.patch(`/deals/${dealId}`, { status: 'won' });
    expect(lw.json()).toEqual({ error: 'invalid_transition' });
    expect((await ana.get(`/deals/${dealId}`)).json().status).toBe('lost');
  });

  it('accepts a lost reason only when the deal ends lost (20a, PO condition 2)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Motivo' });
    expect((await ana.patch(`/deals/${dealId}`, { lostReason: 'x' })).statusCode).toBe(400);
    expect(
      (await ana.patch(`/deals/${dealId}`, { status: 'won', lostReason: 'x' })).statusCode,
    ).toBe(400);
    expect(
      (await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: '  ' })).statusCode,
    ).toBe(400);
    expect(
      (await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: 'x'.repeat(201) }))
        .statusCode,
    ).toBe(400);
    expect(
      (await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: 'a\u0001' })).statusCode,
    ).toBe(400);
    expect((await ana.get(`/deals/${dealId}`)).json().status).toBe('open');
    expect(
      (await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: 'x'.repeat(200) }))
        .statusCode,
    ).toBe(200);
    expect((await ana.patch(`/deals/${dealId}`, { lostReason: 'outro' })).statusCode).toBe(200);
    expect((await ana.get(`/deals/${dealId}`)).json().lostReason).toBe('outro');
  });

  it('moving a won deal keeps its status and closedAt and writes deal.move (21c, PO condition 3)', async () => {
    const ana = await as('ana');
    const b = await board('ana', `?companyId=${id.x}`);
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Ganho movido' });
    await ana.patch(`/deals/${dealId}`, { status: 'won' });
    const closedAt = (await ana.get(`/deals/${dealId}`)).json().closedAt;
    expect((await ana.patch(`/deals/${dealId}`, { stageId: b.stages[3]?.id })).statusCode).toBe(
      200,
    );
    const d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.status).toBe('won');
    expect(d.closedAt).toBe(closedAt);
    expect(d.stage.name).toBe('Negociação');
    expect((await auditRows(dealId)).some((r) => r.action === 'deal.move')).toBe(true);
  });

  it('filters by mine and searches title, contact name and phone (22a)', async () => {
    const dora = await newDeal('dora', { contactId: c.alvaro, title: 'Pão de queijo' });
    const titles = async (q: string) =>
      (await board('ana', `?companyId=${id.x}${q}`)).stages.flatMap((s) =>
        s.items.map((i) => i.id),
      );
    expect(await titles('&mine=1')).not.toContain(dora);
    expect(
      (await board('dora', `?companyId=${id.x}&mine=1`)).stages
        .flatMap((s) => s.items)
        .every((i) => i.owner?.id === id.dora),
    ).toBe(true);
    expect(await titles('&q=PAO')).toContain(dora);
    expect(await titles(`&q=${encodeURIComponent('alvaro')}`)).toContain(dora);
    expect(await titles('&q=87654')).toContain(dora);
    expect(await titles('&q=87')).not.toContain(dora);
    expect(await titles('&q=queijo%25')).not.toContain(dora);
  });

  it('lists the history newest first (22)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Histórico' });
    await ana.patch(`/deals/${dealId}`, { title: 'Histórico 2' });
    await ana.patch(`/deals/${dealId}`, { status: 'lost', lostReason: 'preço' });
    const res = (await ana.get(`/deals/${dealId}/activity`)).json();
    expect(res.items.map((i: { action: string }) => i.action)).toEqual([
      'deal.status',
      'deal.update',
      'deal.create',
    ]);
    expect(res.items[0]).toMatchObject({
      actorName: 'Ana',
      detail: { from: 'open', to: 'lost', reason: 'preço' },
    });
    expect(res.nextCursor).toBeNull();
  });

  it('keeps an owner who left the company; only a changed owner is validated (9, 32, break H3)', async () => {
    const ana = await as('ana');
    const dealId = await newDeal('ana', {
      contactId: c.ana,
      title: 'Dono saiu',
      ownerUserId: id.dora,
    });
    const other = await newDeal('ana', { contactId: c.ana, title: 'Outro' });
    await withSystem(owner.db, (tx) =>
      tx
        .delete(schema.companyMembers)
        .where(
          and(eq(schema.companyMembers.userId, id.dora), eq(schema.companyMembers.companyId, id.x)),
        ),
    );
    expect((await ana.patch(`/deals/${dealId}`, { title: 'Dono saiu 2' })).statusCode).toBe(200);
    expect((await ana.patch(`/deals/${dealId}`, { ownerUserId: id.dora })).statusCode).toBe(200);
    const d = (await ana.get(`/deals/${dealId}`)).json();
    expect(d.owner).toEqual({ id: id.dora, name: 'Dora', active: false });
    expect(d.assignees.some((u: { id: string }) => u.id === id.dora)).toBe(false);
    expect((await ana.patch(`/deals/${other}`, { ownerUserId: id.dora })).json()).toEqual({
      error: 'invalid_owner',
    });
    await withSystem(owner.db, (tx) =>
      tx
        .insert(schema.companyMembers)
        .values({ agencyId: id.agency, companyId: id.x, userId: id.dora, role: 'agent' }),
    );
  });
});

describe('S9: manual deal order (48-screen-layout criteria 24-31, 33)', () => {
  const ids = async (stage: number) =>
    ((await board('mara', `?companyId=${id.w}`)).stages[stage]?.items ?? []).map((i) => i.id);
  const stageId = async (stage: number) =>
    (await board('mara', `?companyId=${id.w}`)).stages[stage]?.id ?? '';

  it('puts new deals on top and moves one after a sibling without touching it otherwise (25, 26, 29, 33)', async () => {
    const s1 = await stageId(1);
    const a = await newDeal('mara', { contactId: c.inW, title: 'Ordem A', stageId: s1 });
    const b = await newDeal('mara', { contactId: c.inW, title: 'Ordem B', stageId: s1 });
    const d = await newDeal('mara', { contactId: c.inW, title: 'Ordem C', stageId: s1 });
    expect((await ids(1)).slice(0, 3)).toEqual([d, b, a]);
    const mara = await as('mara');
    const before = (await mara.get(`/deals/${d}`)).json();
    events.length = 0;
    const res = await mara.patch(`/deals/${d}`, { after: a });
    expect(res.statusCode, res.body).toBe(200);
    expect((await ids(1)).slice(0, 3)).toEqual([b, a, d]);
    const after = (await mara.get(`/deals/${d}`)).json();
    expect(after.updatedAt).toBe(before.updatedAt);
    expect((await auditRows(d)).map((r) => r.action)).toEqual(['deal.create']);
    await waitFor(() => events.some((e) => e.dealId === d));
    expect(events.find((e) => e.dealId === d)?.kind).toBe('deal');
    // between two siblings, then first
    expect((await mara.patch(`/deals/${d}`, { after: b })).statusCode).toBe(200);
    expect((await ids(1)).slice(0, 3)).toEqual([b, d, a]);
    expect((await mara.patch(`/deals/${a}`, { after: null })).statusCode).toBe(200);
    expect((await ids(1)).slice(0, 3)).toEqual([a, b, d]);
  });

  it('moves to another stage at a place, or on top with stageId alone, and writes deal.move (27, 29)', async () => {
    const [s1, s2] = [await stageId(1), await stageId(2)];
    const x = await newDeal('mara', { contactId: c.inW, title: 'Destino X', stageId: s2 });
    const y = await newDeal('mara', { contactId: c.inW, title: 'Destino Y', stageId: s2 });
    const m = await newDeal('mara', { contactId: c.inW, title: 'Mover M', stageId: s1 });
    const mara = await as('mara');
    expect((await mara.patch(`/deals/${m}`, { stageId: s2, after: y })).statusCode).toBe(200);
    expect((await ids(2)).slice(0, 3)).toEqual([y, m, x]);
    expect((await auditRows(m)).map((r) => r.action)).toEqual(['deal.create', 'deal.move']);
    const n = await newDeal('mara', { contactId: c.inW, title: 'Mover N', stageId: s1 });
    expect((await mara.patch(`/deals/${n}`, { stageId: s2 })).statusCode).toBe(200);
    expect((await ids(2))[0]).toBe(n);
  });

  it('refuses itself with 400, a sibling gone, elsewhere or of another company with 409 (30, 31)', async () => {
    const [s1, s2] = [await stageId(1), await stageId(2)];
    const p = await newDeal('mara', { contactId: c.inW, title: 'Recusa P', stageId: s1 });
    const q = await newDeal('mara', { contactId: c.inW, title: 'Recusa Q', stageId: s2 });
    const mara = await as('mara');
    const order = await ids(1);
    const self = await mara.patch(`/deals/${p}`, { after: p });
    expect(self.statusCode).toBe(400);
    const elsewhere = await mara.patch(`/deals/${p}`, { after: q });
    expect(elsewhere.statusCode).toBe(409);
    expect(elsewhere.json()).toEqual({ error: 'order_changed' });
    expect((await mara.del(`/deals/${q}`)).statusCode).toBe(204);
    expect((await mara.patch(`/deals/${p}`, { stageId: s2, after: q })).statusCode).toBe(409);
    expect(await ids(1)).toEqual(order);
    // ana sees only company X: a deal of company W is as good as missing
    const mine = await newDeal('ana', { contactId: c.alvaro, title: 'Da Ana' });
    const res = await (await as('ana')).patch(`/deals/${mine}`, { after: p });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'order_changed' });
  });

  it('renumbers a stage whose neighbours are too close and still lands where asked (28)', async () => {
    const s3 = await stageId(3);
    const [e, f, g] = [
      await newDeal('mara', { contactId: c.inW, title: 'Junto E', stageId: s3 }),
      await newDeal('mara', { contactId: c.inW, title: 'Junto F', stageId: s3 }),
      await newDeal('mara', { contactId: c.inW, title: 'Junto G', stageId: s3 }),
    ];
    // E and F right next to each other, G anywhere after: G moves between them
    await withSystem(owner.db, async (tx) => {
      await tx.update(schema.deals).set({ position: -1000 }).where(eq(schema.deals.id, e));
      await tx
        .update(schema.deals)
        .set({ position: -1000 + 1e-12 })
        .where(eq(schema.deals.id, f));
    });
    const res = await (await as('mara')).patch(`/deals/${g}`, { after: e });
    expect(res.statusCode, res.body).toBe(200);
    expect((await ids(3)).slice(0, 3)).toEqual([e, g, f]);
  });
});

describe('S3: deals of a contact', () => {
  it('lists the contact deals, open first then newest change (23, 24)', async () => {
    const ana = await as('ana');
    const won = await newDeal('ana', { contactId: c.loose, title: 'A ganho' });
    await ana.patch(`/deals/${won}`, { status: 'won' });
    const older = await newDeal('ana', { contactId: c.loose, title: 'B aberto antigo' });
    const newer = await newDeal('ana', { contactId: c.loose, title: 'C aberto novo' });
    const res = (await ana.get(`/deals?contactId=${c.loose}`)).json();
    expect(res.items.map((i: { id: string }) => i.id)).toEqual([newer, older, won]);
    expect((await (await as('carla')).get(`/deals?contactId=${c.loose}`)).statusCode).toBe(404);
    expect((await ana.get('/deals')).statusCode).toBe(400);
  });

  it('counts the open deals of a contact over every page (32-chat-deals-ids 1)', async () => {
    const b = await board('ana', `?companyId=${id.x}`);
    const stageId = b.stages[0]?.id ?? '';
    const contactId = await withSystem(owner.db, async (tx) => {
      const [ct] = await tx
        .insert(schema.contacts)
        .values({ agencyId: id.agency, companyId: id.x, name: 'Atacado', phone: '5511933333333' })
        .returning();
      const base = {
        agencyId: id.agency,
        companyId: id.x,
        pipelineId: b.pipeline.id,
        stageId,
        contactId: ct?.id ?? '',
      };
      await tx.insert(schema.deals).values([
        ...Array.from({ length: 52 }, (_, i) => ({ ...base, title: `Aberto ${i}` })),
        ...Array.from({ length: 3 }, (_, i) => ({
          ...base,
          title: `Ganho ${i}`,
          status: 'won' as const,
          closedAt: new Date(),
        })),
      ]);
      return ct?.id ?? '';
    });
    const ana = await as('ana');
    const first = (await ana.get(`/deals?contactId=${contactId}`)).json();
    expect(first).toMatchObject({ total: 55, openTotal: 52, page: 1, pageSize: 50 });
    expect(first.items).toHaveLength(50);
    const second = (await ana.get(`/deals?contactId=${contactId}&page=2`)).json();
    expect(second).toMatchObject({ total: 55, openTotal: 52, page: 2 });
    expect(second.items).toHaveLength(5);
    const ids = new Set([...first.items, ...second.items].map((i: { id: string }) => i.id));
    expect(ids.size).toBe(55);
    // the same filters as `total`: only won deals asked for, none of them open
    const won = (await ana.get(`/deals?contactId=${contactId}&status=won`)).json();
    expect(won).toMatchObject({ total: 3, openTotal: 0 });
  });

  it('filters the board and a stage page by the contact id, never by text (10: 13a)', async () => {
    const mine = await newDeal('bruno', {
      contactId: c.alvaro,
      title: 'Filtro do Álvaro',
      valueCents: 700,
    });
    await newDeal('bruno', { contactId: c.bruno, title: 'Álvaro no título, outro contato' });
    const b = await board('bruno', `?companyId=${id.x}&contact=${c.alvaro}`);
    const all = b.stages.flatMap((s) => s.items);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((i) => i.id === mine || i.title !== 'Álvaro no título, outro contato')).toBe(
      true,
    );
    expect(all.map((i) => i.id)).toContain(mine);
    const bruno = await as('bruno');
    const contactDeals = (await bruno.get(`/deals?contactId=${c.alvaro}&status=open`)).json();
    const total = b.stages.reduce((n, s) => n + s.count, 0);
    expect(total).toBe(contactDeals.total);
    const first = b.stages.find((s) => s.items.some((i) => i.id === mine));
    const page = (await bruno.get(`/deals?stageId=${first?.id}&contact=${c.alvaro}`)).json();
    expect(page.items.every((i: { contact: { id: string } }) => i.contact.id === c.alvaro)).toBe(
      true,
    );
    // a contact of another company: empty stages, never someone else's deals
    const other = await board('bruno', `?companyId=${id.x}&contact=${c.inY}`);
    expect(other.stages.every((s) => s.count === 0 && s.items.length === 0)).toBe(true);
    expect((await bruno.get(`/board?companyId=${id.x}&contact=abc`)).statusCode).toBe(400);
  });

  it('creates a deal from the chat for a company with no funnel yet (25, 26)', async () => {
    const fresh = await withSystem(owner.db, async (tx) => {
      const [co] = await tx
        .insert(schema.companies)
        .values({ agencyId: id.agency, name: 'Nova' })
        .returning();
      const [ct] = await tx
        .insert(schema.contacts)
        .values({
          agencyId: id.agency,
          companyId: co?.id ?? '',
          name: 'Nina',
          phone: '5511922222222',
        })
        .returning();
      return { co: co?.id ?? '', ct: ct?.id ?? '' };
    });
    const dealId = await newDeal('mara', { contactId: fresh.ct, title: 'Nina' });
    const d = (await (await as('mara')).get(`/deals/${dealId}`)).json();
    expect(d.stage.name).toBe('Novo');
    expect(d.stages).toHaveLength(4);
  });

  it('refuses to delete a contact that has a deal (34)', async () => {
    await newDeal('bruno', { contactId: c.loose, title: 'Bloqueia' });
    const bruno = await as('bruno');
    const page = (await bruno.get(`/contacts/${c.loose}`)).json();
    expect(page.canDelete).toBe(false);
    const res = await bruno.del(`/contacts/${c.loose}`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'contact_has_deals' });
  });

  it('never queues anything nor changes the conversation (35)', async () => {
    const before = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, conv.ana)),
    );
    const b = await board('bruno', `?companyId=${id.x}`);
    const bruno = await as('bruno');
    const dealId = await newDeal('bruno', {
      contactId: c.ana,
      title: 'Sem fila',
      conversationId: conv.ana,
    });
    await bruno.patch(`/deals/${dealId}`, { stageId: b.stages[1]?.id });
    await bruno.patch(`/deals/${dealId}`, { status: 'won' });
    expect((await bruno.del(`/deals/${dealId}`)).statusCode).toBe(204);
    const after = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, conv.ana)),
    );
    expect(after).toEqual(before);
    expect(await redis.keys(`${prefix}*`)).toEqual([]);
  });
});

describe('S4: stages', () => {
  it('lists the stages alone for a member of the company (57-flow-deal-step 2)', async () => {
    const ana = await as('ana');
    const r = await ana.get(`/companies/${id.x}/stages`);
    const b = await board('ana', `?companyId=${id.x}`);
    expect(r.json()).toEqual({ stages: b.stages.map((s) => ({ id: s.id, name: s.name })) });
    const mara = await as('mara');
    expect((await mara.get(`/companies/${randomUUID()}/stages`)).statusCode).toBe(404);
    const bruno = await as('bruno');
    expect((await bruno.get(`/companies/${id.y}/stages`)).statusCode).toBe(404);
  });

  it('lets only admins and masters manage stages and delete deals (27, 31)', async () => {
    const b = await board('ana', `?companyId=${id.x}`);
    const ana = await as('ana');
    expect((await ana.post('/stages', { pipelineId: b.pipeline.id, name: 'X' })).statusCode).toBe(
      403,
    );
    expect((await ana.patch(`/stages/${b.stages[0]?.id}`, { name: 'X' })).statusCode).toBe(403);
    expect((await ana.del(`/stages/${b.stages[0]?.id}`)).statusCode).toBe(403);
    const dealId = await newDeal('ana', { contactId: c.ana, title: 'Excluir' });
    expect((await ana.get(`/deals/${dealId}`)).json().canDelete).toBe(false);
    expect((await ana.del(`/deals/${dealId}`)).statusCode).toBe(403);
    const bruno = await as('bruno');
    expect((await bruno.get(`/deals/${dealId}`)).json().canDelete).toBe(true);
    expect((await bruno.del(`/deals/${dealId}`)).statusCode).toBe(204);
    expect((await auditRows(dealId)).map((r) => r.action)).toContain('deal.delete');
    expect((await bruno.get(`/deals/${dealId}`)).statusCode).toBe(404);
    expect(await (await board('ana', `?companyId=${id.x}`)).stages.map((s) => s.name)).toEqual(
      b.stages.map((s) => s.name),
    );
  });

  it('adds, renames and moves stages with unique names and a limit of 20 (28, 30)', async () => {
    const b = await board('mara', `?companyId=${id.y}`);
    const mara = await as('mara');
    const created = await mara.post('/stages', { pipelineId: b.pipeline.id, name: 'Fechamento' });
    expect(created.statusCode).toBe(201);
    const sid = created.json().id;
    expect(
      (await mara.post('/stages', { pipelineId: b.pipeline.id, name: 'proposta' })).json(),
    ).toEqual({ error: 'stage_exists' });
    expect((await mara.patch(`/stages/${sid}`, { name: 'NOVO' })).json()).toEqual({
      error: 'stage_exists',
    });
    await mara.patch(`/stages/${sid}`, { name: 'Fechar' });
    await mara.patch(`/stages/${sid}`, { move: 'left' });
    const names = (await board('mara', `?companyId=${id.y}`)).stages.map((s) => s.name);
    expect(names).toEqual(['Novo', 'Qualificação', 'Proposta', 'Fechar', 'Negociação']);
    const actions = (await auditRows(sid)).map((r) => r.action).sort();
    expect(actions).toEqual(['stage.create', 'stage.update', 'stage.update']);
    for (let i = 0; i < 15; i++) {
      expect(
        (await mara.post('/stages', { pipelineId: b.pipeline.id, name: `E${i}` })).statusCode,
      ).toBe(201);
    }
    const over = await mara.post('/stages', { pipelineId: b.pipeline.id, name: 'E21' });
    expect(over.statusCode).toBe(422);
    expect(over.json()).toEqual({ error: 'limit_reached', limit: 'stages' });
  });

  it('refuses to delete a stage with deals or the last stage (29)', async () => {
    const b = await board('mara', `?companyId=${id.y}`);
    const mara = await as('mara');
    const prop = b.stages.find((s) => s.name === 'Proposta');
    const res = await mara.del(`/stages/${prop?.id}`);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'stage_not_empty', count: 3 });
    const empty = b.stages.find((s) => s.name === 'E0');
    expect((await mara.del(`/stages/${empty?.id}`)).statusCode).toBe(204);
    expect((await auditRows(empty?.id ?? '')).map((r) => r.action)).toContain('stage.delete');
  });

  it('serialises concurrent stage writes on one funnel (28a, break H1)', async () => {
    const fresh = await withSystem(owner.db, async (tx) => {
      const [co] = await tx
        .insert(schema.companies)
        .values({ agencyId: id.agency, name: 'Concorrida' })
        .returning();
      return co?.id ?? '';
    });
    const b = await board('mara', `?companyId=${fresh}`);
    const mara = await as('mara');
    // delete down to two empty stages, then delete both at once
    await mara.del(`/stages/${b.stages[0]?.id}`);
    await mara.del(`/stages/${b.stages[1]?.id}`);
    const [r1, r2] = await Promise.all([
      mara.del(`/stages/${b.stages[2]?.id}`),
      mara.del(`/stages/${b.stages[3]?.id}`),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([204, 409]);
    expect([r1, r2].find((r) => r.statusCode === 409)?.json()).toEqual({ error: 'last_stage' });
    expect((await board('mara', `?companyId=${fresh}`)).stages).toHaveLength(1);
    for (let i = 0; i < 18; i++)
      await mara.post('/stages', { pipelineId: b.pipeline.id, name: `S${i}` });
    const [a1, a2] = await Promise.all([
      mara.post('/stages', { pipelineId: b.pipeline.id, name: 'A' }),
      mara.post('/stages', { pipelineId: b.pipeline.id, name: 'B' }),
    ]);
    expect([a1.statusCode, a2.statusCode].sort()).toEqual([201, 422]);
    expect((await board('mara', `?companyId=${fresh}`)).stages).toHaveLength(20);
  });

  it('places a stage after another by id, refusing stale and invalid targets (41-base-components 5-7)', async () => {
    const fresh = await withSystem(owner.db, async (tx) => {
      const [co] = await tx
        .insert(schema.companies)
        .values({ agencyId: id.agency, name: 'Ordenada' })
        .returning();
      return co?.id ?? '';
    });
    const b = await board('mara', `?companyId=${fresh}`);
    const mara = await as('mara');
    const [a, bb, cc, d] = b.stages.map((s) => s.id);
    const names = async () =>
      (await board('mara', `?companyId=${fresh}`)).stages.map((s) => s.name);
    // D first
    expect((await mara.patch(`/stages/${d}`, { after: null })).statusCode).toBe(200);
    expect(await names()).toEqual(['Negociação', 'Novo', 'Qualificação', 'Proposta']);
    // A last
    expect((await mara.patch(`/stages/${a}`, { after: cc })).statusCode).toBe(200);
    expect(await names()).toEqual(['Negociação', 'Qualificação', 'Proposta', 'Novo']);
    const rows = (await auditRows(a ?? '')).filter((r) => r.action === 'stage.update');
    expect(rows.map((r) => r.detail)).toEqual([{ name: 'Novo', after: 'Proposta' }]);
    // already there: nothing changes, no audit row
    expect((await mara.patch(`/stages/${bb}`, { after: d })).statusCode).toBe(200);
    expect((await auditRows(bb ?? '')).filter((r) => r.action === 'stage.update')).toEqual([]);
    // invalid: itself, not a uuid, together with move
    for (const body of [{ after: d }, { after: 'x' }, { after: null, move: 'left' }]) {
      const res = await mara.patch(`/stages/${d}`, body);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_request' });
    }
    // a stage of another funnel, or one deleted meanwhile: 409, order unchanged
    const other = (await board('mara', `?companyId=${id.y}`)).stages[0]?.id;
    expect((await mara.patch(`/stages/${bb}`, { after: other })).json()).toEqual({
      error: 'order_changed',
    });
    expect((await mara.del(`/stages/${cc}`)).statusCode).toBe(204);
    const stale = await mara.patch(`/stages/${bb}`, { after: cc });
    expect(stale.statusCode).toBe(409);
    expect(await names()).toEqual(['Negociação', 'Qualificação', 'Novo']);
    // a company agent: 403, like a rename
    const x = await board('ana', `?companyId=${id.x}`);
    expect(
      (await (await as('ana')).patch(`/stages/${x.stages[1]?.id}`, { after: null })).statusCode,
    ).toBe(403);
  });

  it('lists the company assignees for the owner select', async () => {
    const res = await (await as('ana')).get(`/companies/${id.x}/assignees`);
    expect(res.json().map((u: { name: string }) => u.name)).toEqual([
      'Ana',
      'Bruno',
      'Dora',
      'Mara',
    ]);
    expect((await (await as('carla')).get(`/companies/${id.x}/assignees`)).statusCode).toBe(404);
  });
});

describe('several funnels, dates and deal fields (63-sales-pipelines)', () => {
  let co = '';
  let contact = '';
  let main = '';
  let second = '';

  beforeAll(async () => {
    await withSystem(owner.db, async (tx) => {
      const [row] = await tx
        .insert(schema.companies)
        .values({ agencyId: id.agency, name: 'Vários' })
        .returning();
      co = row?.id ?? '';
      await tx.insert(schema.companyMembers).values([
        { agencyId: id.agency, companyId: co, userId: id.ana, role: 'agent' },
        { agencyId: id.agency, companyId: co, userId: id.bruno, role: 'admin' },
      ]);
      const [k] = await tx
        .insert(schema.contacts)
        .values({ agencyId: id.agency, companyId: co, name: 'Vera' })
        .returning();
      contact = k?.id ?? '';
    });
    main = (await board('bruno', `?companyId=${co}`)).pipeline.id;
  });

  it('creates, changes and deletes funnels, with an event without ids (1-4, Surface)', async () => {
    const bruno = await as('bruno');
    events.length = 0;
    const made = await bruno.post('/pipelines', { companyId: co, name: 'Pós-venda' });
    expect(made.statusCode).toBe(201);
    second = made.json().id;
    await waitFor(() => events.length > 0);
    expect(events).toEqual([expect.objectContaining({ kind: 'deal', companyId: co })]);
    expect(events[0]?.dealId).toBeUndefined();
    const again = await bruno.post('/pipelines', { companyId: co, name: 'pós-venda' });
    expect([again.statusCode, again.json()]).toEqual([409, { error: 'pipeline_exists' }]);
    for (const bad of [{ companyId: co }, { companyId: co, name: '' }]) {
      expect((await bruno.post('/pipelines', bad)).statusCode).toBe(400);
    }
    expect((await bruno.patch(`/pipelines/${second}`, { name: 'Depois' })).statusCode).toBe(200);
    // only "make it the default" exists
    expect((await bruno.patch(`/pipelines/${main}`, { isDefault: false })).statusCode).toBe(400);
    const gone = await bruno.patch(`/pipelines/${second}`, { after: id.x });
    expect([gone.statusCode, gone.json()]).toEqual([409, { error: 'order_changed' }]);
    const kept = await bruno.del(`/pipelines/${main}`);
    expect([kept.statusCode, kept.json()]).toEqual([409, { error: 'default_pipeline' }]);

    const d = await newDeal('ana', { contactId: contact, title: 'P', pipelineId: second });
    const full = await bruno.del(`/pipelines/${second}`);
    expect([full.statusCode, full.json()]).toEqual([
      409,
      { error: 'pipeline_not_empty', open: 1, won: 0, lost: 0 },
    ]);
    const usage = await bruno.get(`/pipelines/${second}/usage`);
    expect(usage.json()).toEqual({ deals: { open: 1, won: 0, lost: 0 }, flows: [] });
    expect((await bruno.del(`/deals/${d}`)).statusCode).toBe(204);
  });

  it('a member reads funnels and changes none; others see nothing (Surface)', async () => {
    const ana = await as('ana');
    const list = await ana.get(`/companies/${co}/pipelines`);
    expect(list.json()).toMatchObject({
      canManage: false,
      pipelines: [
        { id: main, isDefault: true, stages: [{ name: 'Novo' }, {}, {}, {}] },
        { id: second, name: 'Depois', isDefault: false },
      ],
    });
    const tries = (who: Awaited<ReturnType<typeof as>>) =>
      Promise.all([
        who.post('/pipelines', { companyId: co, name: 'N' }),
        who.patch(`/pipelines/${second}`, { name: 'N' }),
        who.del(`/pipelines/${second}`),
        who.get(`/pipelines/${second}/usage`),
        who.post('/deal-fields', { companyId: co, key: 'k', label: 'K', type: 'text' }),
      ]).then((rs) => rs.map((r) => r.statusCode));
    expect(await tries(ana)).toEqual([403, 403, 403, 403, 403]);
    const carla = await as('carla');
    expect(await tries(carla)).toEqual([404, 404, 404, 404, 404]);
    expect((await carla.get(`/companies/${co}/pipelines`)).statusCode).toBe(404);
    // the panel of the previous release still reads the default funnel's stages
    expect((await ana.get(`/companies/${co}/stages`)).json().stages).toHaveLength(4);
  });

  it('the board and the new deal take a funnel, an owner and a date (5, 8, 9)', async () => {
    const ana = await as('ana');
    const d = await newDeal('ana', {
      contactId: contact,
      title: 'Com data',
      pipelineId: second,
      ownerUserId: id.bruno,
      expectedCloseOn: '2020-02-29',
    });
    const b = (await ana.get(`/board?companyId=${co}&pipelineId=${second}`)).json();
    expect(b.pipelines).toEqual([
      { id: main, name: 'Funil de vendas', isDefault: true, count: 0 },
      { id: second, name: 'Depois', isDefault: false, count: 1 },
    ]);
    expect(b.stages[0].items[0]).toMatchObject({
      id: d,
      pipeline: { id: second, name: 'Depois', isDefault: false },
      expectedCloseOn: '2020-02-29',
      late: true,
      owner: { id: id.bruno },
    });
    const none = await ana.get(`/board?companyId=${co}&pipelineId=${id.x}`);
    expect([none.statusCode, none.json()]).toEqual([404, { error: 'pipeline_not_found' }]);
    const bad = async (over: object) => {
      const r = await ana.post('/deals', { contactId: contact, title: 'T', ...over });
      return [r.statusCode, r.json().error];
    };
    expect(await bad({ expectedCloseOn: '2027-02-30' })).toEqual([400, 'invalid_request']);
    expect(await bad({ pipelineId: id.x })).toEqual([422, 'invalid_pipeline']);
    expect(await bad({ pipelineId: main, stageId: b.stages[0].id })).toEqual([
      422,
      'invalid_pipeline',
    ]);
    const cleared = await ana.patch(`/deals/${d}`, { expectedCloseOn: null });
    expect(cleared.statusCode).toBe(200);
    expect((await ana.get(`/deals/${d}`)).json()).toMatchObject({
      expectedCloseOn: null,
      late: false,
    });
  });

  it('deal fields: managed like contact fields, filled on the deal by any member (12-14)', async () => {
    const bruno = await as('bruno');
    const ana = await as('ana');
    const body = { companyId: co, key: 'origem', label: 'Origem', type: 'select', options: ['A'] };
    const f = await bruno.post('/deal-fields', body);
    expect(f.statusCode).toBe(201);
    const dup = await bruno.post('/deal-fields', body);
    expect([dup.statusCode, dup.json()]).toEqual([409, { error: 'field_exists' }]);
    const fid = f.json().id;
    const patched = await bruno.patch(`/deal-fields/${fid}`, { options: ['A', 'B'] });
    expect(patched.statusCode).toBe(200);
    // key and type never change, and a contact route does not reach it
    expect((await bruno.patch(`/deal-fields/${fid}`, { key: 'x' })).statusCode).toBe(400);
    expect((await bruno.del(`/custom-fields/${fid}`)).statusCode).toBe(404);
    const d = await newDeal('ana', { contactId: contact, title: 'Campos' });
    expect((await ana.patch(`/deals/${d}`, { fields: { origem: 'B' } })).statusCode).toBe(200);
    const wrong = await ana.patch(`/deals/${d}`, { fields: { origem: 'Z' } });
    expect([wrong.statusCode, wrong.json()]).toEqual([
      422,
      { error: 'invalid_field', key: 'origem', label: 'Origem' },
    ]);
    expect((await ana.get(`/deals/${d}`)).json()).toMatchObject({
      fields: { origem: 'B' },
      definitions: [{ key: 'origem', type: 'select', options: ['A', 'B'] }],
      canManage: false,
    });
    expect((await ana.get(`/deal-fields?companyId=${co}`)).json()).toMatchObject([{ uses: 1 }]);
    expect((await ana.get(`/custom-fields?companyId=${co}`)).json()).toEqual([]);
    expect((await bruno.del(`/deal-fields/${fid}`)).statusCode).toBe(204);
    expect((await ana.get(`/deals/${d}`)).json()).toMatchObject({ fields: {}, definitions: [] });
  });

  it('a stage deleted at the same time as a deal is created never answers 500 (10)', async () => {
    const bruno = await as('bruno');
    const ana = await as('ana');
    for (let i = 0; i < 10; i++) {
      const s = await bruno.post('/stages', { pipelineId: main, name: `R${i}` });
      const stageId = s.json().id;
      const [made, gone] = await Promise.all([
        ana.post('/deals', { contactId: contact, title: `R${i}`, stageId }),
        bruno.del(`/stages/${stageId}`),
      ]);
      const got = [made.statusCode, gone.statusCode];
      // the stage unknown when read is 422, gone once held is 409
      expect([
        [201, 409],
        [409, 204],
        [422, 204],
      ]).toContainEqual(got);
    }
  });
});
