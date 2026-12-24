import { randomUUID } from 'node:crypto';
import type { Flow, RunState } from '@superbaileys/bot-engine';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  createDepartment,
  deleteDepartment,
  distributeDepartments,
  listDepartments,
} from '../src/departments.js';
import {
  type Actor,
  type InboundMessage,
  ingestInbound,
  releaseConversation,
  takeConversation,
} from '../src/inbox.js';
import {
  aiAgents,
  aiConnections,
  botRuns,
  conversations,
  departments,
  messages,
  users,
  waGroups,
  waNumbers,
  workspaceMembers,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';
import { expectStoredNames } from './stored-names.js';

// The bot's first message goes at once here; the opening wait is tested in bot-say.test.ts.
vi.mock('../src/bot-say.js', async (original) => ({
  ...(await original<typeof import('../src/bot-say.js')>()),
  OPENING_WAIT_MS: 0,
}));

// 74-flow-queue-step (AD-094): a flow, or its AI chat, hands the conversation to a department.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { x: '', y: '', number: '', user: '', ai: '', flow: '' };
let actor: Actor;
let sales = '';
let support = '';
let foreign = '';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await asOwner(async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    if (!x || !y || !u) throw new Error('seed');
    await tx.insert(workspaceMembers).values([
      { workspaceId: x.id, userId: u.id, role: 'admin' },
      { workspaceId: y.id, userId: u.id, role: 'admin' },
    ]);
    const [n] = await tx
      .insert(waNumbers)
      .values({ workspaceId: x.id, label: 'Loja', phone: '5511900000000' })
      .returning();
    const connId = randomUUID();
    await tx.insert(aiConnections).values({
      id: connId,
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: cipher.encrypt(Buffer.from('sk-test-key-1234'), `ai_connections:${connId}:api_key`),
      keyHint: '1234',
    });
    await allowConnections(tx);
    const [ai] = await tx
      .insert(aiAgents)
      .values({ workspaceId: x.id, name: 'Lia', connectionId: connId, model: 'm1' })
      .returning();
    Object.assign(id, {
      x: x.id,
      y: y.id,
      user: u.id,
      number: n?.id,
      ai: ai?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: () => 'admin' };
  id.flow = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Triagem' }))).id;
  foreign = await withTenant(app.db, { workspaceIds: [id.y] }, (tx) =>
    makeDepartment(tx, id.y, 'De outra'),
  );
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const makeDepartment = async (
  tx: Parameters<typeof createDepartment>[0],
  workspaceId: string,
  name: string,
) =>
  (
    await createDepartment(tx, actor, {
      workspaceId,
      name,
      autoAssign: true,
      maxOpen: 20,
      memberIds: [id.user],
    })
  ).id;

let phone = '';
let seq = 0;
// whatever a test wrote, v0.1.0 can read (124-departments criterion 4)
afterEach(() => expectStoredNames(owner.db));

beforeEach(async () => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
  await asOwner(async (tx) => {
    await tx.delete(botRuns);
    await tx.delete(messages);
    await tx.delete(conversations);
    // a workspace has a limit of departments
    await tx.delete(departments).where(eq(departments.workspaceId, id.x));
  });
  sales = await inX((tx) => makeDepartment(tx, id.x, `Vendas ${seq}`));
  support = await inX((tx) => makeDepartment(tx, id.x, `Suporte ${seq}`));
});

const flowOf = (steps: Record<string, unknown>, start: string) =>
  ({ version: 2, start, steps }) as Flow;
const toDepartment = (departmentId = support, text: string | undefined = 'Já chamo o suporte') => ({
  type: 'department',
  departmentId,
  ...(text ? { text } : {}),
});
const menuFlow = (departmentId = support) =>
  flowOf(
    {
      m: { type: 'menu', text: 'Assunto?', options: [{ label: 'Suporte', next: 'f' }] },
      f: toDepartment(departmentId),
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
        departmentId: sales,
        routes: [
          { name: 'suporte', when: 'problema', next: 'f' },
          { name: 'dados', when: 'dados', next: 'q' },
        ],
        ...over,
      },
      f: toDepartment(),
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
    workspaceId: id.x,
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
const departmentName = (n: 'Vendas' | 'Suporte') => `${n} ${seq}`;
const sendAll = async (now?: Date) => {
  const rows = (await timeline()).filter((m) => m.status === 'pending' && m.authorType === 'bot');
  for (const m of rows) {
    await botSayStep(
      app.db,
      {
        workspaceId: id.x,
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
    workspaceId: id.x,
    conversationId: c.id,
    runId: r.id,
    turn: r.turn,
  });
};

describe('the step (3-6)', () => {
  it('hands over to the department, held, and round-robin gives it out', async () => {
    await setFlow(menuFlow());
    await customer('oi');
    await asOwner((tx) => tx.update(conversations).set({ departmentSkipUserId: id.user }));
    const out = await customer('1');
    expect(out.sends.map((s) => s.text)).toEqual(['Já chamo o suporte']);
    expect(await conv()).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      departmentId: support,
      botHold: true,
      departmentHold: true,
      departmentSkipUserId: null,
    });
    expect(await runOf()).toMatchObject({ endReason: 'handoff' });
    expect(await endLine()).toMatchObject({
      reason: 'handoff',
      departmentName: departmentName('Suporte'),
    });
    expect((await timeline()).some((m) => m.kind === 'note')).toBe(true);
    const report = await inX((tx) => botReport(tx, actor, { workspaceId: id.x, days: 2 }));
    expect(report.totals).toMatchObject({ runs: 1, handedOff: 1 });

    const given = await distributeDepartments(app.db, { workspaceIds: [id.x] }, [id.user], {
      now: new Date(Date.now() + 20_000),
    });
    expect(given.assigned).toBe(1);
    const c = await conv();
    expect(c).toMatchObject({ ownerUserId: id.user, departmentId: support });
    // given back, it stays there and the bot stays out
    await inX((tx) => releaseConversation(tx, c.id, actor));
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: support, botHold: true });
    expect((await customer('oi?')).sends).toEqual([]);
  });

  it('a department deleted since still hands over, where it was, and says so', async () => {
    await setFlow(menuFlow());
    await customer('oi');
    await inX((tx) => deleteDepartment(tx, actor, support));
    await asOwner((tx) => tx.update(conversations).set({ departmentId: sales }));
    await customer('1');
    expect(await conv()).toMatchObject({
      status: 'waiting',
      ownerType: 'none',
      departmentId: sales,
      botHold: true,
      departmentHold: false,
    });
    expect(await endLine()).toMatchObject({ reason: 'handoff', departmentGone: true });
  });

  it('a save refuses a department of another workspace, a missing one and an empty one', async () => {
    const save = (flow: Flow) =>
      inX((tx) => updateAgent(tx, actor, id.flow, { flow })).then(
        () => null,
        (e: { detail?: { problems?: unknown } }) => e.detail?.problems,
      );
    const missing = (stepId: string) => [{ stepId, code: 'missing_department' }];
    expect(await save(menuFlow(foreign))).toEqual(missing('f'));
    expect(await save(menuFlow(''))).toEqual(missing('f'));
    expect(await save(chatFlow({ departmentId: foreign }))).toEqual(missing('ia'));
    expect(await save(chatFlow({ departmentId: randomUUID() }))).toEqual(missing('ia'));
    expect(await save(chatFlow())).toBeNull();
  });

  it('a department of another workspace in a stored flow is never used', async () => {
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
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });

  it('the message limit does not lose the department (7)', async () => {
    await setFlow(menuFlow(), { maxMessages: 2 });
    await customer('oi');
    await asOwner((tx) => tx.update(botRuns).set({ messagesSent: 2 }));
    await customer('1');
    expect(await runOf()).toMatchObject({ endReason: 'limit' });
    expect(await conv()).toMatchObject({ departmentId: support, departmentHold: true });
  });
});

describe('with "Simulate an attendant" (7)', () => {
  it('moves when the last message leaves', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    expect(await conv()).toMatchObject({ ownerType: 'bot', departmentId: null });
    await sendAll();
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: support,
      departmentHold: true,
    });
  });

  it('a person who takes it keeps it where it was', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await sendAll();
    expect(await conv()).toMatchObject({ ownerUserId: id.user, departmentId: null });
    expect((await endLine())?.departmentName).toBeUndefined();
  });

  it('a handoff word during the goodbye keeps the department the flow chose', async () => {
    await setFlow(chatFlow(), { simulate: true });
    const first = await customer('deu problema');
    await aiTurn(first, route('suporte'));
    await customer('quero um atendente');
    expect(await runOf()).toMatchObject({ endReason: 'customer_asked' });
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: support });
  });

  it('a goodbye that expired keeps the department for the idle end, not for a later answer', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    expect(await conv()).toMatchObject({ ownerType: 'bot', departmentId: null });
    await idle();
    expect(await runOf()).toMatchObject({ endReason: 'idle' });
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: support,
      departmentHold: true,
    });
  });

  it('silence while the goodbye is still planned keeps the department too', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await idle();
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: support,
      departmentHold: true,
    });
  });

  it("a plain handoff whose goodbye expired does not fall back to the AI chat's department", async () => {
    const flow = chatFlow();
    flow.steps.f = { type: 'handoff', text: 'Já chamo' };
    await setFlow(flow, { simulate: true });
    await aiTurn(await customer('deu problema'), route('suporte'));
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    await idle();
    expect(await runOf()).toMatchObject({ endReason: 'idle' });
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });

  it('an answer after an expired goodbye forgets that department', async () => {
    await setFlow(menuFlow(), { simulate: true });
    await customer('oi');
    await sendAll();
    await customer('1');
    await sendAll(new Date(Date.now() + SAY_OVERDUE_MS + 60_000));
    await customer('nada disso');
    await sendAll();
    expect((await runOf()).state).not.toHaveProperty('droppedDepartmentId');
    await idle();
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });
});

describe('the department of an AI chat (2, 8)', () => {
  it("takes the AI's transfer, a handoff word and the customer's silence", async () => {
    await setFlow(chatFlow());
    await aiTurn(await customer('oi'), attendant);
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: sales,
      departmentHold: true,
    });
    expect(await endLine()).toMatchObject({ departmentName: departmentName('Vendas') });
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
      expect(await conv()).toMatchObject({ status: 'waiting', departmentId: sales });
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
        await setFlow(chatFlow({ departmentId: was }));
        const out = await customer('oi');
        await setFlow(chatFlow({ departmentId: now }));
        if (end === 'idle') await idle();
        else if (end === 'word') await customer('atendente');
        else {
          const { delayMs: _d, ...ref } = out.schedule.ai as NonNullable<typeof out.schedule.ai>;
          await applyAiTurn(app.db, ref as AiTurnRef, { aiAgentName: 'Lia', stepId: 'ia' }, {
            error: 'timeout',
          } as Parameters<typeof applyAiTurn>[3]);
        }
        expect((await runOf()).endReason).toBe(end === 'word' ? 'customer_asked' : end);
        expect(await conv()).toMatchObject({ status: 'waiting', departmentId: now ?? null });
      }
    },
  );

  it('a chat turned into another step leaves its department behind', async () => {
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
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });

  it('follows an edit of the flow made meanwhile', async () => {
    await setFlow(chatFlow({ departmentId: undefined }));
    const out = await customer('oi');
    await setFlow(chatFlow({ departmentId: support }));
    await aiTurn(out, attendant);
    expect(await conv()).toMatchObject({ departmentId: support });
  });

  it('ends with the chat: a route to another step leaves it behind', async () => {
    await setFlow(chatFlow());
    await aiTurn(await customer('oi'), route('dados'));
    expect((await runOf()).state as RunState).not.toHaveProperty('departmentId');
    await customer('atendente');
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });

  it('a bridge to another flow leaves it behind too', async () => {
    const other = await inX((tx) =>
      createAgent(tx, actor, { workspaceId: id.x, name: `Outro ${seq}` }),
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
    expect(await conv()).toMatchObject({ status: 'waiting', departmentId: null });
  });

  it('is not used when a person switches the bot off here', async () => {
    await setFlow(chatFlow());
    await customer('oi');
    const c = await conv();
    await inX((tx) => endRunForConversationOff(tx, c.id));
    expect(await runOf()).toMatchObject({ endReason: 'conversation_off' });
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: null,
      departmentHold: false,
    });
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

  it('the step puts a group in the department, held, and nobody gets it by turns', async () => {
    await start(menuFlow());
    await say('1');
    expect(await conv()).toMatchObject({
      status: 'waiting',
      departmentId: support,
      botHold: true,
      departmentHold: true,
    });
    const given = await distributeDepartments(app.db, { workspaceIds: [id.x] }, [id.user], {
      now: new Date(Date.now() + 20_000),
    });
    expect(given.assigned).toBe(0);
  });

  it('is held only by the group rule, and a resolved run never enters the department', async () => {
    await start(menuFlow());
    await asOwner((tx) => tx.update(botRuns).set({ messagesSent: 20 }));
    await say('1');
    expect(await runOf()).toMatchObject({ endReason: 'limit' });
    expect(await conv()).toMatchObject({
      departmentId: support,
      botHold: false,
      departmentHold: false,
    });
  });

  it('silence that resolves the group leaves the department out', async () => {
    await start(chatFlow());
    await idle();
    expect(await conv()).toMatchObject({
      status: 'resolved',
      departmentId: null,
      departmentHold: false,
    });
  });
});

describe('around it (11, 14)', () => {
  it('"Test" names the department and changes nothing', async () => {
    const run = (flow: Flow) => inX((tx) => simulate(tx, actor, { workspaceId: id.x, flow }));
    const r = await run(flowOf({ f: toDepartment() }, 'f'));
    expect(r).toMatchObject({
      replies: ['Já chamo o suporte'],
      ended: { reason: 'handoff', department: departmentName('Suporte') },
      path: [{ id: 'f' }],
    });
    expect((await run(flowOf({ f: toDepartment(foreign) }, 'f'))).ended).toEqual({
      reason: 'handoff',
      departmentGone: true,
    });
    const first = await run(chatFlow());
    expect(first).toMatchObject({ awaitingAi: true });
    const asked = await inX((tx) =>
      simulate(tx, actor, {
        workspaceId: id.x,
        flow: chatFlow(),
        state: first.state,
        text: 'atendente',
      }),
    );
    expect(asked.ended).toEqual({ reason: 'customer_asked', department: departmentName('Vendas') });
  });

  it('a department tells which flows send to it, only for one workspace', async () => {
    await setFlow(chatFlow());
    const one = await inX((tx) => listDepartments(tx, actor, id.x));
    expect(one.find((q) => q.id === sales)?.flows).toEqual(['Triagem']);
    expect(one.find((q) => q.id === support)?.flows).toEqual(['Triagem']);
    await setFlow(menuFlow());
    const two = await inX((tx) => listDepartments(tx, actor, id.x));
    expect(two.find((q) => q.id === sales)?.flows).toEqual([]);
    expect((await inX((tx) => listDepartments(tx, actor)))[0]).not.toHaveProperty('flows');
  });
});
