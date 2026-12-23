import { randomUUID } from 'node:crypto';
import type { Flow, RunState } from '@superbaileys/bot-engine';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BotOutcome,
  botOnIdle,
  botOnInbound,
  endRunForConversationOff,
  saveGroupBot,
} from '../src/bot.js';
import { createAgent, setNumberBot, simulate, updateAgent } from '../src/bot-agents.js';
import { type AiTurnRef, applyAiTurn } from '../src/bot-ai.js';
import { botReport } from '../src/bot-reports.js';
import { botSayStep, SAY_OVERDUE_MS } from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type Actor,
  type InboundMessage,
  ingestInbound,
  releaseConversation,
  takeConversation,
} from '../src/inbox.js';
import { createQueue, deleteQueue, distributeAgency, listQueues } from '../src/queues.js';
import {
  agencies,
  aiAgents,
  aiConnections,
  botRuns,
  companies,
  companyMembers,
  conversations,
  messages,
  queues,
  users,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// The bot's first message goes at once here; the opening wait is tested in bot-say.test.ts.
vi.mock('../src/bot-say.js', async (original) => ({
  ...(await original<typeof import('../src/bot-say.js')>()),
  OPENING_WAIT_MS: 0,
}));

// 74-flow-queue-step (AD-094): a flow, or its AI chat, hands the conversation to an inbox queue.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { agency: '', x: '', y: '', number: '', user: '', ai: '', flow: '' };
let actor: Actor;
let sales = '';
let support = '';
let foreign = '';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await asOwner(async (tx) => {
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
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u.id, role: 'admin' },
      { agencyId: a.id, companyId: y.id, userId: u.id, role: 'admin' },
    ]);
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Loja', phone: '5511900000000' })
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
    await allowConnections(tx);
    const [ai] = await tx
      .insert(aiAgents)
      .values({ agencyId: a.id, companyId: x.id, name: 'Lia', connectionId: connId, model: 'm1' })
      .returning();
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      user: u.id,
      number: n?.id,
      ai: ai?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: () => 'admin' };
  id.flow = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Triagem' }))).id;
  foreign = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
    makeQueue(tx, id.y, 'De outra'),
  );
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const makeQueue = async (tx: Parameters<typeof createQueue>[0], companyId: string, name: string) =>
  (
    await createQueue(tx, actor, {
      companyId,
      name,
      autoAssign: true,
      maxOpen: 20,
      memberIds: [id.user],
    })
  ).id;

let phone = '';
let seq = 0;
beforeEach(async () => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
  await asOwner(async (tx) => {
    await tx.delete(botRuns);
    await tx.delete(messages);
    await tx.delete(conversations);
    // a company has a limit of queues
    await tx.delete(queues).where(eq(queues.companyId, id.x));
  });
  sales = await inX((tx) => makeQueue(tx, id.x, `Vendas ${seq}`));
  support = await inX((tx) => makeQueue(tx, id.x, `Suporte ${seq}`));
});

const flowOf = (steps: Record<string, unknown>, start: string) =>
  ({ version: 2, start, steps }) as Flow;
const toQueue = (queueId = support, text: string | undefined = 'Já chamo o suporte') => ({
  type: 'queue',
  queueId,
  ...(text ? { text } : {}),
});
const menuFlow = (queueId = support) =>
  flowOf(
    {
      m: { type: 'menu', text: 'Assunto?', options: [{ label: 'Suporte', next: 'f' }] },
      f: toQueue(queueId),
    },
    'm',
  );
const chatFlow = (over: Record<string, unknown> = {}) =>
  flowOf(
    {
      ia: {
        type: 'ai',
        agentId: id.ai,
        goal: 'Vender',
        queueId: sales,
        routes: [
          { name: 'suporte', when: 'problema', next: 'f' },
          { name: 'dados', when: 'dados', next: 'q' },
        ],
        ...over,
      },
      f: toQueue(),
      q: { type: 'question', text: 'Qual seu nome?', save: { to: 'var', name: 'x' } },
    },
    'ia',
  );

async function setFlow(flow: Flow, o: { simulate?: boolean; maxMessages?: number } = {}) {
  await inX((tx) =>
    updateAgent(tx, actor, id.flow, {
      flow,
      active: true,
      maxMessages: o.maxMessages ?? 20,
      handoffKeywords: ['atendente'],
      simulate: { on: o.simulate ?? false, minSeconds: 1, maxSeconds: 1 },
    }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, id.flow));
  await asOwner((tx) => tx.update(waNumbers).set({ botLinkedAt: new Date(Date.now() - 3600_000) }));
}

async function customer(text: string, over: Partial<InboundMessage> = {}): Promise<BotOutcome> {
  const e: InboundMessage = {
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
  await ingestInbound(app.db, e);
  return botOnInbound(app.db, e);
}
const conv = async () => {
  const [c] = await asOwner((tx) => tx.select().from(conversations));
  if (!c) throw new Error('no conversation');
  return c;
};
const runOf = async () => {
  const [r] = await asOwner((tx) => tx.select().from(botRuns));
  if (!r) throw new Error('no run');
  return r;
};
const timeline = () =>
  asOwner((tx) => tx.select().from(messages).orderBy(asc(messages.createdAt), asc(messages.id)));
const endLine = async () =>
  (await timeline())
    .map((m) => m.payload as Record<string, unknown> | null)
    .find((p) => p?.event === 'bot_end');
const queueName = (n: 'Vendas' | 'Suporte') => `${n} ${seq}`;
const sendAll = async (now?: Date) => {
  const rows = (await timeline()).filter((m) => m.status === 'pending' && m.authorType === 'bot');
  for (const m of rows) {
    await botSayStep(
      app.db,
      {
        agencyId: id.agency,
        companyId: id.x,
        conversationId: m.conversationId,
        messageId: m.id,
        step: 'send',
      } as Parameters<typeof botSayStep>[1],
      ...(now ? [now] : []),
    );
  }
};
const aiTurn = async (out: BotOutcome, choice: unknown) => {
  const ai = out.schedule.ai;
  if (!ai) throw new Error('no AI turn due');
  const { delayMs: _d, ...ref } = ai;
  return applyAiTurn(app.db, ref as AiTurnRef, { aiAgentName: 'Lia', stepId: 'ia' }, {
    choice,
  } as Parameters<typeof applyAiTurn>[3]);
};
const attendant = { kind: 'attendant', text: 'Vou chamar alguém', summary: null };
const route = (name: string) => ({ kind: 'route', name, text: '', vars: {}, summary: null });
const idle = async () => {
  const [c, r] = [await conv(), await runOf()];
  await botOnIdle(app.db, {
    agencyId: id.agency,
    companyId: id.x,
    conversationId: c.id,
    runId: r.id,
    turn: r.turn,
  });
};

describe('the step (3-6)', () => {
  it('hands over to the queue, held, and round-robin gives it out', async () => {
    await setFlow(menuFlow());
    await customer('oi');
    await asOwner((tx) => tx.update(conversations).set({ queueSkipUserId: id.user }));
    const out = await customer('1');
    expect(out.sends.map((s) => s.text)).toEqual(['Já chamo o suporte']);
    expect(await conv()).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      queueId: support,
      botHold: true,
      queueHold: true,
      queueSkipUserId: null,
    });
    expect(await runOf()).toMatchObject({ endReason: 'handoff' });
    expect(await endLine()).toMatchObject({ reason: 'handoff', queueName: queueName('Suporte') });
    expect((await timeline()).some((m) => m.kind === 'note')).toBe(true);
    const report = await inX((tx) => botReport(tx, actor, { companyId: id.x, days: 2 }));
    expect(report.totals).toMatchObject({ runs: 1, handedOff: 1 });

    const given = await distributeAgency(
      app.db,
      { agencyId: id.agency, companyIds: [id.x] },
      [id.user],
      { now: new Date(Date.now() + 20_000) },
    );
    expect(given.assigned).toBe(1);
    const c = await conv();
    expect(c).toMatchObject({ ownerUserId: id.user, queueId: support });
    // given back, it stays there and the bot stays out
    await inX((tx) => releaseConversation(tx, c.id, actor));
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: support, botHold: true });
    expect((await customer('oi?')).sends).toEqual([]);
  });

  it('a queue deleted since still hands over, where it was, and says so', async () => {
    await setFlow(menuFlow());
    await customer('oi');
    await inX((tx) => deleteQueue(tx, actor, support));
    await asOwner((tx) => tx.update(conversations).set({ queueId: sales }));
    await customer('1');
    expect(await conv()).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      queueId: sales,
      botHold: true,
      queueHold: false,
    });
    expect(await endLine()).toMatchObject({ reason: 'handoff', queueGone: true });
  });

  it('a save refuses a queue of another company, a missing one and an empty one', async () => {
    const save = (flow: Flow) =>
      inX((tx) => updateAgent(tx, actor, id.flow, { flow })).then(
        () => null,
        (e: { detail?: { problems?: unknown } }) => e.detail?.problems,
      );
    const missing = (stepId: string) => [{ stepId, code: 'missing_queue' }];
    expect(await save(menuFlow(foreign))).toEqual(missing('f'));
    expect(await save(menuFlow(''))).toEqual(missing('f'));
    expect(await save(chatFlow({ queueId: foreign }))).toEqual(missing('ia'));
    expect(await save(chatFlow({ queueId: randomUUID() }))).toEqual(missing('ia'));
    expect(await save(chatFlow())).toBeNull();
  });

  it('a queue of another company in a stored flow is never used', async () => {
    await setFlow(menuFlow());
    await customer('oi');
    await asOwner(async (tx) => {
      const { botAgents } = await import('../src/schema.js');
      await tx
        .update(botAgents)
        .set({ flow: menuFlow(foreign) })
        .where(eq(botAgents.id, id.flow));
    });
    await customer('1');
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });

  it('the message limit does not lose the queue (7)', async () => {
    await setFlow(menuFlow(), { maxMessages: 2 });
    await customer('oi');
    await asOwner((tx) => tx.update(botRuns).set({ messagesSent: 2 }));
    await customer('1');
    expect(await runOf()).toMatchObject({ endReason: 'limit' });
    expect(await conv()).toMatchObject({ queueId: support, queueHold: true });
  });
});

describe('with "Simulate an attendant" (7)', () => {
  it('moves when the last message leaves', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    expect(await conv()).toMatchObject({ ownerType: 'bot', queueId: null });
    await sendAll();
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: support, queueHold: true });
  });

  it('a person who takes it keeps it where it was', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await sendAll();
    expect(await conv()).toMatchObject({ ownerUserId: id.user, queueId: null });
    expect((await endLine())?.queueName).toBeUndefined();
  });

  it('a handoff word during the goodbye keeps the queue the flow chose', async () => {
    await setFlow(chatFlow(), { simulate: true });
    const first = await customer('deu problema');
    await aiTurn(first, route('suporte'));
    await customer('quero um atendente');
    expect(await runOf()).toMatchObject({ endReason: 'customer_asked' });
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: support });
  });

  it('a goodbye that expired keeps the queue for the idle end, not for a later answer', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    expect(await conv()).toMatchObject({ ownerType: 'bot', queueId: null });
    await idle();
    expect(await runOf()).toMatchObject({ endReason: 'idle' });
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: support, queueHold: true });
  });

  it('silence while the goodbye is still planned keeps the queue too', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await idle();
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: support, queueHold: true });
  });

  it("a plain handoff whose goodbye expired does not fall back to the AI chat's queue", async () => {
    const flow = chatFlow();
    flow.steps.f = { type: 'handoff', text: 'Já chamo' };
    await setFlow(flow, { simulate: true });
    await aiTurn(await customer('deu problema'), route('suporte'));
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    await idle();
    expect(await runOf()).toMatchObject({ endReason: 'idle' });
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });

  it('an answer after an expired goodbye forgets that queue', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    await customer('nada disso');
    await sendAll();
    expect((await runOf()).state).not.toHaveProperty('droppedQueueId');
    await idle();
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });
});

describe('the queue of an AI chat (2, 8)', () => {
  it("takes the AI's transfer, a handoff word and the customer's silence", async () => {
    await setFlow(chatFlow());
    await aiTurn(await customer('oi'), attendant);
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: sales, queueHold: true });
    expect(await endLine()).toMatchObject({ queueName: queueName('Vendas') });
    for (const end of ['word', 'silence'] as const) {
      await asOwner(async (tx) => {
        await tx.delete(botRuns);
        await tx.delete(messages);
        await tx.delete(conversations);
      });
      await customer('oi');
      if (end === 'word') await customer('atendente');
      else await idle();
      expect(await runOf()).toMatchObject({
        endReason: end === 'word' ? 'customer_asked' : 'idle',
      });
      expect(await conv()).toMatchObject({ status: 'waiting', queueId: sales });
    }
  });

  it.each(['ai_error', 'idle', 'word'] as const)(
    'an edit made meanwhile counts for every end: %s',
    async (end) => {
      for (const [was, now] of [
        [sales, support],
        [undefined, support],
        [sales, undefined],
      ]) {
        await asOwner(async (tx) => {
          await tx.delete(botRuns);
          await tx.delete(messages);
          await tx.delete(conversations);
        });
        await setFlow(chatFlow({ queueId: was }));
        const out = await customer('oi');
        await setFlow(chatFlow({ queueId: now }));
        if (end === 'idle') await idle();
        else if (end === 'word') await customer('atendente');
        else {
          const { delayMs: _d, ...ref } = out.schedule.ai as NonNullable<typeof out.schedule.ai>;
          await applyAiTurn(app.db, ref as AiTurnRef, { aiAgentName: 'Lia', stepId: 'ia' }, {
            error: 'timeout',
          } as Parameters<typeof applyAiTurn>[3]);
        }
        expect((await runOf()).endReason).toBe(end === 'word' ? 'customer_asked' : end);
        expect(await conv()).toMatchObject({ status: 'waiting', queueId: now ?? null });
      }
    },
  );

  it('a chat turned into another step leaves its queue behind', async () => {
    await setFlow(chatFlow());
    await customer('oi');
    await setFlow(
      flowOf(
        {
          ia: { type: 'question', text: '?', save: { to: 'var', name: 'x' }, next: 'h' },
          h: { type: 'handoff' },
        },
        'ia',
      ),
    );
    await customer('Bia');
    expect(await runOf()).toMatchObject({ endReason: 'handoff' });
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });

  it('follows an edit of the flow made meanwhile', async () => {
    await setFlow(chatFlow({ queueId: undefined }));
    const out = await customer('oi');
    await setFlow(chatFlow({ queueId: support }));
    await aiTurn(out, attendant);
    expect(await conv()).toMatchObject({ queueId: support });
  });

  it('ends with the chat: a route to another step leaves it behind', async () => {
    await setFlow(chatFlow());
    await aiTurn(await customer('oi'), route('dados'));
    expect((await runOf()).state as RunState).not.toHaveProperty('queueId');
    await customer('atendente');
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });

  it('a bridge to another flow leaves it behind too', async () => {
    const other = await inX((tx) =>
      createAgent(tx, actor, { companyId: id.x, name: `Outro ${seq}` }),
    );
    await inX((tx) =>
      updateAgent(tx, actor, other.id, {
        flow: flowOf(
          { q: { type: 'question', text: 'Nome?', save: { to: 'var', name: 'x' } } },
          'q',
        ),
      }),
    );
    const flow = chatFlow();
    flow.steps.f = { type: 'bridge', flowId: other.id };
    await setFlow(flow);
    await aiTurn(await customer('oi'), route('suporte'));
    expect((await runOf()).state).toMatchObject({ flowId: other.id });
    await idle();
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null });
  });

  it('is not used when a person switches the bot off here', async () => {
    await setFlow(chatFlow());
    await customer('oi');
    const c = await conv();
    await inX((tx) => endRunForConversationOff(tx, c.id));
    expect(await runOf()).toMatchObject({ endReason: 'conversation_off' });
    expect(await conv()).toMatchObject({ status: 'waiting', queueId: null, queueHold: false });
  });
});

describe('groups (9)', () => {
  const jid = '120363000011111@g.us';
  const say = (text: string) =>
    customer(text, { chatJid: jid, sender: { jid: '111111111111111@lid', pushName: 'Bia' } });
  const start = async (flow: Flow) => {
    await setFlow(flow);
    await say('oi');
    const c = await conv();
    await inX((tx) =>
      saveGroupBot(tx, actor, c.id, {
        agentId: id.flow,
        keywords: ['bot'],
        participantMode: 'all',
        participants: [],
      }),
    );
    await asOwner((tx) => tx.update(waGroups).set({ botSince: new Date(Date.now() - 3600_000) }));
    await say('oi bot');
  };

  it('the step puts a group in the queue, held, and nobody gets it by turns', async () => {
    await start(menuFlow());
    await say('1');
    expect(await conv()).toMatchObject({
      status: 'waiting',
      queueId: support,
      botHold: true,
      queueHold: true,
    });
    const given = await distributeAgency(
      app.db,
      { agencyId: id.agency, companyIds: [id.x] },
      [id.user],
      { now: new Date(Date.now() + 20_000) },
    );
    expect(given.assigned).toBe(0);
  });

  it('is held only by the group rule, and a resolved run never enters the queue', async () => {
    await start(menuFlow());
    await asOwner((tx) => tx.update(botRuns).set({ messagesSent: 20 }));
    await say('1');
    expect(await runOf()).toMatchObject({ endReason: 'limit' });
    expect(await conv()).toMatchObject({ queueId: support, botHold: false, queueHold: false });
  });

  it('silence that resolves the group leaves the queue out', async () => {
    await start(chatFlow());
    await idle();
    expect(await conv()).toMatchObject({ status: 'resolved', queueId: null, queueHold: false });
  });
});

describe('around it (11, 14)', () => {
  it('"Test" names the queue and changes nothing', async () => {
    const run = (flow: Flow) => inX((tx) => simulate(tx, actor, { companyId: id.x, flow }));
    const r = await run(flowOf({ f: toQueue() }, 'f'));
    expect(r).toMatchObject({
      replies: ['Já chamo o suporte'],
      ended: { reason: 'handoff', queue: queueName('Suporte') },
      path: [{ id: 'f' }],
    });
    expect((await run(flowOf({ f: toQueue(foreign) }, 'f'))).ended).toEqual({
      reason: 'handoff',
      queueGone: true,
    });
    const first = await run(chatFlow());
    expect(first).toMatchObject({ awaitingAi: true });
    const asked = await inX((tx) =>
      simulate(tx, actor, {
        companyId: id.x,
        flow: chatFlow(),
        state: first.state,
        text: 'atendente',
      }),
    );
    expect(asked.ended).toEqual({ reason: 'customer_asked', queue: queueName('Vendas') });
  });

  it('a queue tells which flows send to it, only for one company', async () => {
    await setFlow(chatFlow());
    const one = await inX((tx) => listQueues(tx, actor, id.x));
    expect(one.find((q) => q.id === sales)?.flows).toEqual(['Triagem']);
    expect(one.find((q) => q.id === support)?.flows).toEqual(['Triagem']);
    await setFlow(menuFlow());
    const two = await inX((tx) => listQueues(tx, actor, id.x));
    expect(two.find((q) => q.id === sales)?.flows).toEqual([]);
    expect((await inX((tx) => listQueues(tx, actor)))[0]).not.toHaveProperty('flows');
  });
});
