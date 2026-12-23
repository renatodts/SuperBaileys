import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotEndReason } from '../src/bot.js';
import {
  botReport,
  REPORT_DAYS_MAX,
  reportBucket,
  reportPeriod,
  todayIn,
} from '../src/bot-reports.js';
import { createDb, type DbHandle } from '../src/client.js';
import { type Actor, ingestInbound } from '../src/inbox.js';
import {
  agencies,
  botAgents,
  botRuns,
  companies,
  conversations,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 33-bot-fixes-reports S3: bot reports (criteria 14-17, door 3), against a real Postgres with RLS.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', number: '', numberY: '', user: '', triagem: '', vendas: '' };
let admin: Actor;
let attendant: Actor;
let seq = 0;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

async function conversation(company: 'x' | 'y' = 'x') {
  seq += 1;
  const phone = `55119${String(20_000_000 + seq)}`;
  const companyId = company === 'x' ? id.x : id.y;
  await ingestInbound(app.db, {
    agencyId: id.agency,
    companyId,
    numberId: company === 'x' ? id.number : id.numberY,
    waMessageId: `R-${randomUUID()}`,
    chatJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text: 'oi',
  });
  const [c] = await withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(conversations)
      .where(eq(conversations.companyId, companyId))
      .orderBy(conversations.createdAt),
  ).then((rows) => rows.slice(-1));
  if (!c) throw new Error('no conversation');
  return c;
}

/** One stored run: started at `startedAt`, ended with `reason` (null = still active). */
async function run(opts: {
  agentId: string | null;
  agentName: string;
  startedAt: string;
  reason: BotEndReason | null;
  flowId?: string;
  company?: 'x' | 'y';
}) {
  const c = await conversation(opts.company ?? 'x');
  await withSystem(owner.db, (tx) =>
    tx.insert(botRuns).values({
      agencyId: id.agency,
      companyId: c.companyId,
      conversationId: c.id,
      agentId: opts.agentId,
      agentName: opts.agentName,
      flowVersion: 1,
      state: {
        stepId: null,
        vars: {},
        answers: [],
        retries: 0,
        ...(opts.flowId ? { flowId: opts.flowId } : {}),
      },
      startedAt: new Date(opts.startedAt),
      endedAt: opts.reason ? new Date(opts.startedAt) : null,
      endReason: opts.reason,
    }),
  );
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x, y] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X', timezone: 'America/Sao_Paulo' },
        { agencyId: a.id, name: 'Y' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@r.test', passwordHash: 'x' })
      .returning();
    if (!x || !y || !u) throw new Error('seed');
    const [n, ny] = await tx
      .insert(waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'Loja' },
        { agencyId: a.id, companyId: y.id, label: 'Outra' },
      ])
      .returning();
    const [t, v] = await tx
      .insert(botAgents)
      .values([
        { agencyId: a.id, companyId: x.id, name: 'Triagem', flow: {}, flowVersion: 1 },
        { agencyId: a.id, companyId: x.id, name: 'Vendas', flow: {}, flowVersion: 1 },
      ])
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      number: n?.id,
      numberY: ny?.id,
      user: u.id,
      triagem: t?.id,
      vendas: v?.id,
    });
  });
  admin = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
  attendant = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'agent' : null) };

  // Period used below: 2026-12-01 .. 2026-12-07 in São Paulo (UTC-3).
  const T = id.triagem;
  await run({ agentId: T, agentName: 'Triagem', startedAt: '2026-12-01T03:00:00Z', reason: 'end' });
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-02T12:00:00Z',
    reason: 'handoff',
  });
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-02T13:00:00Z',
    reason: 'customer_asked',
  });
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-03T12:00:00Z',
    reason: 'idle',
  });
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-03T13:00:00Z',
    reason: 'human',
  });
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-04T12:00:00Z',
    reason: 'agent_off',
  });
  await run({ agentId: T, agentName: 'Triagem', startedAt: '2026-12-05T12:00:00Z', reason: null });
  // 23:30 on the 7th in São Paulo counts; 00:10 on the 8th does not; 23:50 on Nov 30 does not
  await run({ agentId: T, agentName: 'Triagem', startedAt: '2026-12-08T02:30:00Z', reason: 'end' });
  await run({ agentId: T, agentName: 'Triagem', startedAt: '2026-12-08T03:10:00Z', reason: 'end' });
  await run({ agentId: T, agentName: 'Triagem', startedAt: '2026-12-01T02:50:00Z', reason: 'end' });
  // bridged from the first flow into the second, finished there
  await run({
    agentId: T,
    agentName: 'Triagem',
    startedAt: '2026-12-06T12:00:00Z',
    reason: 'end',
    flowId: id.vendas,
  });
  await run({
    agentId: id.vendas,
    agentName: 'Vendas',
    startedAt: '2026-12-06T13:00:00Z',
    reason: 'limit',
  });
  // a deleted agent's runs keep their stored name
  await run({
    agentId: null,
    agentName: 'Antigo',
    startedAt: '2026-12-06T14:00:00Z',
    reason: 'end',
  });
  // bridged into a flow deleted since
  await run({
    agentId: id.vendas,
    agentName: 'Vendas',
    startedAt: '2026-12-06T15:00:00Z',
    reason: 'loop',
    flowId: randomUUID(),
  });
  // another company's run never shows
  await run({
    agentId: null,
    agentName: 'Y bot',
    startedAt: '2026-12-03T12:00:00Z',
    reason: 'end',
    company: 'y',
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const PERIOD = { from: '2026-12-01', to: '2026-12-07' };

describe('pure rules', () => {
  it('each end reason has one bucket (door 3)', () => {
    const all: [string | null, string][] = [
      ['end', 'finished'],
      ['handoff', 'handedOff'],
      ['customer_asked', 'handedOff'],
      ['limit', 'failed'],
      ['invalid_answer', 'failed'],
      ['loop', 'failed'],
      ['idle', 'failed'],
      ['ai_error', 'failed'],
      ['ai_budget', 'failed'],
      ['human', 'human'],
      ['agent_off', 'stopped'],
      ['conversation_off', 'stopped'],
      ['flow_changed', 'stopped'],
      [null, 'active'],
    ];
    for (const [reason, bucket] of all) expect(reportBucket(reason)).toBe(bucket);
  });

  it('periods: dates, order, length and presets (criteria 15, 19)', () => {
    expect(reportPeriod(PERIOD, 'America/Sao_Paulo')).toEqual(PERIOD);
    expect(reportPeriod({ from: '2026-02-30', to: '2026-03-01' }, 'UTC')).toBeNull();
    expect(reportPeriod({ from: '2026-12-08', to: '2026-12-07' }, 'UTC')).toBeNull();
    expect(reportPeriod({ from: '12/01/2026', to: '2026-12-07' }, 'UTC')).toBeNull();
    expect(reportPeriod({ from: '2025-12-07', to: '2026-12-07' }, 'UTC')).not.toBeNull(); // 366 days
    expect(reportPeriod({ from: '2025-12-06', to: '2026-12-07' }, 'UTC')).toBeNull(); // 367
    // 02:00 UTC on Dec 21 is still Dec 20 in São Paulo
    const now = new Date('2026-12-21T02:00:00Z');
    expect(todayIn('America/Sao_Paulo', now)).toBe('2026-12-20');
    expect(reportPeriod({ days: 7 }, 'America/Sao_Paulo', now)).toEqual({
      from: '2026-12-14',
      to: '2026-12-20',
    });
    expect(reportPeriod({ days: 0 }, 'UTC')).toBeNull();
    expect(reportPeriod({ days: REPORT_DAYS_MAX + 1 }, 'UTC')).toBeNull();
  });
});

describe('the report', () => {
  it('counts runs by entry flow in the company time zone (criteria 14, 16)', async () => {
    const r = await inX((tx) => botReport(tx, admin, { companyId: id.x, ...PERIOD }));
    expect(r.company).toMatchObject({ id: id.x, timezone: 'America/Sao_Paulo' });
    expect(r.by).toBe('start');
    expect(r.agents.map((a) => a.name)).toEqual(['Triagem', 'Vendas', 'Antigo']);
    const [t, v, old] = r.agents;
    expect(t).toMatchObject({
      agentId: id.triagem,
      deleted: false,
      runs: 9,
      finished: 3,
      handedOff: 2,
      failed: 1,
      human: 1,
      stopped: 1,
      active: 1,
      finishedPct: 33,
    });
    expect(t?.reasons).toEqual({
      end: 3,
      handoff: 1,
      customer_asked: 1,
      idle: 1,
      human: 1,
      agent_off: 1,
    });
    expect(v).toMatchObject({ runs: 2, failed: 2, finished: 0, finishedPct: 0 });
    expect(old).toMatchObject({ agentId: null, deleted: true, runs: 1, finished: 1 });
    // totals are the sum of the rows
    expect(r.totals).toMatchObject({
      runs: 12,
      finished: 4,
      failed: 3,
      active: 1,
      finishedPct: 33,
    });
  });

  it('by final flow credits the flow a bridged run ended in (criterion 14a)', async () => {
    const r = await inX((tx) => botReport(tx, admin, { companyId: id.x, ...PERIOD, by: 'end' }));
    const byName = Object.fromEntries(r.agents.map((a) => [a.name, a]));
    expect(byName.Triagem).toMatchObject({ runs: 8, finished: 2 });
    expect(byName.Vendas).toMatchObject({ runs: 2, finished: 1, failed: 1 });
    expect(byName['Fluxo excluído']).toMatchObject({
      agentId: null,
      deleted: true,
      runs: 1,
      failed: 1,
    });
    expect(r.totals.runs).toBe(12);
  });

  it('only counts and names leave the report (Must never)', async () => {
    const r = await inX((tx) => botReport(tx, admin, { companyId: id.x, days: 7 }));
    expect(Object.keys(r).sort()).toEqual(['agents', 'by', 'company', 'from', 'to', 'totals']);
    expect(Object.keys(r.totals).sort()).toEqual(
      [
        'active',
        'agentId',
        'deleted',
        'failed',
        'finished',
        'finishedPct',
        'handedOff',
        'human',
        'name',
        'reasons',
        'runs',
        'stopped',
      ].sort(),
    );
  });

  it('refuses a bad period, an attendant and another company (criteria 15, 17)', async () => {
    await expect(
      inX((tx) => botReport(tx, admin, { companyId: id.x, from: '2026-12-08', to: '2026-12-01' })),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await expect(
      inX((tx) => botReport(tx, attendant, { companyId: id.x, ...PERIOD })),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inX((tx) => botReport(tx, admin, { companyId: id.y, ...PERIOD })),
    ).rejects.toMatchObject({ status: 404 });
  });
});
