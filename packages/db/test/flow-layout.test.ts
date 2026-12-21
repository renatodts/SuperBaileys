import type { Flow } from '@superbaileys/bot-engine';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgent, getAgent, simulate, updateAgent } from '../src/bot-agents.js';
import { createDb, type DbHandle } from '../src/client.js';
import { checkLayout, sameLayout, TRIGGER_KEY } from '../src/flow-layout.js';
import type { Actor } from '../src/inbox.js';
import { agencies, auditLog, botAgents, companies, users } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 49-flow-canvas: canvas positions per bot (door 1, criterion 13) and the "Testar" path (door 3,
// criterion 11), against a real Postgres with RLS.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', user: '' };
let actor: Actor;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    if (!x || !u) throw new Error('seed');
    Object.assign(id, { agency: a.id, x: x.id, user: u.id });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const flow: Flow = {
  version: 2,
  start: 'menu',
  steps: {
    menu: {
      type: 'menu',
      text: 'Escolha',
      options: [
        { label: 'Comprar', next: 'msg' },
        { label: 'Outro', next: 'msg' },
      ],
    },
    msg: { type: 'message', text: 'Certo', next: 'pergunta' },
    pergunta: { type: 'question', text: 'Seu e-mail?', save: { to: 'var', name: 'email' } },
  },
};

describe('checkLayout (door 1)', () => {
  it('rounds coordinates and drops keys that are no step', () => {
    const r = checkLayout(
      {
        v: 1,
        nodes: {
          [TRIGGER_KEY]: { x: -10.4, y: 0 },
          menu: { x: 1.6, y: 2 },
          gone: { x: 0, y: 0 },
        },
      },
      ['menu', 'msg'],
    );
    expect(r).toEqual({ v: 1, nodes: { [TRIGGER_KEY]: { x: -10, y: 0 }, menu: { x: 2, y: 2 } } });
  });

  it('refuses a wrong version, extra keys, bad ids, coordinates out of bounds or too many entries', () => {
    const ok = { x: 0, y: 0 };
    expect(checkLayout({ v: 2, nodes: {} }, [])).toBeNull();
    expect(checkLayout({ v: 1, nodes: {}, extra: 1 }, [])).toBeNull();
    expect(checkLayout({ v: 1, nodes: { 'Não válido': ok } }, [])).toBeNull();
    expect(checkLayout({ v: 1, nodes: { a: { x: 100_001, y: 0 } } }, ['a'])).toBeNull();
    expect(checkLayout({ v: 1, nodes: { a: { x: Number.NaN, y: 0 } } }, ['a'])).toBeNull();
    expect(checkLayout({ v: 1, nodes: { a: { x: 0, y: 0, z: 1 } } }, ['a'])).toBeNull();
    expect(checkLayout({ v: 1, nodes: { a: [0, 0] } }, ['a'])).toBeNull();
    const many = Object.fromEntries(Array.from({ length: 102 }, (_, i) => [`s${i}`, ok]));
    expect(checkLayout({ v: 1, nodes: many }, [])).toBeNull();
    expect(checkLayout(null, [])).toBeNull();
  });

  it('sameLayout compares positions, not key order', () => {
    const a = { v: 1 as const, nodes: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } } };
    const b = { v: 1 as const, nodes: { b: { x: 3, y: 4 }, a: { x: 1, y: 2 } } };
    expect(sameLayout(a, b)).toBe(true);
    expect(sameLayout(a, { v: 1, nodes: { a: { x: 1, y: 2 } } })).toBe(false);
    expect(sameLayout(null, null)).toBe(true);
    expect(sameLayout(a, null)).toBe(false);
  });
});

describe('layout on the agent (criterion 13)', () => {
  it('stores, returns, prunes and clears the layout without bumping the flow version', async () => {
    const agentId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Canvas' })))
      .id;
    expect((await inX((tx) => getAgent(tx, actor, agentId))).layout).toBeNull();
    await inX((tx) => updateAgent(tx, actor, agentId, { flow }));
    const version = async () =>
      (
        await withSystem(owner.db, (tx) =>
          tx.select().from(botAgents).where(eq(botAgents.id, agentId)),
        )
      )[0]?.flowVersion;
    const before = await version();
    const layout = { v: 1, nodes: { menu: { x: 10, y: 20 }, velho: { x: 0, y: 0 } } };
    await inX((tx) => updateAgent(tx, actor, agentId, { layout }));
    expect((await inX((tx) => getAgent(tx, actor, agentId))).layout).toEqual({
      v: 1,
      nodes: { menu: { x: 10, y: 20 } },
    });
    expect(await version()).toBe(before);
    const lastAudit = async () =>
      (
        await withSystem(owner.db, (tx) =>
          tx
            .select()
            .from(auditLog)
            .where(and(eq(auditLog.targetId, agentId), eq(auditLog.action, 'bot_agent.update')))
            .orderBy(desc(auditLog.createdAt))
            .limit(1),
        )
      )[0];
    expect((await lastAudit())?.detail).toMatchObject({ fields: ['layout'] });
    // the same layout again changes nothing and writes no audit row
    const auditId = (await lastAudit())?.id;
    await inX((tx) => updateAgent(tx, actor, agentId, { layout }));
    expect((await lastAudit())?.id).toBe(auditId);
    // a flow saved with it prunes against the new steps
    const smaller: Flow = { ...flow, start: 'msg', steps: { msg: { type: 'message', text: 'x' } } };
    await inX((tx) =>
      updateAgent(tx, actor, agentId, {
        flow: smaller,
        layout: { v: 1, nodes: { menu: { x: 1, y: 1 }, msg: { x: 5, y: 5 } } },
      }),
    );
    expect((await inX((tx) => getAgent(tx, actor, agentId))).layout).toEqual({
      v: 1,
      nodes: { msg: { x: 5, y: 5 } },
    });
    await expect(
      inX((tx) => updateAgent(tx, actor, agentId, { layout: { v: 1, nodes: { msg: 'x' } } })),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await inX((tx) => updateAgent(tx, actor, agentId, { layout: null }));
    expect((await inX((tx) => getAgent(tx, actor, agentId))).layout).toBeNull();
  });
});

describe('simulate path (criterion 11)', () => {
  it('lists the steps of each turn with the output taken; a retry and a keyword add nothing', async () => {
    const first = await inX((tx) => simulate(tx, actor, { companyId: id.x, flow }));
    expect(first.path).toEqual([{ id: 'menu' }]);
    const retry = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow, state: first.state, text: 'banana' }),
    );
    expect(retry.path).toEqual([]);
    const second = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow, state: first.state, text: '2' }),
    );
    expect(second.path).toEqual([
      { id: 'menu', via: 'opt:1' },
      { id: 'msg', via: 'next' },
      { id: 'pergunta' },
    ]);
    const asked = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow, state: first.state, text: 'atendente' }),
    );
    expect(asked.path).toEqual([]);
  });

  it('never lists the steps of a flow reached by a bridge', async () => {
    const other = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Outro' })))
      .id;
    const saved: Flow = {
      version: 2,
      start: 'a',
      steps: {
        a: { type: 'message', text: 'do outro', next: 'b' },
        b: { type: 'question', text: '?', save: { to: 'var', name: 'x' } },
      },
    };
    await inX((tx) => updateAgent(tx, actor, other, { flow: saved }));
    const draft: Flow = {
      version: 2,
      start: 'a',
      steps: {
        a: { type: 'message', text: 'daqui', next: 'ponte' },
        ponte: { type: 'bridge', flowId: other },
        b: { type: 'handoff' },
      },
    };
    const r = await inX((tx) => simulate(tx, actor, { companyId: id.x, flow: draft }));
    expect(r.bridges).toEqual(['Outro']);
    expect(r.path).toEqual([{ id: 'a', via: 'next' }, { id: 'ponte' }]);
    // the next turn runs in the other flow: no path
    const next = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow: draft, state: r.state, text: 'oi' }),
    );
    expect(next.path).toEqual([]);
  });
});
