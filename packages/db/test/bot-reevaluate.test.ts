import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type DeferredCrm, dryRunCrmTool } from '../src/ai-crm.js';
import { checkAgentMcp } from '../src/ai-mcp.js';
import { botOnInbound } from '../src/bot.js';
import { createAgent, setNumberBot, updateAgent } from '../src/bot-agents.js';
import { type AiTurnRef, applyAiTurn, contextOf, prepareAiTurn } from '../src/bot-ai.js';
import { REEVALUATE_MAX } from '../src/bot-pending.js';
import { botSayStep } from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import { type Actor, type InboundMessage, ingestInbound, takeConversation } from '../src/inbox.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  aiTranscription,
  aiUsage,
  botRuns,
  companies,
  contacts,
  conversations,
  deals,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 56-bot-reevaluate (AD-072): with "Simulate an attendant" on, a turn's actions wait for its last
// message; a customer message re-evaluates a planned AI reply; deferred CRM and MCP writes.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { agency: '', x: '', y: '', number: '', user: '', conn: '', ai: '', aiY: '' };
let actor: Actor;
let mainId = '';
let supportId = '';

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
  supportId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Suporte' }))).id;
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const mainFlow = (over: Record<string, unknown> = {}): Flow =>
  ({
    version: 2,
    start: 'vendas',
    steps: {
      vendas: {
        type: 'ai',
        agentId: id.ai,
        goal: 'Vender',
        routes: [
          { name: 'fechado', when: 'comprou', fields: [{ name: 'produto' }], next: 'fim' },
          { name: 'suporte', when: 'reclamou', next: 'ponte' },
          { name: 'outra_ia', when: 'outra', next: 'vendas2' },
        ],
        ...over,
      },
      vendas2: {
        type: 'ai',
        agentId: id.ai,
        goal: 'Outra etapa',
        routes: [{ name: 'volta', when: 'volta', next: 'vendas' }],
      },
      fim: { type: 'end', text: 'Anotado: {{produto}}' },
      ponte: { type: 'bridge', flowId: supportId },
    },
  }) as Flow;

let seq = 0;
let phone = '';

beforeEach(async () => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
  // `produto` comes with the run, from another path of the main flow
  await inX((tx) =>
    updateAgent(
      tx,
      actor,
      supportId,
      {
        flow: {
          version: 2,
          start: 's',
          steps: {
            s: { type: 'message', text: 'Suporte aqui, {{produto}}', next: 'q' },
            q: { type: 'question', text: 'Pedido?', save: { to: 'var', name: 'pedido' } },
          },
        },
      },
      { checkVariables: false },
    ),
  );
  await inX((tx) =>
    updateAgent(tx, actor, mainId, {
      flow: mainFlow(),
      active: true,
      maxMessages: 20,
      handoffKeywords: ['atendente'],
      simulate: { on: true, minSeconds: 1, maxSeconds: 1 },
    }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, mainId));
  await withSystem(owner.db, (tx) =>
    tx
      .update(waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
      .where(eq(waNumbers.id, id.number)),
  );
});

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

/** A customer message that starts or feeds the run, and the AI turn it queued. */
async function aiTurnFor(text: string) {
  const { out } = await customer(text);
  const ai = out.schedule.ai;
  if (!ai) throw new Error('no ai turn queued');
  return refOf(ai);
}

type Pending = {
  turnId: string;
  turn: number;
  aiStep: boolean;
  awaitAi?: boolean;
  next: { stepId: string | null };
  end?: { reason: string };
};
const stateOf = async (cid: string) =>
  (await runOf(cid))?.state as { stepId: string | null; pending?: Pending; reevaluations?: number };

const botOut = async (cid: string) =>
  (await timeline(cid)).filter((m) => m.authorType === 'bot' && m.direction === 'out');

const say = (cid: string, messageId: string, step: 'typing' | 'send') => ({
  agencyId: id.agency,
  companyId: id.x,
  conversationId: cid,
  messageId,
  step,
});

/** The AI answers `text` (or routes) on the turn a customer message queued. */
async function aiAnswers(text: string, choice?: Parameters<typeof applyAiTurn>[3]) {
  const ref = await aiTurnFor(text);
  const out = await applyAiTurn(
    app.db,
    ref,
    { aiAgentName: 'Vendas', stepId: 'vendas' },
    choice ?? { choice: { kind: 'reply', text: 'Resposta planejada.' } },
  );
  return { ref, out };
}

/** Runs the send step of every still-planned message, in order. */
async function sendAll(cid: string) {
  const outs = [];
  const rows = (await botOut(cid)).sort((a, b) =>
    String((a.payload as { botSay?: { dueAt: string } }).botSay?.dueAt).localeCompare(
      String((b.payload as { botSay?: { dueAt: string } }).botSay?.dueAt),
    ),
  );
  for (const m of rows) {
    if (m.status !== 'pending') continue;
    outs.push(await botSayStep(app.db, say(cid, m.id, 'send')));
  }
  return outs;
}

describe('117-flow-loops: a message while the reply that closes a loop is going out (4)', () => {
  it('the AI answers it after the commit instead of waiting', async () => {
    const f = mainFlow();
    const flow = {
      ...f,
      steps: {
        vendas: { ...f.steps.vendas, routes: [{ name: 'r', when: 'w', next: 'vendas2' }] },
        vendas2: { ...f.steps.vendas2, routes: [{ name: 'r', when: 'w', next: 'msg' }] },
        msg: { type: 'message', text: 'Você é legal.', next: 'vendas' },
      },
    } as Flow;
    await inX((tx) => updateAgent(tx, actor, mainId, { flow }));
    const turn = async (ref: AiTurnRef, stepId: string, text = '') =>
      applyAiTurn(
        app.db,
        ref,
        { aiAgentName: 'V', stepId },
        { choice: { kind: 'route', name: 'r', text, vars: {}, summary: null } },
      );
    const owed = (ai?: Parameters<typeof refOf>[0]) => {
      if (!ai) throw new Error('no ai turn queued');
      return refOf(ai);
    };
    const one = await turn(await aiTurnFor('oi'), 'vendas');
    await turn(owed(one.schedule.ai), 'vendas2');
    const cid = (await conv()).id;
    const sent = (await sendAll(cid)).at(-1);
    const three = await turn(
      owed(sent?.kind === 'send' ? sent.outcome?.schedule.ai : undefined),
      'vendas',
    );
    await turn(owed(three.schedule.ai), 'vendas2', 'Certo!');
    const waits = async () => (await stateOf(cid)).pending as Pending & { next: { loop?: object } };
    expect((await waits()).next).toMatchObject({ stepId: 'vendas', loop: { waits: true } });
    // the reply is on its way out, so it is not thought over again
    const last = (await botOut(cid)).find((m) => m.text === 'Certo!');
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ status: 'sent' })
        .where(eq(messages.id, last?.id as string)),
    );
    await customer('espera');
    expect((await waits()).awaitAi).toBe(true);
    expect((await waits()).next.loop).toBeUndefined();
  });
});

describe('S1: a planned turn keeps its actions until its last message is queued (1-3)', () => {
  it('a planned reply bumps the turn and the count now; its step change waits (1)', async () => {
    const { ref, out } = await aiAnswers('oi');
    expect(out.sends).toHaveLength(1);
    expect(out.sends[0]?.say).toBeTruthy();
    expect(out.schedule.ai).toBeUndefined();
    expect(out.schedule.idle?.turn).toBe(ref.turn + 1);
    const c = await conv();
    const run = await runOf(c.id);
    expect(run?.turn).toBe(ref.turn + 1);
    expect(run?.messagesSent).toBe(1);
    const s = await stateOf(c.id);
    expect(s.pending).toMatchObject({ turn: ref.turn + 1, aiStep: true });
    expect((s as { aiQueued?: number }).aiQueued).toBeUndefined();
    // a retried AI job for the old turn is stale (break C1)
    const again = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'de novo' } },
    );
    expect(again.sends).toEqual([]);
  });

  it('a route to the end waits: the run ends and the route event appears only at the send (1, 2)', async () => {
    await aiAnswers('quero comprar', {
      choice: {
        kind: 'route',
        name: 'fechado',
        text: 'Perfeito!',
        vars: { produto: 'X2' },
        summary: null,
      },
    });
    const c = await conv();
    expect((await runOf(c.id))?.endedAt).toBeNull();
    const before = await timeline(c.id);
    expect(before.some((m) => (m.payload as { event?: string })?.event === 'bot_route')).toBe(
      false,
    );
    const outs = await sendAll(c.id);
    expect(outs.every((o) => o.kind === 'send')).toBe(true);
    const run = await runOf(c.id);
    expect(run?.endedAt).not.toBeNull();
    const after = await timeline(c.id);
    expect(after.some((m) => (m.payload as { event?: string })?.event === 'bot_route')).toBe(true);
    // the second send step finds nothing more to commit
    const last = outs.at(-1);
    expect(last?.kind === 'send' && last.outcome?.changed).toBeTruthy();
  });

  it('the commit owes the AI turn when the reply waits for an answer, once (2)', async () => {
    await aiAnswers('oi');
    const c = await conv();
    const [first] = await sendAll(c.id);
    expect(first?.kind).toBe('send');
    const s = await stateOf(c.id);
    expect(s.pending).toBeUndefined();
    expect(s.stepId).toBe('vendas');
    // the same send step again: no second commit
    const m = (await botOut(c.id))[0];
    const again = await botSayStep(app.db, say(c.id, m?.id as string, 'send'));
    // only what the commit owed is asked again; nothing is committed twice
    expect(again.kind === 'send' && again.outcome?.changed).toBeNull();
  });

  it('a person taking the conversation drops the pending actions (3)', async () => {
    await aiAnswers('quero comprar', {
      choice: { kind: 'route', name: 'fechado', text: 'Ok', vars: { produto: 'X' }, summary: null },
    });
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    const run = await runOf(c.id);
    expect(run?.endReason).toBe('human');
    expect((run?.state as { pending?: unknown } | undefined)?.pending).toBeUndefined();
    expect((await botOut(c.id)).every((m) => m.failureReason === 'bot_cancelled')).toBe(true);
    expect(
      (await timeline(c.id)).some((m) => (m.payload as { event?: string })?.event === 'bot_route'),
    ).toBe(false);
  });

  it('a handoff keyword cancels the reply and hands off at once (4)', async () => {
    await aiAnswers('oi');
    const c = await conv();
    const { out } = await customer('quero um atendente');
    expect(out.sends).toHaveLength(1);
    const run = await runOf(c.id);
    expect(run?.endReason).toBe('customer_asked');
    expect((run?.state as { pending?: unknown } | undefined)?.pending).toBeUndefined();
    const rows = await botOut(c.id);
    expect(rows.filter((m) => m.failureReason === 'bot_cancelled')).toHaveLength(1);
    expect(rows.filter((m) => m.status === 'pending')).toHaveLength(1);
  });
});

describe('S2: a customer message re-evaluates a planned AI reply (6-9)', () => {
  it('strikes the reply, drops its actions and asks the AI again on a new turn (6, 9)', async () => {
    const { ref } = await aiAnswers('quero comprar', {
      choice: {
        kind: 'route',
        name: 'fechado',
        text: 'Fechado!',
        vars: { produto: 'X' },
        summary: null,
      },
    });
    const c = await conv();
    const { out } = await customer('espera, mudei de ideia');
    expect(out.schedule.ai).toMatchObject({ turn: ref.turn + 2, delayMs: 4000 });
    const rows = await botOut(c.id);
    expect(rows.map((m) => m.failureReason)).toEqual(['bot_reevaluated', 'bot_reevaluated']);
    const s = await stateOf(c.id);
    expect(s.pending).toBeUndefined();
    expect(s.reevaluations).toBe(1);
    expect(s.stepId).toBe('vendas');
    expect((await runOf(c.id))?.endedAt).toBeNull();
    // the AI does not read its struck reply (9)
    const ctx = await inX((tx) => contextOf(tx, c.id));
    expect(ctx.map((m) => m.text)).not.toContain('Fechado!');
    expect(ctx.map((m) => m.text)).toContain('espera, mudei de ideia');
    const p = await prepareAiTurn(app.db, cipher, refOf(out.schedule.ai as never));
    expect(p.kind).toBe('call');
  });

  it('the AI reads an automatic greeting before the words it answers (67, criterion 5)', async () => {
    await customer('oi');
    await ingestInbound(app.db, {
      ...inbound('Obrigado pelo contato!'),
      fromMe: true,
      automatic: true,
      timestamp: Math.floor(Date.now() / 1000) + 1,
    });
    const c = await conv();
    const ctx = await inX((tx) => contextOf(tx, c.id));
    expect(ctx.slice(-2).map((m) => m.text)).toEqual(['Obrigado pelo contato!', 'oi']);
  });

  it('after a message left, the customer message waits for the commit instead (7)', async () => {
    await aiAnswers('quero comprar', {
      choice: {
        kind: 'route',
        name: 'fechado',
        text: 'Perfeito!',
        vars: { produto: 'X2' },
        summary: null,
      },
    });
    const c = await conv();
    const rows = await botOut(c.id);
    expect(rows).toHaveLength(2);
    const first = rows.find((m) => m.text === 'Perfeito!');
    await botSayStep(app.db, say(c.id, first?.id as string, 'send'));
    const { out } = await customer('e o preço?');
    expect(out.schedule.ai).toBeUndefined();
    expect((await stateOf(c.id)).pending).toBeTruthy();
    expect((await botOut(c.id)).some((m) => m.failureReason === 'bot_reevaluated')).toBe(false);
    await sendAll(c.id);
    expect((await runOf(c.id))?.endReason).toBe('end');
  });

  it(`stops re-evaluating after ${REEVALUATE_MAX} times without a commit (7)`, async () => {
    const { ref } = await aiAnswers('oi');
    const c = await conv();
    let turn = ref.turn + 1;
    for (let i = 0; i < REEVALUATE_MAX; i += 1) {
      const { out } = await customer(`mais uma ${i}`);
      const ai = out.schedule.ai;
      expect(ai?.turn).toBe(turn + 1);
      turn = (ai?.turn ?? 0) + 1;
      await applyAiTurn(
        app.db,
        refOf(ai as never),
        { aiAgentName: 'Vendas', stepId: 'vendas' },
        { choice: { kind: 'reply', text: `resposta ${i}` } },
      );
    }
    const { out } = await customer('e agora?');
    expect(out.schedule.ai).toBeUndefined();
    expect((await stateOf(c.id)).pending?.awaitAi).toBe(true);
    // a commit resets the count
    await sendAll(c.id);
    expect((await stateOf(c.id)).reevaluations).toBeUndefined();
  });

  it('a flow (non-AI) turn is never re-evaluated (10)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, mainId, {
        flow: {
          version: 2,
          start: 'q',
          steps: {
            q: { type: 'question', text: 'Seu nome?', save: { to: 'var', name: 'nome' } },
          },
        } as Flow,
      }),
    );
    await customer('oi');
    const c = await conv();
    const { out } = await customer('Bia');
    expect(out.sends).toEqual([]);
    expect((await botOut(c.id)).map((m) => m.status)).toEqual(['pending']);
  });
});

describe('S3: tool writes of a planned turn (11, 13)', () => {
  it('a deferred note is written at the commit, never when the reply is re-evaluated (11)', async () => {
    const ref = await aiTurnFor('oi');
    const call = {
      contactId: (await conv()).contactId,
      crm: { fields: [], tags: [] },
      offered: ['internal_note'],
      aiAgentName: 'Vendas',
      flowName: 'Principal',
    };
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'Anotado.' } },
      { crm: [{ tool: 'internal_note', args: { text: 'Cliente quer o X2' } }], mcp: [], call },
    );
    const c = await conv();
    const notes = async () =>
      (await timeline(c.id)).filter((m) => m.kind === 'note' && m.text === 'Cliente quer o X2');
    expect(await notes()).toHaveLength(0);
    await sendAll(c.id);
    expect(await notes()).toHaveLength(1);
  });

  it('a write planned before the tools were renamed is done as the tool it means (95: 4)', async () => {
    const ref = await aiTurnFor('oi');
    const c = await conv();
    const call = {
      contactId: c.contactId,
      crm: { fields: [], tags: [] },
      offered: ['nota_interna', 'criar_negocio'],
      aiAgentName: 'Vendas',
      flowName: 'Principal',
    };
    const crm = [
      { tool: 'nota_interna', args: { texto: 'Cliente quer o X3' } },
      { tool: 'criar_negocio', args: { titulo: 'Pedido X3', valor: '10' } },
    ] as unknown as DeferredCrm[];
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'Anotado.' } },
      { crm, mcp: [], call },
    );
    await sendAll(c.id);
    expect((await timeline(c.id)).map((m) => m.text)).toContain('Cliente quer o X3');
    const made = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(deals)
        .where(eq(deals.contactId, c.contactId as string)),
    );
    expect(made).toMatchObject([{ title: 'Pedido X3', valueCents: 1000 }]);
  });

  it('a dry run answers like the write and writes nothing, seeing earlier deferred calls (11)', async () => {
    const ref = await aiTurnFor('oi');
    const call = {
      contactId: (await conv()).contactId,
      crm: { fields: [], tags: [] },
      offered: ['internal_note'],
      aiAgentName: 'Vendas',
      flowName: 'Principal',
    } as unknown as Parameters<typeof dryRunCrmTool>[2];
    const r = await dryRunCrmTool(app.db, ref, call, 'internal_note', { text: 'Uma nota' }, []);
    expect(r.ok).toBe(true);
    // the same note again in the same turn, after the first one deferred, is seen as written
    const again = await dryRunCrmTool(app.db, ref, call, 'internal_note', { text: 'Outra' }, [
      { tool: 'internal_note', args: { text: 'Uma nota' } },
    ]);
    expect(again.content).toBe('feito: nota já registrada neste turno');
    const c = await conv();
    expect((await timeline(c.id)).some((m) => m.kind === 'note')).toBe(false);
  });

  it('a deferred write that fails at the commit leaves a note for the attendant (11)', async () => {
    const ref = await aiTurnFor('oi');
    const call = {
      contactId: (await conv()).contactId,
      crm: { fields: [], tags: [] },
      offered: ['internal_note'],
      aiAgentName: 'Vendas',
      flowName: 'Principal',
    };
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'Ok.' } },
      { crm: [{ tool: 'internal_note', args: { text: '' } }], mcp: [], call },
    );
    const c = await conv();
    await sendAll(c.id);
    const note = (await timeline(c.id)).find((m) => m.text?.startsWith('Ação do bot não aplicada'));
    expect(note?.text).toBe('Ação do bot não aplicada: Nota interna');
  });

  it('an AI error with deferred writes applies them at once (11a)', async () => {
    const ref = await aiTurnFor('oi');
    const call = {
      contactId: (await conv()).contactId,
      crm: { fields: [], tags: [] },
      offered: ['internal_note'],
      aiAgentName: 'Vendas',
      flowName: 'Principal',
    };
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { error: 'empty_answer' },
      { crm: [{ tool: 'internal_note', args: { text: 'Nota do erro' } }], mcp: [], call },
    );
    const c = await conv();
    expect((await timeline(c.id)).some((m) => m.text === 'Nota do erro')).toBe(true);
  });

  it('an MCP pick takes a run mode; a wrong one is refused (13)', async () => {
    const agent = { agencyId: id.agency, companyId: id.x };
    const sid = randomUUID();
    const code = await inX((tx) =>
      checkAgentMcp(tx, agent, [
        { serverId: sid, global: false, tool: 't', runMode: 'later' as 'now' },
      ]),
    ).catch((e) => e.code);
    expect(code).toBe('invalid_run_mode');
    // a kept pick keeps its mode; a new one defaults to after_send
    const kept = { serverId: sid, global: false, tool: 't', runMode: 'now' as const };
    const out = await inX((tx) =>
      checkAgentMcp(tx, agent, [{ serverId: sid, global: false, tool: 't' }], [kept]),
    );
    expect(out[0]?.runMode).toBe('now');
    const other = { serverId: sid, global: false, tool: 'u' };
    const both = await inX((tx) =>
      checkAgentMcp(tx, agent, [{ serverId: sid, global: false, tool: 't' }, other], [kept, other]),
    );
    expect(both[1]?.runMode).toBe('after_send');
  });
});

describe('review fixes: dropped turns, retries and counts', () => {
  it('a message that expires drops the turn and its sibling never leaves alone (review 2, 3)', async () => {
    const { out } = await aiAnswers('quero comprar', {
      choice: {
        kind: 'route',
        name: 'fechado',
        text: 'Perfeito!',
        vars: { produto: 'X2' },
        summary: null,
      },
    });
    // an ending turn still schedules the idle timer, which ends a run whose turn was dropped
    expect(out.schedule.idle).toBeTruthy();
    const c = await conv();
    const [first] = await botOut(c.id);
    if (!first) throw new Error('no plan');
    const payload = first.payload as { botSay: object };
    // push the first one past its overdue limit
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({
          payload: {
            ...payload,
            botSay: {
              ...payload.botSay,
              dueAt: new Date(Date.now() - 11 * 60_000).toISOString(),
            },
          },
        })
        .where(eq(messages.id, first?.id as string)),
    );
    const r = await botSayStep(app.db, say(c.id, first?.id as string, 'send'));
    expect(r.kind).toBe('cancelled');
    const rows = await botOut(c.id);
    expect(rows.every((m) => m.status === 'failed')).toBe(true);
    expect((await stateOf(c.id)).pending).toBeUndefined();
    expect((await runOf(c.id))?.endedAt).toBeNull();
  });

  it('a send step retried after its commit asks again for the owed AI turn (review 1)', async () => {
    await aiAnswers('oi');
    const c = await conv();
    const [m] = await botOut(c.id);
    const first = await botSayStep(app.db, say(c.id, m?.id as string, 'send'));
    expect(first.kind === 'send' && first.outcome).toBeTruthy();
    // the commit kept the run on its AI step without an owed AI turn; a reply that waits for the
    // customer owes the idle timer again
    const again = await botSayStep(app.db, say(c.id, m?.id as string, 'send'));
    expect(again.kind).toBe('send');
    expect(again.kind === 'send' && again.outcome?.schedule.idle).toBeTruthy();
  });

  it('a re-evaluated reply gives its count back (review 6)', async () => {
    await aiAnswers('oi');
    const c = await conv();
    expect((await runOf(c.id))?.messagesSent).toBe(1);
    await customer('na verdade...');
    expect((await runOf(c.id))?.messagesSent).toBe(0);
  });

  it('a pending route away from the AI step does not owe it an answer (review 7)', async () => {
    await aiAnswers('quero comprar', {
      choice: {
        kind: 'route',
        name: 'fechado',
        text: 'Perfeito!',
        vars: { produto: 'X2' },
        summary: null,
      },
    });
    const c = await conv();
    const [first] = await botOut(c.id);
    await botSayStep(app.db, say(c.id, first?.id as string, 'send'));
    await customer('obrigado');
    expect((await stateOf(c.id)).pending?.awaitAi).toBeUndefined();
  });
});
