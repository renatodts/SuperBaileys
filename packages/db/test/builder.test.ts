import { randomUUID } from 'node:crypto';
import { type BuilderDraft, builderDraftSchema, type Flow } from '@superbaileys/bot-engine';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type AiActor, deleteAiAgent, recordUsage, updateAiAgent } from '../src/ai.js';
import { createAgent, setNumberBot, updateAgent } from '../src/bot-agents.js';
import { createWebhook, deleteWebhook, WEBHOOK_CIPHER_INFO } from '../src/bot-webhooks.js';
import {
  applyDraft,
  assertBuilderBudget,
  builderCatalog,
  freshDraft,
  lastApply,
  tryDraft,
  undoApply,
} from '../src/builder.js';
import { createDb, type DbHandle } from '../src/client.js';
import type { Actor, InboxError } from '../src/inbox.js';
import { createPipeline } from '../src/pipelines.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  aiGlobalSkills,
  auditLog,
  botAgents,
  botBuilderApplies,
  botRuns,
  companies,
  contacts,
  conversations,
  customFields,
  mcpServers,
  queues,
  tags,
  users,
  waGroups,
  waNumbers,
  workspaceAiHidden,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// 50-bot-builder against Postgres with RLS: catalog, trial, apply, undo (criteria 6, 9, 16-23).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cfg = { cipher: createSecretCipher('x'.repeat(40), 'ai_connections/v1'), privateHosts: [] };
const id = {
  agency: '',
  x: '',
  y: '',
  user: '',
  conn: '',
  number: '',
  tag: '',
  tagY: '',
  hidden: '',
  shown: '',
};
let actor: AiActor;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: '*' }, fn);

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
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
      ])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    if (!x || !y || !u) throw new Error('seed');
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Loja' })
      .returning();
    const conn = randomUUID();
    await tx.insert(aiConnections).values([
      {
        id: conn,
        agencyId: a.id,
        name: 'OpenRouter',
        preset: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: cfg.cipher.encrypt(Buffer.from('sk-secret-1234'), `ai_connections:${conn}:api_key`),
        defaultModel: 'm1',
      },
      {
        // a key this installation cannot read: never a candidate (criterion 3)
        agencyId: a.id,
        name: 'Ilegível',
        preset: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: Buffer.from('garbage-garbage-garbage-garbage-garbage'),
        defaultModel: 'm2',
      },
    ]);
    await allowConnections(tx);
    const [t, ty] = await tx
      .insert(tags)
      .values([
        { agencyId: a.id, companyId: x.id, name: 'VIP', color: 'green' },
        { agencyId: a.id, companyId: y.id, name: 'Alheia', color: 'green' },
      ])
      .returning();
    await tx
      .insert(customFields)
      .values({ agencyId: a.id, companyId: x.id, key: 'cidade', label: 'Cidade', type: 'text' });
    await tx.insert(mcpServers).values({
      agencyId: a.id,
      companyId: x.id,
      name: 'Loja MCP',
      url: 'https://mcp.secret-host.test/x',
      tools: [
        {
          name: 'estoque',
          title: null,
          description: 'Vê o estoque',
          inputSchema: {},
          readOnly: true,
        },
      ],
    });
    const [hidden, shown] = await tx
      .insert(aiGlobalSkills)
      .values([
        { name: 'Escondida', when: 'nunca', content: 'c' },
        { name: 'Global', when: 'sempre', content: 'c' },
      ])
      .returning();
    await tx
      .insert(workspaceAiHidden)
      .values({ workspaceId: x.id, kind: 'skill', ref: hidden?.id as string });
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      user: u.id,
      conn,
      number: n?.id,
      tag: t?.id,
      tagY: ty?.id,
      hidden: hidden?.id,
      shown: shown?.id,
    });
  });
  actor = {
    id: id.user,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: true,
    roleIn: (c) => (c === id.x || c === id.y ? 'admin' : null),
  };
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

beforeEach(async () => {
  await withSystem(owner.db, async (tx) => {
    await tx.update(waNumbers).set({ botAgentId: null, botLinkedAt: null });
    await tx.delete(botBuilderApplies);
    await tx.delete(botAgents);
    await tx.delete(aiAgents);
    await tx.delete(auditLog);
  });
});

/** A new AI agent and a new flow that names it, the flow listed first. */
function newBot(over: { step?: Record<string, unknown>; suffix?: string } = {}): BuilderDraft {
  const agentId = randomUUID();
  const s = over.suffix ?? '';
  return {
    v: 1,
    summary: 'Um bot',
    missing: [],
    items: [
      {
        kind: 'flow',
        alias: 'new:bot',
        id: randomUUID(),
        isNew: true,
        base: null,
        patch: {
          name: `Bot${s}`,
          flow: {
            version: 2,
            start: 'ia',
            steps: {
              ia: { type: 'ai', agentId, goal: 'Vender', routes: [] },
              ...(over.step ? { extra: over.step } : {}),
            },
          } as unknown as Flow,
        },
      },
      {
        kind: 'agent',
        alias: 'new:ia',
        id: agentId,
        isNew: true,
        base: null,
        patch: { name: `Lia${s}`, connectionId: id.conn, model: 'm1', instructions: 'Venda.' },
      },
    ],
  };
}
const idsOf = (d: BuilderDraft) => ({
  flow: d.items[0]?.id as string,
  agent: d.items[1]?.id as string,
});
const apply = (d: BuilderDraft, companyId = id.x) =>
  inX((tx) => applyDraft(tx, actor, companyId, d));
const refused = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: InboxError) => e,
  );
  return { status: err?.status, code: err?.code, detail: err?.detail };
};
const counts = () =>
  inX(async (tx) => ({
    flows: (await tx.select().from(botAgents)).length,
    agents: (await tx.select().from(aiAgents)).length,
    applies: (await tx.select().from(botBuilderApplies)).length,
    audit: (await tx.select().from(auditLog)).length,
  }));
const flowRow = async (flowId: string) =>
  (await inX((tx) => tx.select().from(botAgents).where(eq(botAgents.id, flowId))))[0];
const agentRow = async (agentId: string) =>
  (await inX((tx) => tx.select().from(aiAgents).where(eq(aiAgents.id, agentId))))[0];

/** A draft that changes the stored flow and agent of `d`. */
async function changeOf(d: BuilderDraft, flowPatch: object, agentPatch: object) {
  const { flow, agent } = idsOf(d);
  const f = await flowRow(flow);
  const a = await agentRow(agent);
  const base = (r: { updatedAt: Date } | undefined) => r?.updatedAt.toISOString() as string;
  return {
    v: 1,
    summary: 's',
    missing: [],
    items: [
      { kind: 'flow', alias: '', id: flow, isNew: false, base: base(f), patch: flowPatch },
      { kind: 'agent', alias: '', id: agent, isNew: false, base: base(a), patch: agentPatch },
    ],
  } as BuilderDraft;
}

describe('the catalog', () => {
  it('has the company only, no secret, and no hidden or unreadable item', async () => {
    await apply(newBot());
    const cat = await inX((tx) => builderCatalog(tx, actor, cfg, id.x));
    expect(cat.flows.map((f) => f.name)).toEqual(['Bot']);
    expect(cat.tags).toEqual([{ id: id.tag, name: 'VIP' }]);
    expect(cat.skills.map((s) => s.name)).toEqual(['Global']);
    expect(cat.models).toEqual([{ connectionId: id.conn, connection: 'OpenRouter', model: 'm1' }]);
    expect(cat.mcp.map((m) => m.tool)).toEqual(['estoque']);
    const text = JSON.stringify(cat);
    expect(text).not.toContain('sk-secret');
    expect(text).not.toContain('secret-host');
    const y = await inX((tx) => builderCatalog(tx, actor, cfg, id.y));
    expect([y.flows, y.agents, y.mcp]).toEqual([[], [], []]);
  });

  it('has every funnel with its stages (63-sales-pipelines criterion 19)', async () => {
    const boss = { ...actor, canSee: () => true } as unknown as Actor;
    await inX((tx) => createPipeline(tx, boss, { companyId: id.x, name: 'Renovação' }));
    const cat = await inX((tx) => builderCatalog(tx, actor, cfg, id.x));
    expect(cat.pipelines.map((p) => [p.name, p.isDefault])).toEqual([
      ['Funil de vendas', true],
      ['Renovação', false],
    ]);
    for (const p of cat.pipelines) {
      expect(cat.stages.filter((s) => s.pipelineId === p.id)[0]?.name).toBe('Novo');
    }
  });

  it('answers 403 for an agent of the company and 404 for one not seen', async () => {
    const as = (role: 'agent' | null): AiActor => ({
      ...actor,
      isMaster: false,
      roleIn: () => role,
    });
    expect(await refused(inX((tx) => builderCatalog(tx, as('agent'), cfg, id.x)))).toMatchObject({
      status: 403,
    });
    expect(await refused(inX((tx) => builderCatalog(tx, as(null), cfg, id.x)))).toMatchObject({
      status: 404,
    });
  });
});

describe('trial and apply', () => {
  it('a trial passes and leaves no row', async () => {
    const before = await counts();
    expect(await inX((tx) => tryDraft(tx, actor, id.x, newBot()))).toBeNull();
    expect(await counts()).toEqual(before);
  });

  it('stores everything, inactive and with no number, with audit rows', async () => {
    const d = newBot();
    const r = await apply(d);
    expect(r.items.map((i) => [i.kind, i.name, i.created])).toEqual([
      ['agent', 'Lia', true],
      ['flow', 'Bot', true],
    ]);
    const f = await flowRow(idsOf(d).flow);
    expect(f?.active).toBe(false);
    expect(f?.flow).toMatchObject({ steps: { ia: { agentId: idsOf(d).agent } } });
    const linked = await inX((tx) =>
      tx
        .select()
        .from(waNumbers)
        .where(eq(waNumbers.botAgentId, idsOf(d).flow)),
    );
    expect(linked).toEqual([]);
    const rows = await inX((tx) => tx.select().from(auditLog));
    expect(rows.map((x) => x.action)).toEqual(
      expect.arrayContaining(['ai_agent.create', 'bot_agent.create', 'bot_builder.apply']),
    );
    expect(rows.find((x) => x.action === 'bot_builder.apply')?.detail).toEqual({
      created: ['Lia', 'Bot'],
      changed: [],
    });
    expect(await refused(apply(d))).toMatchObject({ status: 409, code: 'already_applied' });
  });

  it('a refusal on the second item stores nothing (criterion 16)', async () => {
    const before = await counts();
    const d = newBot({ step: { type: 'tag', tagId: id.tagY } });
    expect(await refused(apply(d))).toEqual({
      status: 422,
      code: 'invalid_flow',
      detail: { item: 'Bot', problems: [{ stepId: 'extra', code: 'missing_tag' }] },
    });
    expect(await counts()).toEqual(before);
    const q = newBot({ step: { type: 'question', text: 'x', save: { to: 'field', key: 'cpf' } } });
    expect((await refused(apply(q))).detail).toMatchObject({
      problems: [{ stepId: 'extra', code: 'missing_field' }],
    });
  });

  it("refuses another company's item and a hidden skill (criterion 18)", async () => {
    const d = newBot();
    await apply(d);
    const change = await changeOf(d, { name: 'Outro' }, { instructions: 'y' });
    expect(await refused(apply(change, id.y))).toMatchObject({
      status: 409,
      code: 'builder_stale',
    });
    expect((await flowRow(idsOf(d).flow))?.name).toBe('Bot');
    const h = newBot({ suffix: '2' });
    (h.items[1]?.patch as { skillIds: string[] }).skillIds = [id.hidden];
    expect(await refused(apply(h))).toMatchObject({ status: 400, code: 'invalid_skills' });
  });

  it('refuses a stale item and drops it from the draft (criterion 19)', async () => {
    const d = newBot();
    await apply(d);
    const change = await changeOf(d, { maxMessages: 30 }, { instructions: 'Formal.' });
    await new Promise((r) => setTimeout(r, 5));
    await inX((tx) => updateAiAgent(tx, actor, idsOf(d).agent, { instructions: 'da Bia' }));
    expect(await refused(apply(change))).toEqual({
      status: 409,
      code: 'builder_stale',
      detail: { item: 'Lia' },
    });
    expect((await flowRow(idsOf(d).flow))?.maxMessages).toBe(20);
    const cat = await inX((tx) => builderCatalog(tx, actor, cfg, id.x));
    const fresh = freshDraft(cat, change);
    expect(fresh.dropped).toEqual(['Lia']);
    expect(fresh.draft.items.map((i) => i.kind)).toEqual(['flow']);
  });

  it('keeps `active` and the numbers of a changed bot (criterion 17)', async () => {
    const d = newBot();
    await apply(d);
    const { flow } = idsOf(d);
    await inX((tx) => updateAgent(tx, actor, flow, { active: true }));
    await inX((tx) => setNumberBot(tx, actor, id.number, flow));
    const version = (await flowRow(flow))?.flowVersion as number;
    const steps = { fim: { type: 'handoff' as const } };
    await apply(
      await changeOf(d, { flow: { version: 2, start: 'fim', steps } }, { maxTokens: 900 }),
    );
    expect(await flowRow(flow)).toMatchObject({ active: true, flowVersion: version + 1 });
    const [n] = await inX((tx) => tx.select().from(waNumbers).where(eq(waNumbers.id, id.number)));
    expect(n?.botAgentId).toBe(flow);
  });
});

it('does not check a step nobody touched, whatever its key order (criterion 18)', async () => {
  const d = newBot({ step: { type: 'tag', tagId: id.tag, next: 'ia' } });
  await apply(d);
  const { flow } = idsOf(d);
  const [gone] = await inX((tx) =>
    tx
      .insert(tags)
      .values({ agencyId: id.agency, companyId: id.x, name: 'Vai', color: 'green' })
      .returning(),
  );
  const now = (await flowRow(flow))?.flow as Flow;
  const extra = { type: 'tag' as const, tagId: gone?.id as string, next: 'ia' };
  await inX((tx) =>
    updateAgent(tx, actor, flow, { flow: { ...now, steps: { ...now.steps, extra } } }),
  );
  await inX((tx) => tx.delete(tags).where(eq(tags.id, gone?.id as string)));
  const stored = (await flowRow(flow))?.flow as Flow;
  const steps = { ...stored.steps, ia: { ...stored.steps.ia, goal: 'Outra' } } as Flow['steps'];
  const change = await changeOf(d, { flow: { ...stored, steps } }, {});
  change.items = change.items.filter((i) => i.kind === 'flow');
  await apply(builderDraftSchema.parse(JSON.parse(JSON.stringify(change))));
  expect((await flowRow(flow))?.flow).toMatchObject({ steps: { ia: { goal: 'Outra' } } });
});

it('never deadlocks with a save in the editor', async () => {
  const d = newBot();
  await apply(d);
  const { flow, agent } = idsOf(d);
  const change = await changeOf(d, { maxMessages: 7 }, { maxTokens: 700 });
  // one more item, so the create inside the trial takes its company lock too
  change.items.push({ ...(newBot({ suffix: ' 3' }).items[1] as BuilderDraft['items'][number]) });
  const runs = Array.from({ length: 60 }, (_, i) => [
    inX((tx) => updateAgent(tx, actor, flow, { maxMessages: 10 + (i % 9) })),
    inX((tx) => updateAiAgent(tx, actor, agent, { maxTokens: 100 + i })),
    inX((tx) => tryDraft(tx, actor, id.x, change)),
  ]).flat();
  const failed = (await Promise.allSettled(runs)).filter((r) => r.status === 'rejected');
  expect(failed).toEqual([]);
}, 30_000);

describe('undo', () => {
  it('waits for an open run or a group of a created flow', async () => {
    const d = newBot();
    const { applyId } = await apply(d);
    const { flow } = idsOf(d);
    const blocked = { status: 409, code: 'undo_blocked', detail: { items: ['Bot'] } };
    const run = await inX(async (tx) => {
      const base = { agencyId: id.agency, companyId: id.x };
      const [ct] = await tx
        .insert(contacts)
        .values({ ...base, name: 'Caio' })
        .returning();
      const [cv] = await tx
        .insert(conversations)
        .values({ ...base, waNumberId: id.number, contactId: ct?.id as string })
        .returning();
      const [r] = await tx
        .insert(botRuns)
        .values({
          ...base,
          conversationId: cv?.id as string,
          // started in another flow, now inside the created one (a bridge)
          agentId: null,
          agentName: 'Outro',
          flowVersion: 1,
          state: { flowId: flow },
        })
        .returning();
      return r?.id as string;
    });
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject(blocked);
    await inX((tx) => tx.update(botRuns).set({ endedAt: new Date() }).where(eq(botRuns.id, run)));

    const [g] = await inX((tx) =>
      tx
        .insert(waGroups)
        .values({
          agencyId: id.agency,
          companyId: id.x,
          waNumberId: id.number,
          jid: '120363000000000001@g.us',
          botAgentId: flow,
        })
        .returning(),
    );
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject(blocked);
    await inX((tx) => tx.delete(waGroups).where(eq(waGroups.id, g?.id as string)));
    // a queue it answers (75-queue-bot criterion 14)
    const [q] = await inX((tx) =>
      tx
        .insert(queues)
        .values({ agencyId: id.agency, companyId: id.x, name: 'Pedidos', botAgentId: flow })
        .returning(),
    );
    const cat = await inX((tx) => builderCatalog(tx, actor, cfg, id.x));
    expect(cat.flows.find((f) => f.id === flow)?.queues).toEqual(['Pedidos']);
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject(blocked);
    await inX((tx) => tx.delete(queues).where(eq(queues.id, q?.id as string)));
    // a webhook of the flow would go with it (51-http-integrations criterion 37)
    const cipher = createSecretCipher('x'.repeat(40), WEBHOOK_CIPHER_INFO);
    const w = await inX((tx) =>
      createWebhook(tx, actor, cipher, flow, { name: 'Pago', numberId: id.number }),
    );
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject(blocked);
    await inX((tx) => deleteWebhook(tx, actor, w.id));
    await inX((tx) => undoApply(tx, actor, applyId));
    expect(await counts()).toMatchObject({ flows: 0, agents: 0 });
  });

  it('deletes what was created', async () => {
    const d = newBot();
    const { applyId } = await apply(d);
    const last = await inX((tx) => lastApply(tx, actor, id.x));
    expect(last).toMatchObject({ id: applyId, by: 'Ana' });
    await inX((tx) => undoApply(tx, actor, applyId));
    expect(await counts()).toMatchObject({ flows: 0, agents: 0 });
    expect(await inX((tx) => lastApply(tx, actor, id.x))).toBeNull();
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject({
      code: 'undo_blocked',
    });
  });

  it('restores content, layout and picks, leaving out a tag deleted since', async () => {
    const d = newBot();
    await apply(d);
    const { flow, agent } = idsOf(d);
    const layout = { v: 1, nodes: { ia: { x: 10, y: 20 } } };
    await inX((tx) => updateAgent(tx, actor, flow, { layout }));
    const [gone] = await inX((tx) =>
      tx
        .insert(tags)
        .values({ agencyId: id.agency, companyId: id.x, name: 'Some', color: 'green' })
        .returning(),
    );
    const crm = { fields: ['cidade'], tags: [id.tag, gone?.id as string] };
    await inX((tx) => updateAiAgent(tx, actor, agent, { crm }));
    const before = await flowRow(flow);
    const steps = { fim: { type: 'handoff' as const } };
    const { applyId } = await apply(
      await changeOf(
        d,
        { flow: { version: 2, start: 'fim', steps }, name: 'Bot novo' },
        { instructions: 'Formal.', crm: { fields: [], tags: [] } },
      ),
    );
    await inX((tx) => tx.delete(tags).where(eq(tags.id, gone?.id as string)));
    const r = await inX((tx) => undoApply(tx, actor, applyId));
    expect(r.dropped).toEqual([{ name: 'Lia', kinds: ['tags'] }]);
    expect(await flowRow(flow)).toMatchObject({ name: 'Bot', flow: before?.flow, layout });
    expect(await agentRow(agent)).toMatchObject({
      instructions: 'Venda.',
      crm: { fields: ['cidade'], tags: [id.tag] },
    });
  });

  it.each([
    [
      'a later edit',
      (d: BuilderDraft) => inX((tx) => updateAgent(tx, actor, idsOf(d).flow, { maxMessages: 9 })),
    ],
    [
      'a linked number',
      (d: BuilderDraft) => inX((tx) => setNumberBot(tx, actor, id.number, idsOf(d).flow)),
    ],
  ])('is blocked by %s and not offered', async (_n, change) => {
    const d = newBot();
    const { applyId } = await apply(d);
    await new Promise((r) => setTimeout(r, 5));
    await change(d);
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toEqual({
      status: 409,
      code: 'undo_blocked',
      detail: { items: ['Bot'] },
    });
    expect(await counts()).toMatchObject({ flows: 1, agents: 1 });
    expect(await inX((tx) => lastApply(tx, actor, id.x))).toBeNull();
  });

  it('is blocked when another flow uses a created agent, or an agent it needs is gone', async () => {
    const d = newBot();
    const first = await apply(d);
    const other = newBot({ suffix: '2' });
    const agentStep = { type: 'ai' as const, agentId: idsOf(d).agent, goal: 'g', routes: [] };
    other.items = [
      {
        ...other.items[0],
        patch: { name: 'Bot2', flow: { version: 2, start: 'a', steps: { a: agentStep } } },
      } as BuilderDraft['items'][number],
    ];
    const second = await apply(other);
    // only the newest one can be undone
    expect(await refused(inX((tx) => undoApply(tx, actor, first.applyId)))).toMatchObject({
      code: 'undo_blocked',
    });
    await inX((tx) => undoApply(tx, actor, second.applyId));

    // the changed flow stops using Lia, Lia is deleted: the old content cannot come back
    const steps = { fim: { type: 'handoff' as const } };
    const change = await changeOf(d, { flow: { version: 2, start: 'fim', steps } }, {});
    change.items = change.items.slice(0, 1);
    const third = await apply(change);
    await inX((tx) => deleteAiAgent(tx, actor, idsOf(d).agent));
    expect(await refused(inX((tx) => undoApply(tx, actor, third.applyId)))).toMatchObject({
      code: 'undo_blocked',
      detail: { items: ['Bot'] },
    });
  });

  it('brings back a flow that waited for its AI agent, only while it is off (112-ai-starter-flow)', async () => {
    const made = await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Nova' }));
    const change = async () => {
      const row = await flowRow(made.id);
      const steps = { fim: { type: 'handoff' as const } };
      return apply({
        v: 1,
        summary: 's',
        missing: [],
        items: [
          {
            kind: 'flow',
            alias: '',
            id: made.id,
            isNew: false,
            base: row?.updatedAt.toISOString() as string,
            patch: { flow: { version: 2, start: 'fim', steps } },
          },
        ],
      } as BuilderDraft);
    };
    const first = await change();
    await inX((tx) => undoApply(tx, actor, first.applyId));
    expect((await flowRow(made.id))?.flow).toMatchObject({
      start: 'ia',
      steps: { ia: { agentId: '' } },
    });
    // turned on, or reached by a bridge, the step with no agent would answer customers
    const second = await change();
    const blocked = { code: 'undo_blocked', detail: { items: ['Nova'] } };
    const active = (on: boolean) =>
      owner.db.execute(sql`update bot_agents set active = ${on} where id = ${made.id}`);
    await active(true);
    expect(await refused(inX((tx) => undoApply(tx, actor, second.applyId)))).toMatchObject(blocked);
    await active(false);
    const other = await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Ponte' }));
    const steps = { p: { type: 'bridge' as const, flowId: made.id } };
    await inX((tx) =>
      updateAgent(tx, actor, other.id, { flow: { version: 2, start: 'p', steps } }),
    );
    expect(await refused(inX((tx) => undoApply(tx, actor, second.applyId)))).toMatchObject(blocked);
  });

  it('is blocked when a flow made by hand uses a created agent', async () => {
    const d = newBot();
    const { applyId } = await apply(d);
    const byHand = await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'À mão' }));
    const ia = { type: 'ai' as const, agentId: idsOf(d).agent, goal: 'g', routes: [] };
    await inX((tx) =>
      updateAgent(tx, actor, byHand.id, { flow: { version: 2, start: 'ia', steps: { ia } } }),
    );
    expect(await refused(inX((tx) => undoApply(tx, actor, applyId)))).toMatchObject({
      code: 'undo_blocked',
      detail: { items: ['Lia'] },
    });
  });

  it('gives a name back that a created item took, and audits it', async () => {
    const d = newBot();
    await apply(d);
    const change = await changeOf(d, {}, { name: 'Lia VIP' });
    change.items = [
      ...change.items.filter((i) => i.kind === 'agent'),
      { ...(newBot().items[1] as BuilderDraft['items'][number]) },
    ];
    const { applyId } = await apply(change);
    expect(await counts()).toMatchObject({ agents: 2 });
    expect(await inX((tx) => lastApply(tx, actor, id.x))).toMatchObject({ id: applyId });
    await inX((tx) => undoApply(tx, actor, applyId));
    expect(await counts()).toMatchObject({ agents: 1 });
    expect(await agentRow(idsOf(d).agent)).toMatchObject({ name: 'Lia' });
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'bot_builder.undo')),
    );
    expect(rows[0]?.detail).toEqual({ deleted: ['Lia'], restored: ['Lia VIP'] });
  });

  it('keeps the newest 20 per company and hides them from other companies', async () => {
    const d = newBot();
    await apply(d);
    for (let i = 0; i < 21; i++) {
      await apply(await changeOf(d, { maxMessages: 10 + i }, { maxTokens: 100 + i }));
      await new Promise((r) => setTimeout(r, 2));
    }
    expect((await counts()).applies).toBe(20);
    const seen = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
      tx.select().from(botBuilderApplies),
    );
    expect(seen).toEqual([]);
  });
});

describe('tools renamed since (95-english-terms)', () => {
  // no default on: what an agent has is what it forces
  beforeAll(async () => {
    await owner.db.execute(sql`insert into ai_settings (id, disabled_tools)
      values (1, '{data_hora,calculadora,ler_pagina,buscar_na_web,buscar_na_base}')
      on conflict (id) do update set disabled_tools = excluded.disabled_tools`);
  });
  afterAll(async () => {
    await owner.db.execute(sql`update ai_settings set disabled_tools = '{}'`);
  });
  const atRest = async (agentId: string) => {
    const [row] = await owner.db.execute<{ tools: string[] }>(
      sql`select tools from ai_agents where id = ${agentId}`,
    );
    return row?.tools;
  };
  const withTools = async (tools: string[]) => {
    const d = newBot();
    Object.assign(d.items[1]?.patch as object, { tools });
    await apply(d);
    return d;
  };

  it('rows keep the old ids through apply, edit and undo, and read as the new ones (2, 5, 6)', async () => {
    const d = await withTools(['calculator', 'date_time']);
    const { agent } = idsOf(d);
    expect(await atRest(agent)).toEqual(['data_hora', 'calculadora']);
    expect((await agentRow(agent))?.tools).toEqual(['date_time', 'calculator']);
    await inX((tx) => updateAiAgent(tx, actor, agent, { tools: ['read_page'] }));
    expect(await atRest(agent)).toEqual(['ler_pagina']);

    const { applyId } = await apply(await changeOf(d, {}, { tools: ['calculator'] }));
    // the snapshot an apply before the change left
    await owner.db.execute(
      sql`update bot_builder_applies set items = replace(items::text, '"read_page"', '"ler_pagina"')::jsonb`,
    );
    await inX((tx) => undoApply(tx, actor, applyId));
    expect(await atRest(agent)).toEqual(['ler_pagina']);
    expect((await agentRow(agent))?.tools).toEqual(['read_page']);
  });

  it('a row with new ids, or both, reads the same (5)', async () => {
    const { agent } = idsOf(await withTools([]));
    await owner.db.execute(
      sql`update ai_agents set tools = '{calculator,data_hora}' where id = ${agent}`,
    );
    expect((await agentRow(agent))?.tools).toEqual(['calculator', 'date_time']);
  });

  it('a draft from before that keeps a tool hidden since is not refused (3)', async () => {
    const d = await withTools(['calculator']);
    const old = await changeOf(d, {}, { tools: ['calculadora', 'data_hora'] });
    await owner.db.execute(
      sql`insert into workspace_ai_hidden (workspace_id, kind, ref)
          values (${id.x}, 'tool', 'calculadora')`,
    );
    try {
      const draft = builderDraftSchema.parse(old) as BuilderDraft;
      await apply(draft);
      expect((await agentRow(idsOf(d).agent))?.tools).toEqual(['date_time', 'calculator']);
      expect(await refused(withTools(['calculator']))).toMatchObject({ code: 'invalid_tools' });
    } finally {
      await owner.db.execute(sql`delete from workspace_ai_hidden`);
    }
  });
});

describe('tools that follow the global default (96-global-tool-defaults criterion 6)', () => {
  const choiceOf = async (agentId: string) => {
    const row = await agentRow(agentId);
    return { tools: row?.tools, toolsOff: row?.toolsOff };
  };

  it('are forced only where a proposal changes them, and undo brings the choice back', async () => {
    const d = newBot();
    await apply(d);
    const { agent } = idsOf(d);
    // a new agent follows everything
    expect(await choiceOf(agent)).toEqual({ tools: [], toolsOff: [] });
    const cat = await inX((tx) => builderCatalog(tx, actor, cfg, id.x));
    const shown = cat.agents.find((a) => a.id === agent)?.settings.tools ?? [];
    expect(shown).toContain('calculator');
    expect(shown).not.toContain('read_contact');

    await inX((tx) => updateAiAgent(tx, actor, agent, { toolsOff: ['date_time'] }));
    const wanted = [...shown.filter((t) => t !== 'calculator'), 'read_contact'];
    const { applyId } = await apply(await changeOf(d, {}, { tools: wanted }));
    // date_time is on again as the default is, so it follows it
    expect(await choiceOf(agent)).toEqual({ tools: ['read_contact'], toolsOff: ['calculator'] });
    await inX((tx) => undoApply(tx, actor, applyId));
    expect(await choiceOf(agent)).toEqual({ tools: [], toolsOff: ['date_time'] });

    // a default changed between the proposal and the apply is not the proposal's change
    const late = await changeOf(d, {}, { tools: [...wanted, 'calculator', 'internal_note'] });
    Object.assign(late.items[1] as object, { defaultTools: cat.defaultTools });
    await owner.db.execute(sql`update ai_settings set disabled_tools = '{ler_pagina}'`);
    try {
      await apply(late);
      expect(await choiceOf(agent)).toEqual({
        tools: ['read_contact', 'internal_note'],
        toolsOff: [],
      });
    } finally {
      await owner.db.execute(sql`update ai_settings set disabled_tools = '{}'`);
    }
  });
});

describe('the budget share (criterion 4)', () => {
  it('counts only the builder and stops at 30%', async () => {
    const row = {
      agencyId: id.agency,
      companyId: id.x,
      agentId: null,
      connectionId: id.conn,
      model: 'm1',
      completionTokens: 0,
      durationMs: 1,
      outcome: 'ok',
    };
    await inX((tx) => recordUsage(tx, { ...row, source: 'bot', promptTokens: 900 }));
    await inX((tx) => recordUsage(tx, { ...row, source: 'builder', promptTokens: 299 }));
    await inX((tx) => assertBuilderBudget(tx, id.x, id.conn, 1000));
    await inX((tx) => recordUsage(tx, { ...row, source: 'builder', promptTokens: 1 }));
    expect(await refused(inX((tx) => assertBuilderBudget(tx, id.x, id.conn, 1000)))).toMatchObject({
      status: 429,
      code: 'builder_budget',
    });
  });
});
