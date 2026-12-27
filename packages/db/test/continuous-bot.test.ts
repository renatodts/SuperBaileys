import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { and, asc, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { botOnIdle, botOnInbound } from '../src/bot.js';
import {
  createAgent,
  getAgent,
  setContactAi,
  setNumberBot,
  updateAgent,
} from '../src/bot-agents.js';
import {
  AI_CALLS_PER_RUN,
  type AiTurnRef,
  applyAiTurn,
  prepareAiTurn,
  recordBotUsage,
} from '../src/bot-ai.js';
import { botReport } from '../src/bot-reports.js';
import { botSayStep } from '../src/bot-say.js';
import { prepareSummary, storeSummary } from '../src/bot-summary.js';
import { createDb, type DbHandle } from '../src/client.js';
import { createDepartment } from '../src/departments.js';
import {
  type Actor,
  applyMessageUpdate,
  type InboundMessage,
  ingestInbound,
  resolveConversation,
} from '../src/inbox.js';
import {
  aiAgents,
  aiConnections,
  botRuns,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
  workspaceMembers,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// The bot's first message goes at once here; the opening wait is tested in bot-say.test.ts.
vi.mock('../src/bot-say.js', async (original) => ({
  ...(await original<typeof import('../src/bot-say.js')>()),
  OPENING_WAIT_MS: 0,
}));

// 134-continuous-bot (AD-153): the service closes by itself, the bot answers whoever comes back, and
// the summary of the service before goes with the next one.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { x: '', number: '', user: '', conn: '', ai: '', flow: '' };
let actor: Actor;
let phone = '';
let seq = 0;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await asOwner(async (tx) => {
    const [x] = await tx.insert(workspaces).values({ name: 'X' }).returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    if (!x || !u) throw new Error('seed');
    await tx.insert(workspaceMembers).values({ workspaceId: x.id, userId: u.id, role: 'admin' });
    const [n] = await tx
      .insert(waNumbers)
      .values({ workspaceId: x.id, label: 'Loja', botLinkedAt: new Date(Date.now() - 3600_000) })
      .returning();
    const conn = randomUUID();
    await tx.insert(aiConnections).values({
      id: conn,
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: cipher.encrypt(Buffer.from('sk-test-key-1234'), `ai_connections:${conn}:api_key`),
      keyHint: '1234',
    });
    await allowConnections(tx);
    const [ai] = await tx
      .insert(aiAgents)
      .values({ workspaceId: x.id, name: 'Vendas', connectionId: conn, model: 'm1' })
      .returning();
    Object.assign(id, { x: x.id, user: u.id, number: n?.id, conn, ai: ai?.id });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (w) => (w === id.x ? 'admin' : null) };
  id.flow = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Bot' }))).id;
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const flow = (step: Record<string, unknown> = {}): Flow =>
  ({
    version: 2,
    start: 'ia',
    steps: {
      ia: {
        type: 'ai',
        agentId: id.ai,
        goal: 'Vender',
        routes: [{ name: 'fechado', when: 'comprou', next: 'fim' }],
        ...step,
      },
      fim: { type: 'end', resolve: true },
      pessoa: { type: 'handoff' },
      pergunta: { type: 'question', text: 'Qual pedido?', save: { to: 'var', name: 'pedido' } },
    },
  }) as Flow;

const configure = (patch: Parameters<typeof updateAgent>[3] = {}) =>
  inX((tx) =>
    updateAgent(tx, actor, id.flow, {
      flow: flow(),
      active: true,
      maxMessages: 20,
      continuous: { on: true, dailyMessages: 100 },
      simulate: { on: false, minSeconds: 1, maxSeconds: 1 },
      ...patch,
    }),
  );

beforeEach(async () => {
  phone = `55119${String(40_000_000 + ++seq)}`;
  await configure();
  await inX((tx) => setNumberBot(tx, actor, id.number, id.flow));
  await asOwner((tx) =>
    tx
      .update(waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
      .where(eq(waNumbers.id, id.number)),
  );
});

function inbound(text: string, after = 0): InboundMessage {
  return {
    workspaceId: id.x,
    numberId: id.number,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000) + after,
    kind: 'text',
    text,
  };
}

async function customer(text: string, after = 0) {
  const e = inbound(text, after);
  await ingestInbound(app.db, e);
  return botOnInbound(app.db, e);
}

/** The customer writes and an AI turn is owed. */
async function turnFor(text: string, after = 0): Promise<AiTurnRef> {
  const { ai } = (await customer(text, after)).schedule;
  if (!ai) throw new Error('no ai turn queued');
  const { workspaceId, conversationId, runId, turn } = ai;
  return { workspaceId, conversationId, runId, turn };
}

const used = (runId: string) =>
  recordBotUsage(app.db, {
    workspaceId: id.x,
    aiAgentId: id.ai,
    connectionId: id.conn,
    runId,
    model: 'm1',
    promptTokens: 1,
    completionTokens: 1,
    durationMs: 1,
    outcome: 'ok',
  });

/** The AI answers; `sent` says whether WhatsApp took the message. */
async function answer(ref: AiTurnRef, text: string, sent = true) {
  await used(ref.runId);
  const out = await applyAiTurn(
    app.db,
    ref,
    { aiAgentName: 'Vendas', stepId: 'ia' },
    { choice: { kind: 'reply', text } },
  );
  if (sent) {
    await asOwner((tx) =>
      tx
        .update(messages)
        .set({ status: 'sent' })
        .where(
          and(eq(messages.conversationId, ref.conversationId), eq(messages.status, 'pending')),
        ),
    );
  }
  return out;
}

const idle = (ref: AiTurnRef) => botOnIdle(app.db, { ...ref, turn: ref.turn + 1 });

async function conv() {
  const [row] = await asOwner((tx) =>
    tx
      .select({ c: conversations })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(eq(contacts.phone, phone)),
  );
  if (!row) throw new Error('no conversation');
  return row.c;
}

const runs = async () => {
  const c = await conv();
  return asOwner((tx) =>
    tx
      .select()
      .from(botRuns)
      .where(eq(botRuns.conversationId, c.id))
      .orderBy(asc(botRuns.startedAt)),
  );
};
const notes = async () => {
  const c = await conv();
  return asOwner((tx) =>
    tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, c.id), eq(messages.kind, 'note'))),
  );
};
const waiting = { status: 'waiting', ownerType: 'none', botHold: true };

/** A whole service closed by silence, with its summary. */
async function service(summary = '- Quer o X2\n- Pendente: escolher a cor') {
  const ref = await turnFor('quero o X2');
  await answer(ref, 'Qual cor?');
  await idle(ref);
  await storeSummary(app.db, ref, summary);
  return ref;
}

const promptOf = async (ref: AiTurnRef) => {
  const p = await prepareAiTurn(app.db, cipher, ref);
  if (p.kind !== 'call') throw new Error(p.kind);
  return p.call.messages;
};

describe('the service closes and the bot comes back (S1)', () => {
  it('silence closes it with no hold, and the next message is answered at once (2, 4)', async () => {
    const ref = await turnFor('quero o X2');
    await answer(ref, 'Qual cor?');
    const out = await idle(ref);
    expect(out.sends).toEqual([]);
    expect(out.schedule.summary).toEqual({
      workspaceId: id.x,
      conversationId: ref.conversationId,
      runId: ref.runId,
    });
    expect(await conv()).toMatchObject({ status: 'resolved', ownerType: 'none', botHold: false });
    // the same job again, after it died before queueing: the summary is still owed
    expect((await idle(ref)).schedule.summary?.runId).toBe(ref.runId);

    // more than the 3 runs a day of any other flow
    for (let i = 0; i < 4; i++) {
      const next = await turnFor(`voltei ${i}`);
      await answer(next, 'Oi de novo');
      await idle(next);
    }
    const all = await runs();
    expect(all.map((r) => r.endReason)).toEqual(Array(5).fill('idle'));
    const report = await inX((tx) => botReport(tx, actor, { workspaceId: id.x, days: 7 }));
    expect(report.totals).toMatchObject({ finished: report.totals.runs });
  });

  it('a customer who still waits for an answer waits for a person (2)', async () => {
    const ref = await turnFor('quero o X2');
    await answer(ref, 'Qual cor?', false);
    await idle(ref);
    expect(await conv()).toMatchObject(waiting);

    // stored, and its job has not run yet
    phone = `55119${String(40_000_000 + ++seq)}`;
    const other = await turnFor('quero o X2');
    await answer(other, 'Qual cor?');
    await ingestInbound(app.db, inbound('azul', 1));
    await idle(other);
    expect(await conv()).toMatchObject(waiting);
  });

  it('the message limit closes it, and the talk goes on as one (2, 8)', async () => {
    await configure({ maxMessages: 1 });
    const ref = await turnFor('quero o X2');
    const out = await answer(ref, 'Qual cor?');
    expect(out.sends).toHaveLength(1);
    expect(out.schedule.summary?.runId).toBe(ref.runId);
    expect((await conv()).status).toBe('resolved');
    // WhatsApp's time is a whole second: the answer above is of the one before
    const next = await turnFor('azul', 1);
    expect((await promptOf(next)).slice(1)).toEqual([
      { role: 'user', content: 'quero o X2' },
      { role: 'assistant', content: 'Qual cor?' },
      { role: 'user', content: 'azul' },
    ]);
  });

  it('a planned answer closes it when it leaves, and still owes the summary to a retry (2, 6)', async () => {
    await configure({ maxMessages: 1, simulate: { on: true, minSeconds: 1, maxSeconds: 1 } });
    const ref = await turnFor('quero o X2');
    const say = (await answer(ref, 'Qual cor?', false)).sends[0]?.say;
    if (!say) throw new Error('not planned');
    expect((await conv()).status).toBe('open');
    const { workspaceId, conversationId, runId } = ref;
    for (let i = 0; i < 2; i++) {
      const step = await botSayStep(
        app.db,
        { workspaceId, conversationId, messageId: say.messageId, step: 'send' },
        new Date(say.dueAt),
      );
      expect(step.kind === 'send' && step.outcome?.schedule.summary).toEqual({
        workspaceId,
        conversationId,
        runId,
      });
    }
    expect((await conv()).status).toBe('resolved');
  });

  it('an answer the limit cut, or that then fails to leave, is a person’s (2)', async () => {
    await configure({ maxMessages: 1 });
    const ref = await turnFor('quero o X2');
    await asOwner((tx) =>
      tx.update(botRuns).set({ messagesSent: 1 }).where(eq(botRuns.id, ref.runId)),
    );
    await answer(ref, 'Qual cor?');
    expect(await conv()).toMatchObject(waiting);

    // half of an answer is not one, for silence
    await configure();
    phone = `55119${String(40_000_000 + ++seq)}`;
    const half = await turnFor('quero o X2');
    await answer(half, 'a '.repeat(2500));
    const [part] = await asOwner((tx) =>
      tx
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, half.conversationId), eq(messages.status, 'sent')))
        .orderBy(desc(messages.createdAt))
        .limit(1),
    );
    await asOwner((tx) =>
      tx
        .update(messages)
        .set({ status: 'failed', failureReason: 'send_failed' })
        .where(eq(messages.id, part?.id as string)),
    );
    await idle(half);
    expect(await conv()).toMatchObject(waiting);

    await configure({ maxMessages: 1 });
    phone = `55119${String(40_000_000 + ++seq)}`;
    const out = await answer(await turnFor('quero o X2'), 'Qual cor?', false);
    expect((await conv()).status).toBe('resolved');
    await applyMessageUpdate(app.db, {
      workspaceId: id.x,
      numberId: id.number,
      change: 'failed',
      clientMessageId: out.sends[0]?.clientMessageId as string,
      reason: 'send_failed',
    } as Parameters<typeof applyMessageUpdate>[1]);
    expect(await conv()).toMatchObject(waiting);
  });

  it('the last answer of an AI chat closes it, unless the flow goes on from there (3)', async () => {
    await configure({ flow: flow({ maxTurns: 1, noDecision: 'pessoa' }) });
    await answer(await turnFor('oi'), 'Olá!');
    expect((await conv()).status).toBe('resolved');
    expect((await runs())[0]?.endReason).toBe('limit');

    await configure({ flow: flow({ maxTurns: 1, noDecision: 'pergunta' }) });
    phone = `55119${String(40_000_000 + ++seq)}`;
    await answer(await turnFor('oi'), 'Olá!');
    expect((await runs())[0]?.endedAt).toBeNull();
  });

  it('words of the flow before an AI that never spoke are no answer (2)', async () => {
    const two = {
      ...flow({ routes: [{ name: 'boleto', when: 'pede', next: 'aviso' }] }),
    } as Flow & { steps: Record<string, unknown> };
    two.steps.aviso = { type: 'message', text: 'Certo, vou ver.', next: 'ia2' };
    two.steps.ia2 = { ...(two.steps.ia as object), goal: 'Boleto' } as never;
    const route = async (ref: AiTurnRef) => {
      await used(ref.runId);
      const choice = { kind: 'route' as const, name: 'boleto', text: '', vars: {}, summary: null };
      await applyAiTurn(app.db, ref, { aiAgentName: 'Vendas', stepId: 'ia' }, { choice });
      await asOwner((tx) =>
        tx.update(messages).set({ status: 'sent' }).where(eq(messages.status, 'pending')),
      );
    };
    await configure({ flow: two, maxMessages: 1 });
    await route(await turnFor('quero o boleto'));
    expect(await conv()).toMatchObject(waiting);

    await configure({ flow: two });
    phone = `55119${String(40_000_000 + ++seq)}`;
    const silent = await turnFor('quero o boleto');
    await route(silent);
    expect((await conv()).status).toBe('open');
    await idle(silent);
    expect(await conv()).toMatchObject(waiting);

    phone = `55119${String(40_000_000 + ++seq)}`;
    const spent = await turnFor('quero o boleto');
    await route(spent);
    for (let i = 0; i < AI_CALLS_PER_RUN; i++) await used(spent.runId);
    await prepareAiTurn(app.db, cipher, { ...spent, turn: spent.turn + 1 });
    expect(await conv()).toMatchObject(waiting);
  });

  it('a script stopped by the limit waits for a person (2)', async () => {
    await configure({ flow: { ...flow(), start: 'pergunta' }, maxMessages: 1 });
    await customer('oi');
    expect(await conv()).toMatchObject(waiting);
  });

  it('past the messages of a day a person acts (5)', async () => {
    await configure({ continuous: { on: true, dailyMessages: 2 } });
    const ref = await turnFor('oi');
    await answer(ref, 'Olá!');
    await idle(ref);
    await answer(await turnFor('voltei'), 'Oi de novo');
    expect((await runs()).at(-1)?.endReason).toBe('daily_limit');
    expect(await conv()).toMatchObject(waiting);
    await inX((tx) => resolveConversation(tx, ref.conversationId, actor));
    expect((await customer('alô')).schedule.ai).toBeUndefined();
    await inX((tx) => resolveConversation(tx, ref.conversationId, actor, { bot: true }));
    expect((await customer('alô?')).schedule.ai).toBeDefined();
  });

  it('photos count in the messages of a day, and leave room for the answer (5)', async () => {
    await configure({ continuous: { on: true, dailyMessages: 2 } });
    const ref = await turnFor('tem foto?');
    const photos = [1, 2, 3].map((i) => ({
      clientMessageId: randomUUID(),
      key: `media/${randomUUID()}`,
      mimetype: 'image/jpeg',
      size: 9,
      caption: `Vela ${i}`,
    }));
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'ia' },
      { choice: { kind: 'reply', text: 'Olha só!' }, photos },
    );
    expect(out.sends.map((s) => s.text)).toEqual(['Vela 1', 'Olha só!']);
    expect((await runs())[0]?.endReason).toBe('daily_limit');
  });

  it('a notice with no exchange keeps the re-entry hours (4)', async () => {
    const notice = {
      version: 2,
      start: 'aviso',
      steps: { aviso: { type: 'end', text: 'Estamos fechados.', resolve: true } },
    } as Flow;
    await configure({ flow: notice });
    expect((await customer('oi')).sends).toHaveLength(1);
    expect((await customer('oi?')).sends).toEqual([]);
  });

  it('the department whose bot closed it gets the customer back (4)', async () => {
    const department = await inX((tx) =>
      createDepartment(tx, actor, {
        workspaceId: id.x,
        name: `Vendas ${seq}`,
        autoAssign: false,
        maxOpen: 20,
        memberIds: [],
        botAgentId: id.flow,
      }),
    );
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    await ingestInbound(app.db, inbound('oi'));
    const c = await conv();
    await asOwner((tx) =>
      tx
        .update(conversations)
        .set({ departmentId: department.id })
        .where(eq(conversations.id, c.id)),
    );
    const ref = await turnFor('quero o X2', 2);
    await answer(ref, 'Qual cor?');
    await idle(ref);
    expect((await conv()).status).toBe('resolved');
    await turnFor('azul', 3);
    expect((await conv()).departmentId).toBe(department.id);
  });

  it('is off by default, and the numbers have bounds (1)', async () => {
    const other = await inX((tx) =>
      createAgent(tx, actor, { workspaceId: id.x, name: `Novo ${seq}` }),
    );
    const read = await inX((tx) => getAgent(tx, actor, other.id));
    expect(read.continuous).toEqual({ on: false, dailyMessages: 100 });
    for (const dailyMessages of [0, 501, 1.5]) {
      await expect(configure({ continuous: { on: true, dailyMessages } })).rejects.toMatchObject({
        status: 422,
        code: 'invalid_daily_messages',
      });
    }
    // with it off, silence hands over as before
    await configure({ continuous: { on: false, dailyMessages: 100 } });
    const ref = await turnFor('oi');
    await answer(ref, 'Olá!');
    expect((await idle(ref)).schedule.summary).toBeUndefined();
    expect(await conv()).toMatchObject(waiting);
  });
});

describe('the summary (S2)', () => {
  it('a greeting of the Business app keeps it, and a flow with the switch off never sees it (8)', async () => {
    await service();
    const greeting = { ...inbound('Obrigado pelo contato!'), fromMe: true, automatic: true };
    await ingestInbound(app.db, greeting as InboundMessage);
    const ref = await turnFor('oi');
    expect(JSON.stringify(await promptOf(ref))).toContain('Resumo do último atendimento:');
    await configure({ continuous: { on: false, dailyMessages: 100 } });
    const off = JSON.stringify(await promptOf(ref));
    expect(off).toContain('Atendimentos já encerrados:');
    expect(off).not.toMatch(/Resumo do último atendimento|parado no meio/);
  });

  it('reads its own service and the summary before, and is stored once (6, 7)', async () => {
    const first = await service();
    // written while the bot still waited to step in
    const early = inbound('sou a Bia');
    await ingestInbound(app.db, early);
    await asOwner((tx) =>
      tx
        .update(messages)
        .set({ botTurnAt: new Date() })
        .where(eq(messages.waMessageId, early.waMessageId)),
    );
    const ref = await turnFor('voltei, quero azul');
    await answer(ref, 'Azul anotado.');
    await idle(ref);
    const call = await prepareSummary(app.db, cipher, ref);
    expect(call).toMatchObject({ model: 'm1', aiAgentId: id.ai });
    const asked = call?.messages.at(-1)?.content ?? '';
    expect(asked).toContain('Resumo anterior:\n- Quer o X2');
    expect(asked).toContain('Cliente: voltei, quero azul\nEmpresa: Azul anotado.');
    expect(asked).toContain('Cliente: sou a Bia');
    expect(asked).not.toContain('Qual cor?');

    expect(await storeSummary(app.db, ref, '- Quer o X2 azul')).not.toBeNull();
    expect(await storeSummary(app.db, ref, '- de novo')).toBeNull();
    expect(await prepareSummary(app.db, cipher, ref)).toBeNull();
    const stored = (await notes()).filter((n) => (n.payload as { aiSummary?: true }).aiSummary);
    expect(stored.map((n) => (n.payload as { botRunId: string }).botRunId).sort()).toEqual(
      [first.runId, ref.runId].sort(),
    );
    expect(stored.every((n) => n.direction === 'internal')).toBe(true);
  });

  it('goes with the next service, until a person resolves one (8)', async () => {
    await service();
    const ref = await turnFor('oi');
    const [system, history, now] = await promptOf(ref);
    expect(system?.content).toContain('pode ter parado no meio');
    expect(history?.content).toContain('Resumo do último atendimento:\n- Quer o X2');
    expect(history?.content).toContain('- Cliente: quero o X2');
    expect(now).toEqual({ role: 'user', content: 'oi' });

    await inX((tx) => resolveConversation(tx, ref.conversationId, actor, { bot: true }));
    const after = await promptOf(await turnFor('oi de novo'));
    expect(JSON.stringify(after)).not.toContain('Resumo do último atendimento:');
  });

  it('is not made of who is out of the AI, asked before the call and before storing (7)', async () => {
    const ref = await turnFor('quero o X2');
    await answer(ref, 'Qual cor?');
    await idle(ref);
    expect(await prepareSummary(app.db, cipher, ref)).not.toBeNull();
    const { contactId } = await conv();
    await inX((tx) => setContactAi(tx, actor, contactId as string, 'aiOff', true));
    expect(await storeSummary(app.db, ref, '- Quer o X2')).toBeNull();
    expect(await prepareSummary(app.db, cipher, ref)).toBeNull();
    expect(await notes()).toEqual([]);
  });
});
