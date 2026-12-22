import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DbHandle, type Tx } from '../src/client.js';
import { createField, deleteField, listFields, updateField } from '../src/contacts.js';
import { createDeal } from '../src/deal-create.js';
import { checkDay, getBoard, getDeal, isLate, updateDeal } from '../src/deals.js';
import type { Actor } from '../src/inbox.js';
import {
  companyFunnels,
  createPipeline,
  createStage,
  DEFAULT_STAGES,
  deletePipeline,
  deleteStage,
  lockStage,
  pipelineUsage,
  updatePipeline,
  updateStage,
} from '../src/pipelines.js';
import {
  agencies,
  auditLog,
  botAgents,
  companies,
  companyMembers,
  contacts,
  dealFields,
  deals,
  pipelines,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 63-sales-pipelines: several funnels, the races with their deletion, close dates and deal fields.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let agency = '';
let ana = '';
let actor: Actor;
let agent: Actor;
let x = '';
let contact = '';
let n = 0;

const inX = <T>(fn: (tx: Tx) => Promise<T>) =>
  withTenant(app.db, { agencyId: agency, companyIds: [x] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 14 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    agency = a?.id ?? '';
    ana = u?.id ?? '';
  });
  actor = { id: ana, name: 'Ana', roleIn: (c) => (c === x ? 'admin' : null) };
  agent = { ...actor, roleIn: (c) => (c === x ? 'agent' : null) };
});

/** Every test has its own company, so no test counts another's funnels. */
beforeEach(async () => {
  n += 1;
  await withSystem(owner.db, async (tx) => {
    const [c] = await tx
      .insert(companies)
      .values({ agencyId: agency, name: `X${n}` })
      .returning();
    x = c?.id ?? '';
    await tx
      .insert(companyMembers)
      .values({ agencyId: agency, companyId: x, userId: ana, role: 'admin' });
    const [p] = await tx
      .insert(contacts)
      .values({ agencyId: agency, companyId: x, name: 'Bia' })
      .returning();
    contact = p?.id ?? '';
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const funnels = () => inX((tx) => companyFunnels(tx, x));
const add = async (name: string) =>
  (await inX((tx) => createPipeline(tx, actor, { companyId: x, name }))).pipelineId;
const stageOf = async (pipelineId: string, i = 0) =>
  (await funnels()).find((p) => p.id === pipelineId)?.stages[i]?.id as string;
const deal = async (over: Partial<Parameters<typeof createDeal>[2]> = {}) =>
  (await inX((tx) => createDeal(tx, actor, { contactId: contact, title: 'Pedido', ...over })))
    .dealId as string;
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string }) => e.code ?? String(e),
  );
const rowOf = async (id: string) =>
  (await inX((tx) => tx.select().from(deals).where(eq(deals.id, id))))[0];
const auditOf = (targetId: string) =>
  withSystem(owner.db, (tx) =>
    tx
      .select({ action: auditLog.action, detail: auditLog.detail })
      .from(auditLog)
      .where(eq(auditLog.targetId, targetId))
      .orderBy(asc(auditLog.createdAt), asc(auditLog.id)),
  );

/** Runs `second` while `first`'s transaction is open and waits until it is blocked by it. */
async function race<A, B>(
  first: (tx: Tx) => Promise<A>,
  second: (tx: Tx) => Promise<B>,
  /** What the first still does once the second waits. */
  then?: (tx: Tx) => Promise<unknown>,
) {
  let free = () => {};
  const gate = new Promise<void>((r) => {
    free = r;
  });
  let started = () => {};
  const held = new Promise<void>((r) => {
    started = r;
  });
  const a = inX(async (tx) => {
    const out = await first(tx);
    started();
    await gate;
    await then?.(tx);
    return out;
  });
  await Promise.race([held, a]);
  const b = inX(second);
  const done = Promise.all([code(a), code(b)]);
  for (let i = 0; i < 200; i++) {
    const [w] = await withSystem(owner.db, (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where not granted
          and pid in (select pid from pg_stat_activity where datname = current_database())`,
      ),
    );
    if ((w?.n ?? 0) > 0) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  free();
  return done;
}

describe('funnels (1-4)', () => {
  it('starts with one default funnel; a new one comes last with the default stages (1, 2)', async () => {
    // created first when there is none yet, so the new one never becomes the default
    const id = await add('  Pós-venda ');
    expect(await funnels()).toMatchObject([
      { name: 'Funil de vendas', isDefault: true },
      { id, name: 'Pós-venda', isDefault: false, stages: DEFAULT_STAGES.map((name) => ({ name })) },
    ]);
    expect(await auditOf(id)).toEqual([
      { action: 'pipeline.create', detail: { name: 'Pós-venda' } },
    ]);
  });

  it('limits the number and the name, unique without case (2)', async () => {
    const id = await add('Pós-venda');
    expect(await code(add('pós-VENDA'))).toBe('pipeline_exists');
    expect(await code(add('x'.repeat(41)))).toBe('invalid_request');
    expect(await code(add('  '))).toBe('invalid_request');
    expect(
      await code(inX((tx) => updatePipeline(tx, actor, id, { name: 'funil DE vendas' }))),
    ).toBe('pipeline_exists');
    for (let i = 0; i < 7; i++) await add(`F${i}`);
    // the last place, asked for twice at once
    const both = await Promise.all([code(add('L1')), code(add('L2'))]);
    expect(both.sort()).toEqual(['limit_reached', 'ok']);
    expect(await funnels()).toHaveLength(10);
  });

  it('only managers of the company change funnels (Surface)', async () => {
    const id = await add('Pós-venda');
    const tries: ((tx: Tx) => Promise<unknown>)[] = [
      (tx: Tx) => createPipeline(tx, agent, { companyId: x, name: 'N' }),
      (tx: Tx) => updatePipeline(tx, agent, id, { name: 'N' }),
      (tx: Tx) => deletePipeline(tx, agent, id),
      (tx: Tx) => pipelineUsage(tx, agent, id),
    ];
    for (const fn of tries) {
      expect(await code(inX(fn))).toBe('forbidden');
    }
    const gone = '00000000-0000-4000-8000-000000000000';
    expect(await code(inX((tx) => deletePipeline(tx, actor, gone)))).toBe('not_found');
  });

  it('renames, orders and changes the default, each audited; deals stay (3)', async () => {
    const id = await add('Pós-venda');
    const d = await deal();
    const before = await rowOf(d);
    await inX((tx) => updatePipeline(tx, actor, id, { name: 'Renovação' }));
    await inX((tx) => updatePipeline(tx, actor, id, { after: null }));
    await inX((tx) => updatePipeline(tx, actor, id, { isDefault: true }));
    expect((await funnels()).map((p) => [p.name, p.isDefault])).toEqual([
      ['Renovação', true],
      ['Funil de vendas', false],
    ]);
    expect((await auditOf(id)).slice(1).map((r) => r.detail)).toEqual([
      { from: 'Pós-venda', to: 'Renovação' },
      { name: 'Renovação', after: null },
      { name: 'Renovação', isDefault: true },
    ]);
    expect(await rowOf(d)).toEqual(before);
    // nothing changed: no row, no event
    expect(await inX((tx) => updatePipeline(tx, actor, id, { isDefault: true }))).toBeNull();
    expect(await auditOf(id)).toHaveLength(4);
    // a new deal with no funnel now starts in the new default
    expect((await rowOf(await deal()))?.pipelineId).toBe(id);
  });

  it('two changes of the default at once leave exactly one (3)', async () => {
    const a = await add('A');
    const b = await add('B');
    for (let i = 0; i < 5; i++) {
      const out = await Promise.all(
        [a, b].map((id) => code(inX((tx) => updatePipeline(tx, actor, id, { isDefault: true })))),
      );
      expect(out).toEqual(['ok', 'ok']);
      expect((await funnels()).filter((p) => p.isDefault)).toHaveLength(1);
    }
  });

  it('is deleted only without deals of any status, never the default (4)', async () => {
    const id = await add('Pós-venda');
    const main = (await funnels())[0]?.id as string;
    const stageId = await stageOf(id);
    const open = await deal({ stageId });
    const won = await deal({ stageId });
    await inX((tx) => updateDeal(tx, actor, won, { status: 'won' }));
    await expect(inX((tx) => deletePipeline(tx, actor, id))).rejects.toMatchObject({
      status: 409,
      code: 'pipeline_not_empty',
      detail: { open: 1, won: 1, lost: 0 },
    });
    expect(await code(inX((tx) => deletePipeline(tx, actor, main)))).toBe('default_pipeline');
    const to = await stageOf(main);
    for (const d of [open, won]) await inX((tx) => updateDeal(tx, actor, d, { stageId: to }));
    await inX((tx) => deletePipeline(tx, actor, id));
    expect((await funnels()).map((p) => p.id)).toEqual([main]);
    expect((await auditOf(id)).at(-1)).toEqual({
      action: 'pipeline.delete',
      detail: { name: 'Pós-venda' },
    });
  });

  it('names the flows that use the funnel or one of its stages (4a)', async () => {
    const id = await add('Pós-venda');
    const stageId = await stageOf(id, 1);
    const step = (extra: object) => ({
      version: 2,
      start: 'n',
      steps: { n: { type: 'deal', title: { from: 'text', text: 'T' }, ...extra } },
    });
    await withSystem(owner.db, (tx) =>
      tx.insert(botAgents).values(
        [
          { name: 'por funil', flow: step({ pipelineId: id }) },
          { name: 'Etapa', flow: step({ stage: { from: 'stage', id: stageId } }) },
          { name: 'Outro', flow: step({}) },
        ].map((b) => ({ agencyId: agency, companyId: x, ...b })) as never,
      ),
    );
    await deal({ pipelineId: id });
    expect(await inX((tx) => pipelineUsage(tx, actor, id))).toEqual({
      deals: { open: 1, won: 0, lost: 0 },
      flows: ['Etapa', 'por funil'],
    });
  });
});

describe('deals in several funnels (5-7)', () => {
  it('the board shows one funnel and counts every one under the filters (5)', async () => {
    const id = await add('Pós-venda');
    await deal();
    await deal({ pipelineId: id });
    const lost = await deal({ pipelineId: id });
    await inX((tx) => updateDeal(tx, actor, lost, { status: 'lost' }));
    const board = (status: 'open' | 'lost', pipelineId?: string) =>
      inX((tx) => getBoard(tx, actor, x, { status }, pipelineId));
    const main = await board('open');
    expect(main.pipeline.name).toBe('Funil de vendas');
    expect(main.pipelines.map((p) => p.count)).toEqual([1, 1]);
    const other = await board('lost', id);
    expect(other.pipeline.id).toBe(id);
    expect(other.pipelines.map((p) => p.count)).toEqual([0, 1]);
    expect(other.stages[0]?.items.map((d) => d.id)).toEqual([lost]);
    expect(await code(board('open', '00000000-0000-4000-8000-000000000000'))).toBe(
      'pipeline_not_found',
    );
  });

  it('a move to another funnel changes only the place and names both funnels (6)', async () => {
    const id = await add('Pós-venda');
    const top = await deal({ pipelineId: id });
    const d = await deal({ title: 'Mudar', valueCents: 500, expectedCloseOn: '2027-02-28' });
    await inX((tx) => updateDeal(tx, actor, d, { status: 'won' }));
    const before = await rowOf(d);
    const stageId = await stageOf(id);
    await inX((tx) => updateDeal(tx, actor, d, { stageId }));
    const after = await rowOf(d);
    expect(after).toEqual({
      ...before,
      stageId,
      pipelineId: id,
      position: after?.position,
      updatedAt: after?.updatedAt,
    });
    expect(after?.position).toBeLessThan((await rowOf(top))?.position as number);
    expect((await auditOf(d)).at(-1)).toEqual({
      action: 'deal.move',
      detail: {
        from: 'Novo',
        to: 'Novo',
        fromPipeline: 'Funil de vendas',
        toPipeline: 'Pós-venda',
      },
    });
    const page = await inX((tx) => getDeal(tx, actor, d));
    expect(page.pipeline).toEqual({ id, name: 'Pós-venda', isDefault: false });
    expect(page.pipelines).toHaveLength(2);
  });

  it('refuses a funnel of another company and a stage of another funnel (Surface)', async () => {
    const id = await add('Pós-venda');
    const main = (await funnels())[0]?.id as string;
    const stageId = await stageOf(id);
    expect(await code(deal({ pipelineId: main, stageId }))).toBe('invalid_pipeline');
    expect(await code(deal({ pipelineId: '00000000-0000-4000-8000-000000000000' }))).toBe(
      'invalid_pipeline',
    );
    // the stage alone says the funnel
    expect((await rowOf(await deal({ stageId })))?.pipelineId).toBe(id);
    const [created] = await auditOf(await deal({ stageId }));
    expect(created?.detail).toMatchObject({ stage: 'Novo', pipeline: 'Pós-venda' });
  });
});

describe('races with a deletion (4, 10)', () => {
  it('a deal being created wins over the deletion of its stage and of its funnel', async () => {
    const id = await add('Pós-venda');
    const stageId = await stageOf(id);
    const create = (tx: Tx) => createDeal(tx, actor, { contactId: contact, title: 'T', stageId });
    expect(await race(create, (tx) => deleteStage(tx, actor, stageId))).toEqual([
      'ok',
      'stage_not_empty',
    ]);
    const other = await add('Outro');
    const s2 = await stageOf(other);
    expect(
      await race(
        (tx) => createDeal(tx, actor, { contactId: contact, title: 'T', stageId: s2 }),
        (tx) => deletePipeline(tx, actor, other),
      ),
    ).toEqual(['ok', 'pipeline_not_empty']);
  });

  it('a stage or funnel being deleted answers stage_gone to a create and a move', async () => {
    const id = await add('Pós-venda');
    const [a, b] = [await stageOf(id, 0), await stageOf(id, 1)];
    const d = await deal();
    expect(
      await race(
        (tx) => deleteStage(tx, actor, a),
        (tx) => createDeal(tx, actor, { contactId: contact, title: 'T', stageId: a }),
      ),
    ).toEqual(['ok', 'stage_gone']);
    expect(
      await race(
        (tx) => deletePipeline(tx, actor, id),
        (tx) => updateDeal(tx, actor, d, { stageId: b }),
      ),
    ).toEqual(['ok', 'stage_gone']);
    expect((await rowOf(d))?.pipelineId).not.toBe(id);
  });

  it('a deal that holds its stage and is not written yet never deadlocks with a deletion', async () => {
    for (const what of ['stage', 'funnel']) {
      const id = await add(`Com ${what}`);
      const stageId = await stageOf(id);
      expect(
        await race(
          (tx) => lockStage(tx, stageId),
          (tx) =>
            what === 'stage' ? deleteStage(tx, actor, stageId) : deletePipeline(tx, actor, id),
          (tx) => createDeal(tx, actor, { contactId: contact, title: 'T', stageId }),
        ),
      ).toEqual(['ok', what === 'stage' ? 'stage_not_empty' : 'pipeline_not_empty']);
    }
  });

  it('a holder of the stage and the deletion never deadlock, whoever starts', async () => {
    for (let i = 0; i < 8; i++) {
      const id = await add(`F${i}`);
      const stageId = await stageOf(id);
      const [made, gone] = await Promise.all([
        code(deal({ stageId })),
        code(
          inX((tx) => (i % 2 ? deletePipeline(tx, actor, id) : deleteStage(tx, actor, stageId))),
        ),
      ]);
      // read before or after the deletion: the stage is unknown (422) or gone (409)
      if (gone === 'ok') expect(['stage_gone', 'invalid_stage']).toContain(made);
      else {
        expect(['pipeline_not_empty', 'stage_not_empty']).toContain(gone);
        expect(made).toBe('ok');
      }
    }
  });

  it('a new stage and the deletion of its funnel: one waits for the other', async () => {
    const id = await add('Pós-venda');
    expect(
      await race(
        (tx) => deletePipeline(tx, actor, id),
        (tx) => createStage(tx, actor, { pipelineId: id, name: 'Extra' }),
      ),
    ).toEqual(['ok', 'not_found']);
  });
});

describe('expected close date (9)', () => {
  it('accepts real days only', () => {
    expect(checkDay('2027-02-28')).toBe('2027-02-28');
    expect(checkDay(null)).toBeNull();
    for (const bad of ['2027-02-30', '28/02/2027', '2027-2-8', 'x']) {
      expect(() => checkDay(bad)).toThrow();
    }
  });

  it("is late by the company's day, only while open", () => {
    const at = (day: string | null, now: string, status: 'open' | 'won' = 'open') =>
      isLate({ status, expectedCloseOn: day }, 'America/Sao_Paulo', new Date(now));
    // 23:30 on the 9th and 00:30 on the 10th in Sao Paulo, both the 10th in UTC
    expect(at('2027-03-09', '2027-03-10T02:30:00Z')).toBe(false);
    expect(at('2027-03-09', '2027-03-10T03:30:00Z')).toBe(true);
    expect(at('2027-03-08', '2027-03-10T02:30:00Z')).toBe(true);
    expect(at('2027-03-08', '2027-03-10T02:30:00Z', 'won')).toBe(false);
    expect(at(null, '2027-03-10T02:30:00Z')).toBe(false);
  });

  it('is set, cleared and kept in the history', async () => {
    const d = await deal({ expectedCloseOn: '2020-01-31' });
    expect(await inX((tx) => getDeal(tx, actor, d))).toMatchObject({
      expectedCloseOn: '2020-01-31',
      late: true,
    });
    await inX((tx) => updateDeal(tx, actor, d, { expectedCloseOn: null }));
    expect((await auditOf(d)).at(-1)?.detail).toEqual({
      changes: { expectedCloseOn: { from: '2020-01-31', to: null } },
    });
    expect(await inX((tx) => updateDeal(tx, actor, d, { expectedCloseOn: null }))).toBeNull();
  });
});

describe('deal fields (12-14)', () => {
  const field = (key: string, over: Record<string, unknown> = {}) =>
    inX((tx) =>
      createField(tx, actor, { companyId: x, key, label: key, type: 'text', ...over }, 'deal'),
    );

  it('are apart from the contact fields, also with the same key (12)', async () => {
    const f = await field('origem', { label: 'Origem do negócio' });
    await inX((tx) =>
      createField(tx, actor, { companyId: x, key: 'origem', label: 'Origem', type: 'number' }),
    );
    expect(await code(field('origem'))).toBe('field_exists');
    expect((await inX((tx) => listFields(tx, x, 'deal'))).map((r) => r.label)).toEqual([
      'Origem do negócio',
    ]);
    expect((await inX((tx) => listFields(tx, x))).map((r) => r.type)).toEqual(['number']);
    expect(await code(inX((tx) => updateField(tx, f.id, actor, { label: 'Y' })))).toBe('not_found');
    expect(
      await code(
        inX((tx) =>
          createField(tx, agent, { companyId: x, key: 'k', label: 'K', type: 'text' }, 'deal'),
        ),
      ),
    ).toBe('forbidden');
    expect(await auditOf(f.id)).toEqual([
      {
        action: 'deal_field.create',
        detail: { key: 'origem', label: 'Origem do negócio', type: 'text' },
      },
    ]);
  });

  it('allows 50 per company (12)', async () => {
    await withSystem(owner.db, (tx) =>
      tx.insert(dealFields).values(
        Array.from({ length: 50 }, (_, i) => ({
          agencyId: agency,
          companyId: x,
          key: `k${i}`,
          label: `K${i}`,
          type: 'text' as const,
          position: i,
        })),
      ),
    );
    expect(await code(field('mais'))).toBe('limit_reached');
  });

  it('saves only what changed, one history line per field, apart from the title (13)', async () => {
    await field('title', { label: 'Título do contrato' });
    await field('valor', { label: 'Mensalidade', type: 'money' });
    const d = await deal();
    await inX((tx) => updateDeal(tx, actor, d, { fields: { title: 'C-1', valor: '1.234,56' } }));
    await inX((tx) => updateDeal(tx, actor, d, { title: 'Novo nome', fields: { title: 'C-1' } }));
    expect(await inX((tx) => getDeal(tx, actor, d))).toMatchObject({
      title: 'Novo nome',
      fields: { title: 'C-1', valor: 1234.56 },
      definitions: [{ key: 'title' }, { key: 'valor' }],
    });
    const lines = (await auditOf(d)).slice(1).map((r) => r.detail);
    expect(lines).toHaveLength(3);
    // the two of one save share their moment, so their order is not fixed
    expect(lines).toEqual(
      expect.arrayContaining([
        { field: 'Título do contrato', type: 'text', from: null, to: 'C-1' },
        { field: 'Mensalidade', type: 'money', from: null, to: 1234.56 },
        { changes: { title: { from: 'Pedido', to: 'Novo nome' } } },
      ]),
    );
    await expect(
      inX((tx) => updateDeal(tx, actor, d, { fields: { valor: 'abc' } })),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_field', detail: { key: 'valor' } });
    expect(await code(inX((tx) => updateDeal(tx, actor, d, { fields: { nada: 'x' } })))).toBe(
      'invalid_field',
    );
    await inX((tx) => updateDeal(tx, actor, d, { fields: { valor: null } }));
    expect((await rowOf(d))?.customFields).toEqual({ title: 'C-1' });
  });

  it('two people editing different fields both keep their value (13)', async () => {
    await field('a');
    await field('b');
    const d = await deal();
    await Promise.all([
      inX((tx) => updateDeal(tx, actor, d, { fields: { a: '1' } })),
      inX((tx) => updateDeal(tx, actor, d, { fields: { b: '2' } })),
    ]);
    expect((await rowOf(d))?.customFields).toEqual({ a: '1', b: '2' });
  });

  it('a deletion clears every deal and never leaves a value of a save at the same moment (14)', async () => {
    const f = await field('a');
    const d = await deal();
    const other = await deal();
    await inX((tx) => updateDeal(tx, actor, other, { fields: { a: '1' } }));
    expect((await inX((tx) => listFields(tx, x, 'deal')))[0]?.uses).toBe(1);
    expect(
      await race(
        (tx) => updateDeal(tx, actor, d, { fields: { a: '2' } }),
        (tx) => deleteField(tx, f.id, actor, 'deal'),
      ),
    ).toEqual(['ok', 'ok']);
    expect((await rowOf(d))?.customFields).toEqual({});
    expect((await rowOf(other))?.customFields).toEqual({});
    expect((await auditOf(f.id)).at(-1)).toEqual({
      action: 'deal_field.delete',
      detail: { key: 'a', label: 'a', deals: 2 },
    });
    const g = await field('a');
    expect(
      await race(
        (tx) => deleteField(tx, g.id, actor, 'deal'),
        (tx) => updateDeal(tx, actor, d, { fields: { a: '3' } }),
      ),
    ).toEqual(['ok', 'invalid_field']);
  });

  it('a deletion while stages are put in another order never deadlocks (14)', async () => {
    const pipelineId = (await funnels())[0]?.id as string;
    // the stage with the highest id goes first: the reorder locks the others after it
    const ids = [0, 1, 2].map((i) => stageOf(pipelineId, i));
    const last = (await Promise.all(ids)).sort().at(-1) as string;
    for (let i = 0; i < 5; i++) {
      const f = await field(`o${i}`);
      const reorder = (after: string | null) => (tx: Tx) => updateStage(tx, actor, last, { after });
      const [first] = (await Promise.all(ids)).sort();
      expect(
        await race(reorder(i % 2 ? (first as string) : null), (tx) =>
          deleteField(tx, f.id, actor, 'deal'),
        ),
      ).toEqual(['ok', 'ok']);
    }
  });

  it('a deletion and card moves at once never deadlock (14)', async () => {
    const [a, b] = [
      await stageOf((await funnels())[0]?.id as string, 0),
      await stageOf((await funnels())[0]?.id as string, 1),
    ];
    const ds = await Promise.all([deal(), deal(), deal()]);
    for (let i = 0; i < 5; i++) {
      const f = await field(`k${i}`);
      const saves = ds.map((d, j) =>
        inX((tx) =>
          updateDeal(tx, actor, d, { stageId: (i + j) % 2 ? a : b, fields: { [`k${i}`]: 'v' } }),
        ),
      );
      const out = await Promise.all([
        ...saves.map(code),
        code(inX((tx) => deleteField(tx, f.id, actor, 'deal'))),
      ]);
      expect(out.at(-1)).toBe('ok');
      for (const o of out) expect(['ok', 'invalid_field']).toContain(o);
      for (const d of ds) expect((await rowOf(d))?.customFields).toEqual({});
    }
  });

  it('a tenant reads and writes only its own fields (Side effects)', async () => {
    await field('a');
    const mine = x;
    const seen = await withTenant(
      app.db,
      { agencyId: agency, companyIds: ['00000000-0000-4000-8000-000000000001'] },
      (tx) => tx.select().from(dealFields),
    );
    expect(seen).toEqual([]);
    const [other] = await withSystem(owner.db, (tx) =>
      tx
        .insert(companies)
        .values({ agencyId: agency, name: `Y${n}` })
        .returning(),
    );
    await expect(
      inX((tx) =>
        tx.insert(dealFields).values({
          agencyId: agency,
          companyId: other?.id as string,
          key: 'a',
          label: 'A',
          type: 'text',
        }),
      ),
    ).rejects.toThrow();
    expect(
      await inX((tx) =>
        tx
          .select()
          .from(dealFields)
          .where(and(eq(dealFields.companyId, mine), eq(dealFields.key, 'a'))),
      ),
    ).toHaveLength(1);
    expect(await inX((tx) => tx.select().from(pipelines))).toHaveLength(0);
  });
});
