import { randomUUID } from 'node:crypto';
import type { Flow, RunState } from '@superbaileys/bot-engine';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { botOnInbound } from '../src/bot.js';
import {
  createAgent,
  flowsUsingAiAgent,
  setNumberBot,
  simulate as simulateFlow,
  updateAgent,
} from '../src/bot-agents.js';
import { type AiTurnRef, applyAiTurn, prepareAiTurn } from '../src/bot-ai.js';
import { insertBotDeal } from '../src/bot-deal.js';
import { applyDealFill } from '../src/bot-deal-ai.js';
import { botSayStep } from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import { createDeal } from '../src/deals.js';
import { type Actor, type InboundMessage, ingestInbound, takeConversation } from '../src/inbox.js';
import { companyFunnels } from '../src/pipelines.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  auditLog,
  botRuns,
  companies,
  contacts,
  conversations,
  deals,
  messages,
  stages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 57-flow-deal-step (AD-073): the "Negócio" step creates a deal of its fields, after the turn's
// message left, and goes on whatever happens to the AI that fills it.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { agency: '', x: '', y: '', number: '', user: '', conn: '', ai: '', aiY: '' };
let actor: Actor;
let mainId = '';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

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
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x?.id as string, label: 'Loja' })
      .returning();
    const connId = randomUUID();
    await tx.insert(aiConnections).values({
      id: connId,
      agencyId: a.id,
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: cipher.encrypt(Buffer.from('sk-test-key-1234'), `ai_connections:${connId}:api_key`),
      keyHint: '1234',
    });
    const [ai, aiY] = await tx
      .insert(aiAgents)
      .values([
        {
          agencyId: a.id,
          companyId: x?.id as string,
          name: 'Vendas',
          connectionId: connId,
          model: 'm1',
          instructions: 'Seja breve.',
        },
        {
          agencyId: a.id,
          companyId: y?.id as string,
          name: 'Outra',
          connectionId: connId,
          model: 'm1',
        },
      ])
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: x?.id,
      y: y?.id,
      user: u?.id,
      number: n?.id,
      conn: connId,
      ai: ai?.id,
      aiY: aiY?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
  mainId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Principal' }))).id;
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const deal = (over: Record<string, unknown> = {}) => ({
  type: 'deal',
  title: { from: 'text', text: 'Pedido de {{nome}}' },
  ...over,
});
const ask = { type: 'question', text: 'Mais algo?', save: { to: 'var', name: 'x' } };
const flowOf = (steps: Record<string, unknown>, start = 'neg'): Flow =>
  ({ version: 2, start, steps }) as Flow;

let seq = 0;
let phone = '';

beforeEach(() => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
});

/** The number's bot with these steps; `simulate` = "Simular atendente" of one second. */
async function setFlow(flow: Flow, simulate = false, maxMessages = 20) {
  await inX((tx) =>
    updateAgent(tx, actor, mainId, {
      flow,
      active: true,
      maxMessages,
      handoffKeywords: ['atendente'],
      simulate: { on: simulate, minSeconds: 1, maxSeconds: 1 },
    }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, mainId));
  await withSystem(owner.db, (tx) =>
    tx
      .update(waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
      .where(eq(waNumbers.id, id.number)),
  );
}

function inbound(text: string, over: Partial<InboundMessage> = {}): InboundMessage {
  return {
    agencyId: id.agency,
    companyId: id.x,
    numberId: id.number,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text,
    ...over,
  };
}

async function customer(text: string, over: Partial<InboundMessage> & { offline?: boolean } = {}) {
  const e = inbound(text, over);
  await ingestInbound(app.db, e);
  const out = await botOnInbound(app.db, { ...e, offline: over.offline });
  return { e, out };
}

async function conv() {
  const rows = await withSystem(owner.db, (tx) =>
    tx
      .select({ c: conversations })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(eq(contacts.phone, phone)),
  );
  const c = rows[0]?.c;
  if (!c) throw new Error('no conversation');
  return c;
}

const timeline = (conversationId: string) =>
  withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt), asc(messages.id)),
  );

const runOf = async (conversationId: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(botRuns).where(eq(botRuns.conversationId, conversationId)),
    )
  ).at(-1);

const refOf = (ai: { conversationId: string; runId: string; turn: number }): AiTurnRef => ({
  agencyId: id.agency,
  companyId: id.x,
  conversationId: ai.conversationId,
  runId: ai.runId,
  turn: ai.turn,
});

const dueOf = (m: { payload: unknown }) =>
  String((m.payload as { botSay?: { dueAt: string } }).botSay?.dueAt);
const botOut = async (cid: string) =>
  (await timeline(cid))
    .filter((m) => m.authorType === 'bot' && m.direction === 'out')
    .sort((a, b) => dueOf(a).localeCompare(dueOf(b)));
const stateOf = async (cid: string) => (await runOf(cid))?.state as RunState;

const dealsOf = (cid: string) =>
  withSystem(owner.db, (tx) =>
    tx
      .select({ d: deals, stage: stages.name })
      .from(deals)
      .innerJoin(stages, eq(stages.id, deals.stageId))
      .where(eq(deals.conversationId, cid))
      .orderBy(asc(deals.createdAt)),
  );
const linesOf = async (cid: string) =>
  (await timeline(cid))
    .map((m) => m.payload as { event?: string; skipped?: string; notes?: string[] })
    .filter((p) => p?.event === 'bot_deal');
const stageId = async (name: string) =>
  (await inX((tx) => companyFunnels(tx, id.x)))[0]?.stages.find((s) => s.name === name)
    ?.id as string;

const say = (cid: string, messageId: string, step: 'typing' | 'send') => ({
  agencyId: id.agency,
  companyId: id.x,
  conversationId: cid,
  messageId,
  step,
});

/** Runs the send step of every still-planned message, in order. */
async function sendAll(cid: string) {
  const outs = [];
  const rows = await botOut(cid);
  for (const m of rows) {
    if (m.status !== 'pending') continue;
    outs.push(await botSayStep(app.db, say(cid, m.id, 'send')));
  }
  return outs;
}

describe('a deal of written fields (5, 6, 8, 10, 12)', () => {
  it('is created open, unowned, on top of its stage, linked and audited; the flow goes on', async () => {
    await setFlow(
      flowOf({
        neg: deal({
          value: { from: 'text', text: 'R$ 1.234,56' },
          stage: { from: 'stage', id: await stageId('Proposta') },
          next: 'q',
        }),
        q: ask,
      }),
    );
    const { out } = await customer('oi');
    const c = await conv();
    const [row, ...more] = await dealsOf(c.id);
    expect(more).toEqual([]);
    const run = await runOf(c.id);
    expect(row).toMatchObject({
      stage: 'Proposta',
      d: {
        title: 'Pedido de Bia',
        valueCents: 123456,
        status: 'open',
        ownerUserId: null,
        createdBy: null,
        createdByRunId: run?.id,
        contactId: c.contactId,
      },
    });
    expect(out.deals).toEqual([{ dealId: row?.d.id, contactId: c.contactId }]);
    expect(out.sends.map((s) => s.text)).toEqual(['Mais algo?']);
    expect((await stateOf(c.id)).aiActions).toEqual([
      'Negócio criado: Pedido de Bia (etapa Proposta)',
    ]);
    expect(await linesOf(c.id)).toEqual([
      {
        event: 'bot_deal',
        agentName: 'Principal',
        title: 'Pedido de Bia',
        dealId: row?.d.id,
        stage: 'Proposta',
        valueCents: 123456,
      },
    ]);
    const [log] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, row?.d.id as string)),
    );
    expect(log).toMatchObject({ action: 'deal.create', actorName: 'Bot Principal' });
  });

  it('an unknown stage uses the first and an unreadable value none, both noted', async () => {
    await setFlow(
      flowOf({
        neg: deal({
          value: { from: 'text', text: 'uns 50' },
          stage: { from: 'text', text: 'Fechamento' },
        }),
      }),
    );
    await customer('oi');
    const c = await conv();
    expect(await dealsOf(c.id)).toMatchObject([{ stage: 'Novo', d: { valueCents: null } }]);
    expect((await linesOf(c.id))[0]?.notes).toEqual(['value', 'stage']);
    // the last step: the run ends handing off, the action kept in its state
    const run = await runOf(c.id);
    expect(run?.endReason).toBe('end');
    expect((await stateOf(c.id)).aiActions).toHaveLength(1);
  });

  it('a stage name matches without case or accents', async () => {
    await setFlow(flowOf({ neg: deal({ stage: { from: 'text', text: 'negociacao' } }) }));
    await customer('oi');
    expect((await dealsOf((await conv()).id))[0]?.stage).toBe('Negociação');
  });

  it('an equal open title and a 4th deal of the run are not created, and say so', async () => {
    const t = (text: string, next?: string) =>
      deal({ title: { from: 'text', text }, ...(next ? { next } : {}) });
    await setFlow(
      flowOf({
        neg: t('Um', 'b'),
        b: t('ÚM', 'c'),
        c: t('Dois', 'd'),
        d: t('Três', 'e'),
        e: t('Quatro'),
      }),
    );
    await customer('oi');
    const c = await conv();
    expect((await dealsOf(c.id)).map((r) => r.d.title)).toEqual(['Um', 'Dois', 'Três']);
    // the lines share the transaction's time: only their content counts
    expect((await linesOf(c.id)).flatMap((l) => l.skipped ?? []).sort()).toEqual([
      'duplicate',
      'limit',
    ]);
  });

  it('a deal that cannot be stored leaves the turn and its message', async () => {
    await setFlow(flowOf({ neg: deal({ next: 'q' }), q: ask }));
    await withSystem(owner.db, (tx) =>
      tx.execute(
        sql`alter table deals add constraint test_no check (title <> 'Pedido de Bia') not valid`,
      ),
    );
    try {
      const { out } = await customer('oi');
      expect(out.sends.map((s) => s.text)).toEqual(['Mais algo?']);
    } finally {
      await withSystem(owner.db, (tx) =>
        tx.execute(sql`alter table deals drop constraint test_no`),
      );
    }
    const c = await conv();
    expect(await dealsOf(c.id)).toEqual([]);
    expect((await linesOf(c.id))[0]).toMatchObject({ skipped: 'failed', code: '23514' });
  });
});

describe('saving a flow (3, 4)', () => {
  const save = (step: Record<string, unknown>) =>
    inX((tx) => updateAgent(tx, actor, mainId, { flow: flowOf({ neg: step }) }));
  it("refuses a stage or an AI agent that is not the company's", async () => {
    const [funnel] = await withSystem(owner.db, (tx) => companyFunnels(tx, id.y));
    const other = funnel?.stages ?? [];
    await expect(save(deal({ stage: { from: 'stage', id: other[0]?.id } }))).rejects.toMatchObject({
      code: 'invalid_flow',
      detail: { problems: [{ code: 'missing_stage' }] },
    });
    await expect(save(deal({ title: { from: 'ai' }, agentId: id.aiY }))).rejects.toMatchObject({
      detail: { problems: [{ stepId: 'neg', code: 'missing_agent' }] },
    });
  });
  it('an AI agent used only by a deal step counts as in use', async () => {
    await save(deal({ title: { from: 'ai' }, agentId: id.ai }));
    expect(await inX((tx) => flowsUsingAiAgent(tx, id.x, id.ai))).toBe(1);
  });
});

const aiDeal = (over: Record<string, unknown> = {}) =>
  deal({ title: { from: 'ai', about: 'o produto' }, agentId: id.ai, ...over });

describe('a deal the AI fills (7, 7a, 7b)', () => {
  const start = async (text = 'quero o X2') => {
    const { out } = await customer(text);
    const ai = out.schedule.ai;
    if (!ai) throw new Error('no fill queued');
    return { out, ref: refOf(ai) };
  };

  it('asks only for the AI fields, with the conversation and the open titles', async () => {
    await setFlow(flowOf({ neg: aiDeal({ stage: { from: 'ai' }, next: 'q' }), q: ask }));
    const { ref } = await start();
    const p = await prepareAiTurn(app.db, cipher, ref);
    if (p.kind !== 'fill') throw new Error(p.kind);
    expect(p.call.model).toBe('m1');
    const [tool] = p.call.tools;
    expect(Object.keys(tool?.parameters.properties as object)).toEqual(['titulo', 'etapa']);
    expect(JSON.stringify(p.call.messages)).toContain('Cliente: quero o X2');
    const out = await applyDealFill(app.db, ref, p.call.stepId, {
      title: 'Fone X2',
      stage: 'proposta',
    });
    expect(out?.sends.map((s) => s.text)).toEqual(['Mais algo?']);
    const c = await conv();
    expect(await dealsOf(c.id)).toMatchObject([{ stage: 'Proposta', d: { title: 'Fone X2' } }]);
    // the same answer again finds the run elsewhere
    expect(await applyDealFill(app.db, ref, 'neg', { title: 'Outro' })).toBeNull();
    expect(await dealsOf(c.id)).toHaveLength(1);
  });

  it.each([
    ['no model', { model: '' }, 'no_model'],
    ['a gone agent', null, 'missing_agent'],
  ])('%s still creates the deal, with a note', async (_n, patch, note) => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }));
    const { ref } = await start();
    const away = patch ?? { companyId: id.y };
    await withSystem(owner.db, (tx) => tx.update(aiAgents).set(away).where(eq(aiAgents.id, id.ai)));
    try {
      const p = await prepareAiTurn(app.db, cipher, ref);
      expect(p.kind === 'done' && p.outcome.sends.map((s) => s.text)).toEqual(['Mais algo?']);
    } finally {
      await withSystem(owner.db, (tx) =>
        tx.update(aiAgents).set({ model: 'm1', companyId: id.x }).where(eq(aiAgents.id, id.ai)),
      );
    }
    const c = await conv();
    expect((await dealsOf(c.id)).map((r) => r.d.title)).toEqual(['Negócio de Bia']);
    expect((await linesOf(c.id))[0]?.notes).toEqual([note, 'title']);
  });

  it.each([false, true])(
    'the message limit before the fill still creates it (simulate %s)',
    async (sim) => {
      const flow = flowOf(
        { m: { type: 'message', text: 'Anotei', next: 'neg' }, neg: aiDeal({ next: 'q' }), q: ask },
        'm',
      );
      await setFlow(flow, sim, 1);
      const { out } = await customer('quero o X2');
      expect(out.schedule.ai).toBeUndefined();
      const c = await conv();
      await sendAll(c.id);
      expect((await dealsOf(c.id)).map((r) => r.d.title)).toEqual(['Negócio de Bia']);
      expect((await linesOf(c.id))[0]?.notes).toEqual(['message_limit', 'title']);
      expect((await runOf(c.id))?.endReason).toBe('limit');
      const tested = await inX((tx) =>
        simulateFlow(tx, actor, { companyId: id.x, flow, maxMessages: 1 } as never),
      );
      expect(tested.ended?.reason).toBe('limit');
      expect(tested.deals?.[0]?.notes).toContain('message_limit');
    },
  );

  it('a deal not created keeps why the AI filled nothing', async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'b' }), b: aiDeal() }));
    const { ref } = await start();
    const out = await applyDealFill(app.db, ref, 'neg', null, 'ai_timeout');
    await applyDealFill(app.db, refOf(out?.schedule.ai as never), 'b', null, 'ai_timeout');
    const c = await conv();
    expect((await linesOf(c.id))[1]).toMatchObject({
      skipped: 'duplicate',
      notes: ['ai_timeout', 'title'],
    });
  });

  it("a message after a fill's planned reply expired asks for a new fill at once", async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }), true);
    const { ref } = await start();
    await applyDealFill(app.db, ref, 'neg', { title: 'Fone' });
    const c = await conv();
    const late = new Date(Date.now() - 11 * 60_000).toISOString();
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({
          payload: sql`jsonb_set(${messages.payload}, '{botSay,dueAt}', to_jsonb(${late}::text))`,
        })
        .where(sql`${messages.conversationId} = ${c.id} and ${messages.status} = 'pending'`),
    );
    const { out } = await customer('alô?');
    expect(out.schedule.ai).toMatchObject({ runId: ref.runId });
    // the reply never left: neither did its deal
    expect(await dealsOf(c.id)).toEqual([]);
    await applyDealFill(app.db, refOf(out.schedule.ai as never), 'neg', { title: 'Fone' });
    await sendAll(c.id);
    expect((await dealsOf(c.id)).map((r) => r.d.title)).toEqual(['Fone']);
  });

  it('a customer message meanwhile moves nothing and asks for the same fill again', async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }));
    const { ref } = await start();
    const { out } = await customer('azul');
    expect(out.sends).toEqual([]);
    expect(out.schedule.ai).toMatchObject({ runId: ref.runId, turn: ref.turn });
    const c = await conv();
    expect((await runOf(c.id))?.endedAt).toBeNull();
    const p = await prepareAiTurn(app.db, cipher, ref);
    expect(p.kind === 'fill' && JSON.stringify(p.call.messages)).toContain('Cliente: azul');
  });

  it('a retried customer message re-queues the fill its turn owes', async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }));
    const { out, e } = await customer('oi');
    const again = await botOnInbound(app.db, e);
    expect(again.schedule.ai?.turn).toBe(out.schedule.ai?.turn);
  });

  it('a message gets a new fill when nothing owes one', async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }));
    const { ref } = await start();
    const c = await conv();
    await withSystem(owner.db, (tx) =>
      tx
        .update(botRuns)
        .set({ state: sql`${botRuns.state} - 'aiQueued'` })
        .where(eq(botRuns.id, ref.runId)),
    );
    const { out } = await customer('alô?');
    expect(out.schedule.ai?.turn).toBe(ref.turn + 1);
    expect((await runOf(c.id))?.turn).toBe(ref.turn + 1);
  });

  it('a person who took over, or a handoff word, leaves no deal', async () => {
    await setFlow(flowOf({ neg: aiDeal({ next: 'q' }), q: ask }));
    const first = await start();
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    expect((await applyDealFill(app.db, first.ref, 'neg', { title: 'X' }))?.sends ?? []).toEqual(
      [],
    );
    expect(await dealsOf(c.id)).toEqual([]);

    seq += 1;
    phone = `55119${String(20_000_000 + seq)}`;
    const second = await start();
    await customer('atendente');
    expect(await applyDealFill(app.db, second.ref, 'neg', { title: 'X' })).toBeNull();
    expect(await dealsOf((await conv()).id)).toEqual([]);
  });
});

describe('with "Simular atendente" (9)', () => {
  it('message then deal: created only when the last message is sent, once', async () => {
    await setFlow(
      flowOf(
        { m: { type: 'message', text: 'Anotei', next: 'neg' }, neg: deal({ next: 'q' }), q: ask },
        'm',
      ),
      true,
    );
    await customer('oi');
    const c = await conv();
    expect(await botOut(c.id)).toHaveLength(2);
    expect(await dealsOf(c.id)).toEqual([]);
    expect(await linesOf(c.id)).toEqual([]);
    const rows = await botOut(c.id);
    await botSayStep(app.db, say(c.id, rows[0]?.id as string, 'send'));
    expect(await dealsOf(c.id)).toEqual([]);
    const last = (await sendAll(c.id)).at(-1);
    expect(last?.kind === 'send' && last.outcome?.deals).toHaveLength(1);
    expect(await dealsOf(c.id)).toHaveLength(1);
    expect((await stateOf(c.id)).aiActions).toHaveLength(1);
    // a retried send step creates no second one
    for (const m of rows) await botSayStep(app.db, say(c.id, m.id, 'send'));
    expect(await dealsOf(c.id)).toHaveLength(1);
    expect(await linesOf(c.id)).toHaveLength(1);
  });

  it('deal then a handoff text: created with the text, and never on a takeover', async () => {
    await setFlow(
      flowOf({ neg: deal({ next: 'h' }), h: { type: 'handoff', text: 'Já chamo' } }),
      true,
    );
    await customer('oi');
    const c = await conv();
    expect(await dealsOf(c.id)).toEqual([]);
    await sendAll(c.id);
    expect(await dealsOf(c.id)).toHaveLength(1);
    expect((await runOf(c.id))?.endReason).toBe('handoff');

    seq += 1;
    phone = `55119${String(20_000_000 + seq)}`;
    await customer('oi');
    const d = await conv();
    await inX((tx) => takeConversation(tx, d.id, actor));
    await sendAll(d.id);
    expect(await dealsOf(d.id)).toEqual([]);
    expect(await linesOf(d.id)).toEqual([]);
  });

  it('an AI route to a deal: a re-evaluated reply drops it, the sent one creates it', async () => {
    await setFlow(
      flowOf(
        {
          chat: {
            type: 'ai',
            agentId: id.ai,
            goal: 'Vender',
            routes: [{ name: 'fechado', when: 'comprou', next: 'neg' }],
          },
          neg: deal({ next: 'q' }),
          q: ask,
        },
        'chat',
      ),
      true,
    );
    const route = {
      kind: 'route' as const,
      name: 'fechado',
      text: 'Ótimo!',
      vars: {},
      summary: null,
    };
    const call = { aiAgentName: 'Vendas', stepId: 'chat' };
    const first = await customer('quero');
    await applyAiTurn(app.db, refOf(first.out.schedule.ai as never), call, { choice: route });
    const c = await conv();
    const second = await customer('espera');
    expect(second.out.schedule.ai).toBeTruthy();
    await sendAll(c.id);
    expect(await dealsOf(c.id)).toEqual([]);
    await applyAiTurn(app.db, refOf(second.out.schedule.ai as never), call, { choice: route });
    expect(await dealsOf(c.id)).toEqual([]);
    await sendAll(c.id);
    expect(await dealsOf(c.id)).toHaveLength(1);
  });

  it('a fill after a planned message starts once it is sent; its own turn waits too', async () => {
    await setFlow(
      flowOf(
        { m: { type: 'message', text: 'Anotei', next: 'neg' }, neg: aiDeal({ next: 'q' }), q: ask },
        'm',
      ),
      true,
    );
    const { out } = await customer('quero o X2');
    expect(out.schedule.ai).toBeUndefined();
    const c = await conv();
    const [sent] = await sendAll(c.id);
    const ai = sent?.kind === 'send' ? sent.outcome?.schedule.ai : undefined;
    if (!ai) throw new Error('no fill after the send');
    await applyDealFill(app.db, refOf(ai), 'neg', { title: 'Fone' });
    expect(await dealsOf(c.id)).toEqual([]);
    // a message while the reply is planned neither strikes it nor starts another fill
    const { out: mid } = await customer('oi?');
    expect(mid.schedule.ai).toBeUndefined();
    await sendAll(c.id);
    expect((await dealsOf(c.id)).map((r) => r.d.title)).toEqual(['Fone']);
    expect((await stateOf(c.id)).stepId).toBe('q');
  });
});

describe('the panel and the bot at once (10a)', () => {
  it('both create a deal of the same contact, with no deadlock', async () => {
    await setFlow(flowOf({ q: ask }, 'q'));
    await customer('oi');
    const c = await conv();
    const run = await runOf(c.id);
    let panel: Promise<unknown> | undefined;
    await inX(async (tx) => {
      await tx.select().from(conversations).where(eq(conversations.id, c.id)).for('update');
      const [contact] = await tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string))
        .for('update');
      if (!contact) throw new Error('no contact');
      panel = inX((other) =>
        createDeal(other, actor, {
          contactId: contact.id,
          conversationId: c.id,
          title: 'Painel',
          ownerUserId: null,
        }),
      );
      await new Promise((r) => setTimeout(r, 200));
      const made = await insertBotDeal(tx, {
        contact,
        conversationId: c.id,
        runId: run?.id as string,
        actor: { id: null, name: 'Bot Principal' },
        title: 'Do bot',
        valueCents: null,
        stage: null,
      });
      expect(made.ok).toBe(true);
    });
    await panel;
    expect((await dealsOf(c.id)).map((r) => r.d.title).sort()).toEqual(['Do bot', 'Painel']);
  });
});
