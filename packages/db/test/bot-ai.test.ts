import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteAiAgent } from '../src/ai.js';
import { botOnInbound, botOnTimeout, resumeRun } from '../src/bot.js';
import {
  createAgent,
  deleteAgent,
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
import { botSayStep } from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import { fileOnItsWay } from '../src/erasure.js';
import {
  type Actor,
  type InboundMessage,
  ingestInbound,
  releaseConversation,
  resolveConversation,
  setConversationBot,
  takeConversation,
} from '../src/inbox.js';
import {
  aiAgents,
  aiConnections,
  aiTranscription,
  aiUsage,
  botRuns,
  contacts,
  conversations,
  fileDeletions,
  messages,
  users,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// 16-ai-step: an AI step on a real conversation, against Postgres with RLS (criteria 5-21, 23,
// 24-31, 37-40). The model call itself is the worker's (apps/worker/test/bot-ai.test.ts).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { x: '', y: '', number: '', user: '', conn: '', ai: '', aiY: '' };
let actor: Actor;
let mainId = '';
let supportId = '';

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [x, y] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }])
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const [n] = await tx
      .insert(waNumbers)
      .values({ workspaceId: x?.id as string, label: 'Loja' })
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
    const [ai, aiY] = await tx
      .insert(aiAgents)
      .values([
        {
          workspaceId: x?.id as string,
          name: 'Vendas',
          connectionId: connId,
          model: 'm1',
          instructions: 'Seja breve.',
        },
        {
          workspaceId: y?.id as string,
          name: 'Outra',
          connectionId: connId,
          model: 'm1',
        },
      ])
      .returning();
    Object.assign(id, {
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
  mainId = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Principal' }))).id;
  supportId = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Suporte' })))
    .id;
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
  workspaceId: id.x,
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

const getContactAi = async (contactId: string) =>
  (
    await withSystem(owner.db, (tx) => tx.select().from(contacts).where(eq(contacts.id, contactId)))
  )[0];

describe('S1: the AI step on a real conversation', () => {
  it('a customer message starts the run and queues the AI turn after 4 s (5, 12)', async () => {
    const { out } = await customer('oi');
    expect(out.sends).toEqual([]);
    expect(out.schedule.ai).toMatchObject({ delayMs: 4000, turn: 1 });
    const c = await conv();
    expect(c.ownerType).toBe('bot');
  });

  it('prepares the request with the agent, the decrypted key, tools and context (6, 10)', async () => {
    const ref = await aiTurnFor('quanto custa o X2?');
    const p = await prepareAiTurn(app.db, cipher, ref);
    expect(p.kind).toBe('call');
    if (p.kind !== 'call') return;
    expect(p.call.conn.apiKey).toBe('sk-test-key-1234');
    expect(p.call.model).toBe('m1');
    expect(p.call.tools.map((t) => t.name)).toEqual([
      'route_fechado',
      'route_suporte',
      'route_outra_ia',
      'hand_off',
      // on by the global default (96-global-tool-defaults criterion 1)
      'date_time',
      'calculator',
      'read_page',
    ]);
    expect(p.call.messages.at(-1)).toEqual({ role: 'user', content: 'quanto custa o X2?' });
    expect(p.call.messages[0]?.content).toContain('Seja breve.');
  });

  it('never puts notes or events in the context (11)', async () => {
    await customer('oi');
    const c = await conv();
    await withSystem(owner.db, (tx) =>
      tx.insert(messages).values({
        workspaceId: id.x,
        conversationId: c.id,
        waNumberId: id.number,
        direction: 'internal',
        authorType: 'user',
        kind: 'note',
        text: 'SEGREDO-INTERNO',
      }),
    );
    const { out } = await customer('e aí?');
    const p = await prepareAiTurn(app.db, cipher, refOf(out.schedule.ai as never));
    expect(p.kind).toBe('call');
    expect(JSON.stringify(p)).not.toContain('SEGREDO-INTERNO');
    expect(JSON.stringify(p)).not.toContain('bot_start');
  });

  it('a reply is stored labelled with the agent and bumps the turn (7, 24, 40)', async () => {
    const ref = await aiTurnFor('oi');
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'Olá! O X2 custa R$ 349.' },
      },
    );
    expect(out.sends.map((s) => s.text)).toEqual(['Olá! O X2 custa R$ 349.']);
    expect(out.schedule.idle?.turn).toBe(ref.turn + 1);
    const c = await conv();
    const bot = (await timeline(c.id)).filter(
      (m) => m.authorType === 'bot' && m.direction === 'out',
    );
    expect(bot[0]?.payload).toMatchObject({ aiAgentName: 'Vendas' });
    const run = await runOf(c.id);
    expect(run?.messagesSent).toBe(1);
    // the same job again (a retry): the turn moved on, nothing is sent (16)
    const again = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'de novo' },
      },
    );
    expect(again.sends).toEqual([]);
  });

  describe('photos of the store go before the answer (130-send-product-photo)', () => {
    const key = () => `media/${randomUUID()}`;
    const turn = async (keys: string[]) => {
      const e = inbound('tem foto?');
      await ingestInbound(app.db, e);
      const ai = (await botOnInbound(app.db, e)).schedule.ai;
      if (!ai) throw new Error('no ai turn queued');
      const ref = refOf(ai);
      const photos = keys.map((k, i) => ({
        clientMessageId: randomUUID(),
        key: k,
        mimetype: 'image/jpeg',
        size: 9,
        caption: `Vela ${i + 1}`,
      }));
      for (const k of keys) await inX((tx) => fileOnItsWay(tx, { workspaceId: id.x }, k));
      const out = await applyAiTurn(
        app.db,
        ref,
        { aiAgentName: 'Vendas', stepId: 'vendas' },
        { choice: { kind: 'reply', text: 'Olha só!' }, photos },
      );
      return { ref, out };
    };
    const read = (sends: { text: string; media?: { key: string } }[]) =>
      sends.map((s) => [s.text, s.media?.key]);

    it('in order, also when the job is retried, and their files are kept (2, 6)', async () => {
      const keys = [key(), key()];
      const { ref, out } = await turn(keys);
      const all = [
        ['Vela 1', keys[0]],
        ['Vela 2', keys[1]],
        ['Olha só!', undefined],
      ];
      expect(read(out.sends)).toEqual(all);
      expect(read((await inX((tx) => resumeRun(tx, ref)))?.sends ?? [])).toEqual(all);
      const c = await conv();
      const bot = (await timeline(c.id)).filter(
        (m) => m.authorType === 'bot' && m.kind !== 'event',
      );
      expect(bot.map((m) => m.kind)).toEqual(['image', 'image', 'text']);
      expect((await runOf(c.id))?.messagesSent).toBe(1);
      expect(c.lastMessagePreview).toBe('Olha só!');
      expect(await withSystem(owner.db, (tx) => tx.select().from(fileDeletions))).toEqual([]);

      // a photo that never left is told to the agent as such
      await withSystem(owner.db, (tx) =>
        tx
          .update(messages)
          .set({ status: 'failed', failureReason: 'send_failed' })
          .where(eq(messages.id, bot[1]?.id as string)),
      );
      const p = await prepareAiTurn(app.db, cipher, await aiTurnFor('e a outra?'));
      const told = JSON.stringify(p.kind === 'call' && p.call.messages);
      expect(told).toContain('[foto que não chegou ao cliente] Vela 2');
      expect(told).not.toContain('[foto que não chegou ao cliente] Vela 1');
    });

    it('with their file when each is planned (6)', async () => {
      await inX((tx) =>
        updateAgent(tx, actor, mainId, { simulate: { on: true, minSeconds: 5, maxSeconds: 5 } }),
      );
      const k = key();
      const { out } = await turn([k]);
      expect(out.sends.map((s) => !!s.say)).toEqual([true, true]);
      const c = await conv();
      const step = await botSayStep(app.db, {
        workspaceId: id.x,
        conversationId: c.id,
        messageId: out.sends[0]?.say?.messageId as string,
        step: 'send',
      });
      expect(step).toMatchObject({
        kind: 'send',
        send: { text: 'Vela 1', media: { key: k, kind: 'image', mimetype: 'image/jpeg' } },
      });
      await inX((tx) =>
        updateAgent(tx, actor, mainId, { simulate: { on: false, minSeconds: 5, maxSeconds: 5 } }),
      );
    });
  });

  it('a newer customer message discards the older turn (12, 14)', async () => {
    const first = await aiTurnFor('oi');
    const second = await aiTurnFor('quanto custa?');
    expect(second.turn).toBe(first.turn + 1);
    const old = await applyAiTurn(
      app.db,
      first,
      { aiAgentName: 'V', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'velha' },
      },
    );
    expect(old.sends).toEqual([]);
    expect((await prepareAiTurn(app.db, cipher, first)).kind).toBe('skip');
    const p = await prepareAiTurn(app.db, cipher, second);
    if (p.kind !== 'call') throw new Error('call expected');
    expect(p.call.messages.slice(-2)).toEqual([
      { role: 'user', content: 'oi' },
      { role: 'user', content: 'quanto custa?' },
    ]);
  });

  it('an attendant taking over ends the run; the answer is discarded (14, 15)', async () => {
    const ref = await aiTurnFor('oi');
    const c = await conv();
    await withTenant(app.db, { workspaceIds: [id.x] }, (tx) => takeConversation(tx, c.id, actor));
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'V', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'tarde demais' },
      },
    );
    expect(out.sends).toEqual([]);
    expect((await runOf(c.id))?.endReason).toBe('human');
  });

  it('a route sets variables, records the event and runs on (7, 24, 25)', async () => {
    const ref = await aiTurnFor('quero o X2');
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      {
        choice: {
          kind: 'route',
          name: 'fechado',
          text: 'Ótimo!',
          vars: { produto: 'X2' },
          summary: 'comprou o X2',
        },
      },
    );
    expect(out.sends.map((s) => s.text)).toEqual(['Ótimo!\n\nAnotado: X2']);
    const c = await conv();
    const t = await timeline(c.id);
    const ev = t.find((m) => (m.payload as { event?: string }).event === 'bot_route');
    expect(ev?.payload).toMatchObject({
      agentName: 'Principal',
      aiAgentName: 'Vendas',
      route: 'fechado',
    });
    const note = t.find((m) => m.kind === 'note');
    expect(note?.text).toContain('Resumo da IA (Vendas): comprou o X2');
    expect(note?.text).toContain('produto: X2');
  });

  it('hand_off hands off with the summary (8)', async () => {
    const ref = await aiTurnFor('quero falar com alguém');
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      {
        choice: { kind: 'attendant', text: '', summary: 'pediu uma pessoa' },
      },
    );
    const c = await conv();
    expect(c).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    expect((await runOf(c.id))?.endReason).toBe('handoff');
    // the history keeps the route's stored name (95-english-terms 7)
    const ev = (await timeline(c.id)).find(
      (m) => (m.payload as { event?: string }).event === 'bot_route',
    );
    expect(ev?.payload).toMatchObject({ route: 'atendente' });
  });

  it('after maxTurns replies, "No decision" hands off without a call (9)', async () => {
    await inX((tx) => updateAgent(tx, actor, mainId, { flow: mainFlow({ maxTurns: 1 }) }));
    const ref = await aiTurnFor('oi');
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'V', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'Olá' },
      },
    );
    const next = await aiTurnFor('hum');
    const p = await prepareAiTurn(app.db, cipher, next);
    expect(p.kind).toBe('done');
    expect((await runOf((await conv()).id))?.endReason).toBe('handoff');
  });

  it('a provider failure hands off as ai_error with the error line (18)', async () => {
    const ref = await aiTurnFor('oi');
    await applyAiTurn(app.db, ref, { aiAgentName: 'V', stepId: 'vendas' }, { error: 'ai_auth' });
    const c = await conv();
    expect((await runOf(c.id))?.endReason).toBe('ai_error');
    const note = (await timeline(c.id)).find((m) => m.kind === 'note');
    expect(note?.text).toContain('Erro da IA: A chave foi recusada pelo provedor.');
    expect(c.status).toBe('waiting');
  });

  it('a contact out of the AI goes to a person, even with the turn queued (93-privacy 30)', async () => {
    const ref = await aiTurnFor('oi');
    const { id: chat, contactId } = await conv();
    await inX((tx) => setContactAi(tx, actor, contactId as string, 'aiOff', true));
    expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
    expect(await runOf(chat)).toMatchObject({ endReason: 'ai_error' });
    expect(await conv()).toMatchObject({ status: 'waiting' });
    // the switch back lets the AI in again
    await inX((tx) => setContactAi(tx, actor, contactId as string, 'aiOff', false));
    expect((await getContactAi(contactId as string))?.aiOff).toBe(false);
  });

  it('a reached budget hands off as ai_budget without a call (19)', async () => {
    await withSystem(owner.db, (tx) =>
      tx
        .update(aiConnections)
        .set({ monthlyTokensPerWorkspace: 0 })
        .where(eq(aiConnections.id, id.conn)),
    );
    try {
      const ref = await aiTurnFor('oi');
      expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
      expect((await runOf((await conv()).id))?.endReason).toBe('ai_budget');
    } finally {
      await withSystem(owner.db, (tx) =>
        tx
          .update(aiConnections)
          .set({ monthlyTokensPerWorkspace: 2_000_000 })
          .where(eq(aiConnections.id, id.conn)),
      );
    }
  });

  it('60 calls in a run end it as limit (20a)', async () => {
    const ref = await aiTurnFor('oi');
    for (let i = 0; i < AI_CALLS_PER_RUN; i++) {
      await recordBotUsage(
        app.db,
        {
          workspaceId: id.x,
          aiAgentId: id.ai,
          connectionId: id.conn,
          runId: ref.runId,
          model: 'm1',
          promptTokens: 1,
          completionTokens: 1,
          durationMs: 1,
          outcome: 'ok',
        },
        new Date(),
        i === 0 ? 'check' : 'bot',
      );
    }
    // one of them read an answer again, which no cap counts (114-check-before-answer criterion 6)
    expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('call');
    await recordBotUsage(app.db, {
      workspaceId: id.x,
      aiAgentId: id.ai,
      connectionId: id.conn,
      runId: ref.runId,
      model: 'm1',
      promptTokens: 1,
      completionTokens: 1,
      durationMs: 1,
      outcome: 'ok',
    });
    expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
    expect((await runOf((await conv()).id))?.endReason).toBe('limit');
  });

  it('5 AI turns in a row with no customer message end the run as loop (20)', async () => {
    let ref = await aiTurnFor('oi');
    for (let i = 0; i < 5; i++) {
      const stepId = i % 2 === 0 ? 'vendas' : 'vendas2';
      const name = i % 2 === 0 ? 'outra_ia' : 'volta';
      const out = await applyAiTurn(
        app.db,
        ref,
        { aiAgentName: 'V', stepId },
        {
          choice: { kind: 'route', name, text: '', vars: {}, summary: null },
        },
      );
      if (!out.schedule.ai) break;
      expect(out.schedule.ai.delayMs).toBe(0);
      ref = refOf(out.schedule.ai);
    }
    expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
    expect((await runOf((await conv()).id))?.endReason).toBe('loop');
  });

  it('a loop says its message once and waits for the customer (117: 1, 5)', async () => {
    const f = mainFlow();
    const flow = {
      ...f,
      steps: {
        vendas: { ...f.steps.vendas, routes: [{ name: 'legal', when: 'sempre', next: 'msg' }] },
        msg: { type: 'message', text: 'Você é legal.', next: 'vendas' },
      },
    } as Flow;
    await inX((tx) => updateAgent(tx, actor, mainId, { flow }));
    const route = (ref: AiTurnRef) =>
      applyAiTurn(
        app.db,
        ref,
        { aiAgentName: 'V', stepId: 'vendas' },
        { choice: { kind: 'route', name: 'legal', text: '', vars: {}, summary: null } },
      );
    const first = await route(await aiTurnFor('oi'));
    expect(first.sends).toHaveLength(1);
    if (!first.schedule.ai) throw new Error('the AI goes on after the first message');
    const again = await route(refOf(first.schedule.ai));
    expect(again.sends).toHaveLength(0);
    expect(again.schedule.ai).toBeUndefined();
    // it waits as at an opening text: active, with its idle timer
    expect(again.schedule.idle).toBeDefined();
    expect((await runOf((await conv()).id))?.endedAt).toBeNull();
    const next = await aiTurnFor('e agora?');
    expect((await prepareAiTurn(app.db, cipher, next)).kind).toBe('call');
  });

  it('a contact marked "Don\'t use bot" never reaches the model (17)', async () => {
    const ref = await aiTurnFor('oi');
    const c = await conv();
    await withSystem(owner.db, (tx) =>
      tx
        .update(contacts)
        .set({ botDisabled: true })
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
    expect((await runOf(c.id))?.endReason).toBe('agent_off');
  });

  it('a handoff keyword in an ai step ends as customer_asked, no AI turn (37)', async () => {
    await customer('oi');
    const { out } = await customer('quero um atendente');
    expect(out.schedule.ai).toBeUndefined();
    expect(out.sends.map((s) => s.text)).toEqual(['Certo, vou chamar um atendente.']);
    expect((await runOf((await conv()).id))?.endReason).toBe('customer_asked');
  });

  it('an offline-batch message neither bumps the turn nor queues an AI turn (38)', async () => {
    await customer('oi');
    const before = (await runOf((await conv()).id))?.turn;
    const { out } = await customer('mensagem atrasada', { offline: true });
    expect(out.schedule.ai).toBeUndefined();
    expect((await runOf((await conv()).id))?.turn).toBe(before);
  });

  it('a retried inbound job re-queues the same AI turn (13)', async () => {
    const { e, out } = await customer('oi');
    const again = await botOnInbound(app.db, e);
    expect(again.schedule.ai).toEqual(out.schedule.ai);
    expect((await runOf((await conv()).id))?.turn).toBe(out.schedule.ai?.turn);
  });

  it('a retried inbound job after the AI replied queues nothing (13, review 1)', async () => {
    const { e, out } = await customer('oi');
    const ref = refOf(out.schedule.ai as NonNullable<typeof out.schedule.ai>);
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'V', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'Olá!' } },
    );
    const again = await botOnInbound(app.db, e);
    expect(again.schedule.ai).toBeUndefined();
  });

  it('a retried offline-batch message queues nothing (38, review 2)', async () => {
    const first = await customer('oi');
    const ref = refOf(first.out.schedule.ai as NonNullable<typeof first.out.schedule.ai>);
    await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'V', stepId: 'vendas' },
      { choice: { kind: 'reply', text: 'Olá!' } },
    );
    const { e } = await customer('mensagem do lote', { offline: true });
    const again = await botOnInbound(app.db, { ...e, offline: true });
    expect(again.schedule.ai).toBeUndefined();
  });

  it('a retry after an opening waits for the customer (5, review 3)', async () => {
    await inX((tx) => updateAgent(tx, actor, mainId, { flow: mainFlow({ opening: 'Oi!' }) }));
    const { e, out } = await customer('oi');
    expect(out.schedule.ai).toBeUndefined();
    const c = await conv();
    await withSystem(owner.db, (tx) =>
      tx.update(messages).set({ status: 'sent' }).where(eq(messages.conversationId, c.id)),
    );
    const again = await botOnInbound(app.db, e);
    expect(again.schedule.ai).toBeUndefined();
  });

  it('the AI messages count in the agent message limit (40; 33-bot-fixes-reports criterion 5)', async () => {
    await inX((tx) => updateAgent(tx, actor, mainId, { maxMessages: 1 }));
    const ref = await aiTurnFor('oi');
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'V', stepId: 'vendas' },
      {
        choice: { kind: 'reply', text: 'um' },
      },
    );
    // the reply that uses the last allowed message ends the run at once
    expect(out.sends.map((s) => s.text)).toEqual(['um']);
    expect((await runOf((await conv()).id))?.endReason).toBe('limit');
    expect((await customer('dois?')).out.schedule.ai).toBeUndefined();
  });

  it('usage rows past 90 days are deleted on write (23)', async () => {
    const [old] = await withSystem(owner.db, (tx) =>
      tx
        .insert(aiUsage)
        .values({
          workspaceId: id.x,
          source: 'test',
          model: 'm',
          outcome: 'ok',
          createdAt: new Date(Date.now() - 91 * 86_400_000),
        })
        .returning(),
    );
    await recordBotUsage(app.db, {
      workspaceId: id.x,
      aiAgentId: id.ai,
      connectionId: id.conn,
      runId: randomUUID(),
      model: 'm1',
      promptTokens: 1,
      completionTokens: 1,
      durationMs: 1,
      outcome: 'ok',
    });
    const left = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(aiUsage)
        .where(eq(aiUsage.id, old?.id as string)),
    );
    expect(left).toEqual([]);
  });
});

describe('S2: bridges and references', () => {
  it('a route to a bridge continues in the target flow with the variables (28)', async () => {
    const ref = await aiTurnFor('o anterior veio quebrado');
    const out = await applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      {
        choice: { kind: 'route', name: 'suporte', text: '', vars: {}, summary: 'quebrado' },
      },
    );
    expect(out.sends.map((s) => s.text)).toEqual(['Suporte aqui\n\nPedido?']);
    const c = await conv();
    const run = await runOf(c.id);
    expect(run?.state).toMatchObject({ flowId: supportId, bridges: 1, stepId: 'q' });
    const ev = (await timeline(c.id)).find(
      (m) => (m.payload as { event?: string }).event === 'bot_bridge',
    );
    expect(ev?.payload).toMatchObject({ agentName: 'Principal', to: 'Suporte' });
    // the next customer message is answered by the support flow (28)
    const { out: next } = await customer('123');
    expect(next.sends.map((s) => s.text)).toEqual([]);
    expect((await runOf(c.id))?.state).toMatchObject({ vars: { pedido: '123' } });
  });

  it('a 6th bridge ends the run as loop (29)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, supportId, {
        flow: { version: 2, start: 'b', steps: { b: { type: 'bridge', flowId: mainId } } },
      }),
    );
    await inX((tx) =>
      updateAgent(tx, actor, mainId, {
        flow: { version: 2, start: 'b', steps: { b: { type: 'bridge', flowId: supportId } } },
      }),
    );
    await customer('oi');
    const run = await runOf((await conv()).id);
    expect(run?.endReason).toBe('loop');
  });

  it('a run in a flow that is gone ends as flow_changed (30)', async () => {
    const ref = await aiTurnFor('oi');
    await withSystem(owner.db, (tx) =>
      tx
        .update(botRuns)
        .set({ state: { stepId: 'q', vars: {}, answers: [], retries: 0, flowId: randomUUID() } })
        .where(eq(botRuns.id, ref.runId)),
    );
    await customer('123');
    expect((await runOf((await conv()).id))?.endReason).toBe('flow_changed');
  });

  it('saving refuses an agent or a flow of another workspace, and the flow itself (4, 27)', async () => {
    const bad = (flow: Flow) =>
      inX((tx) => updateAgent(tx, actor, mainId, { flow })).catch((e) => e.detail?.problems);
    expect(await bad(mainFlow({ agentId: id.aiY }))).toEqual([
      { stepId: 'vendas', code: 'missing_agent' },
    ]);
    expect(
      await bad({ version: 2, start: 'b', steps: { b: { type: 'bridge', flowId: mainId } } }),
    ).toEqual([{ stepId: 'b', code: 'missing_flow' }]);
    expect(
      await bad({ version: 2, start: 'b', steps: { b: { type: 'bridge', flowId: randomUUID() } } }),
    ).toEqual([{ stepId: 'b', code: 'missing_flow' }]);
  });

  it('a new flow has the only AI agent of its workspace, or waits for one (112-ai-starter-flow 2, 3)', async () => {
    const make = async (name: string) => {
      const made = await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name }));
      const flow = (await inX((tx) => getAgent(tx, actor, made.id))).flow;
      return { id: made.id, agentId: (flow.steps[flow.start] as { agentId?: string }).agentId };
    };
    const one = await make('Com IA');
    expect(one.agentId).toBe(id.ai);
    await inX((tx) => updateAgent(tx, actor, one.id, { active: true }));

    const [second] = await withSystem(owner.db, (tx) =>
      tx
        .insert(aiAgents)
        .values({
          workspaceId: id.x,
          name: 'Segunda',
          connectionId: id.conn,
          model: 'm1',
        })
        .returning(),
    );
    const several = await make('Sem escolha');
    expect(several.agentId).toBe('');
    // it cannot go live, nor be saved as it is
    const flow = (await inX((tx) => getAgent(tx, actor, several.id))).flow;
    for (const patch of [{ active: true }, { flow }]) {
      const problems = await inX((tx) => updateAgent(tx, actor, several.id, patch)).catch(
        (e) => e.detail?.problems,
      );
      expect(problems).toEqual([{ stepId: 'ia', code: 'missing_agent' }]);
    }
    await withSystem(owner.db, (tx) =>
      tx.delete(aiAgents).where(eq(aiAgents.id, second?.id as string)),
    );
    for (const f of [one, several]) await inX((tx) => deleteAgent(tx, actor, f.id));
  });

  it('a v1 flow saves as v2 and runs unchanged (3)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, mainId, {
        flow: { version: 1, start: 'a', steps: { a: { type: 'message', text: 'oi v1' } } },
      }),
    );
    const [row] = await withSystem(owner.db, (tx) =>
      tx.select().from(aiAgents).where(eq(aiAgents.id, id.ai)),
    );
    expect(row).toBeDefined();
    const { out } = await customer('oi');
    expect(out.sends.map((s) => s.text)).toEqual(['oi v1']);
  });

  it('deleting an AI agent used by a flow answers 409 agent_in_use (31)', async () => {
    const master = { ...actor } as never;
    await expect(inX((tx) => deleteAiAgent(tx, master, id.ai))).rejects.toMatchObject({
      status: 409,
      code: 'agent_in_use',
      detail: { flows: 1 },
    });
  });
});

describe('27-audio-transcription: the AI reads what the customer said (criteria 17-20)', () => {
  it('waits while a customer audio is downloading, then reads its transcript', async () => {
    await withSystem(owner.db, (tx) =>
      tx
        .insert(aiTranscription)
        .values({
          workspaceId: id.x,
          enabled: true,
          connectionId: id.conn,
          model: 'whisper-1',
        })
        .onConflictDoNothing(),
    );
    try {
      const { out } = await customer('', {
        kind: 'audio',
        text: null,
        media: { mimetype: 'audio/ogg', seconds: 3, directPath: '/x', mediaKey: 'k' },
      } as never);
      const ref = refOf(out.schedule.ai as never);
      expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('wait');
      const c = await conv();
      const [audio] = (await timeline(c.id)).filter((m) => m.kind === 'audio');
      await withSystem(owner.db, (tx) =>
        tx
          .update(messages)
          .set({
            payload: {
              media: { status: 'stored', key: 'k1', mimetype: 'audio/ogg', seconds: 3 },
              transcript: { status: 'done', text: 'quero agendar amanhã', attempt: randomUUID() },
            },
          })
          .where(eq(messages.id, audio?.id as string)),
      );
      const p = await prepareAiTurn(app.db, cipher, ref);
      expect(p.kind).toBe('call');
      if (p.kind !== 'call') return;
      expect(p.call.messages.at(-1)).toEqual({
        role: 'user',
        content: '[áudio] quero agendar amanhã',
      });
    } finally {
      await withSystem(owner.db, (tx) =>
        tx.delete(aiTranscription).where(eq(aiTranscription.workspaceId, id.x)),
      );
    }
  });

  it('does not wait when transcription is off', async () => {
    const { out } = await customer('', {
      kind: 'audio',
      text: null,
      media: { mimetype: 'audio/ogg', seconds: 3, directPath: '/x', mediaKey: 'k' },
    } as never);
    expect((await prepareAiTurn(app.db, cipher, refOf(out.schedule.ai as never))).kind).toBe(
      'call',
    );
  });
});

describe('76-ai-vision: the photos of a turn (criteria 3, 4, 6, 8)', () => {
  const vision = (agent: boolean, marked: string[], known: string[] = []) =>
    withSystem(owner.db, async (tx) => {
      await tx.update(aiAgents).set({ readImages: agent }).where(eq(aiAgents.id, id.ai));
      await tx
        .update(aiConnections)
        .set({ imageModels: marked, knownImageModels: known })
        .where(eq(aiConnections.id, id.conn));
    });
  beforeEach(() => vision(true, ['m1']));
  afterAll(() => vision(false, []));

  let shots = 0;
  /** A customer photo whose file is in the state `media`, sent `secondsAgo`. */
  async function photo(
    caption: string,
    media: Record<string, unknown> | 'pending' = {},
    secondsAgo = 0,
  ) {
    const { e, out } = await customer('', {
      kind: 'image',
      text: null,
      caption,
      timestamp: Math.floor(Date.now() / 1000) - secondsAgo,
      media: { mimetype: 'image/jpeg', directPath: '/x', mediaKey: 'k' },
    } as never);
    const key = `media/p${++shots}`;
    if (media !== 'pending') {
      await withSystem(owner.db, (tx) =>
        tx
          .update(messages)
          .set({ payload: { caption, media: { status: 'stored', key, size: 1000, ...media } } })
          .where(eq(messages.waMessageId, e.waMessageId)),
      );
    }
    return { key, waMessageId: e.waMessageId, ref: out.schedule.ai && refOf(out.schedule.ai) };
  }
  const spend = (tokens: number) =>
    recordBotUsage(app.db, {
      workspaceId: id.x,
      aiAgentId: id.ai,
      connectionId: id.conn,
      runId: randomUUID(),
      model: 'm1',
      promptTokens: tokens,
      completionTokens: 0,
      durationMs: 1,
      outcome: 'ok',
    });
  const callOf = async (ref: AiTurnRef | undefined | null) => {
    const p = await prepareAiTurn(app.db, cipher, ref as AiTurnRef);
    if (p.kind !== 'call') throw new Error(p.kind);
    return p.call;
  };
  const keysOf = async (ref: AiTurnRef | undefined | null) =>
    (await callOf(ref)).messages.flatMap((m) => (m.image ? [m.image] : []));
  const asked = async (text: string) => {
    const { out } = await customer(text);
    return refOf(out.schedule.ai as never);
  };
  const reply = (ref: AiTurnRef, text: string) =>
    applyAiTurn(
      app.db,
      ref,
      { aiAgentName: 'Vendas', stepId: 'vendas' },
      { choice: { kind: 'reply', text } },
    );

  it('goes with its marker and caption only when the switch and the model allow (3)', async () => {
    const { ref, key } = await photo('quanto custa?');
    const last = async () => (await callOf(ref)).messages.at(-1);
    const marker = { role: 'user', content: '[imagem] quanto custa?' };
    expect(await last()).toEqual({ ...marker, image: key });
    await vision(false, ['m1'], ['m1']);
    expect(await last()).toEqual(marker);
    await vision(true, ['m1-mini'], ['m2']);
    expect(await last()).toEqual(marker);
    await vision(true, [], ['models/m1']);
    expect(await last()).toEqual({ ...marker, image: key });
  });

  it('the 3 newest since the bot answered, then only the last one (4)', async () => {
    const sent = [];
    for (let i = 5; i > 0; i--) sent.push(await photo(`foto ${i}`, {}, i * 2));
    const ref = sent.at(-1)?.ref;
    expect(await keysOf(ref)).toEqual(sent.slice(-3).map((s) => s.key));
    expect(
      (await callOf(ref)).messages.filter((m) => m.content.startsWith('[imagem]')),
    ).toHaveLength(5);
    await reply(ref as AiTurnRef, 'São fones');
    expect(await keysOf(await asked('quanto custa este?'))).toEqual([sent.at(-1)?.key]);
  });

  it('one of a resolved service stays as its marker (115-service-border 7)', async () => {
    await photo('meu comprovante');
    const c = await conv();
    await inX((tx) => resolveConversation(tx, c.id, actor, { bot: true }));
    const ref = await asked('e ai');
    expect(await keysOf(ref)).toEqual([]);
    expect((await callOf(ref)).messages[1]?.content).toContain(
      '- Cliente: [imagem] meu comprovante',
    );
  });

  it('never a deleted one, a sticker, nor one a person already answered (4)', async () => {
    const first = await photo('olha', {}, 60);
    const c = await conv();
    const person = (
      over: Pick<typeof messages.$inferInsert, 'authorType' | 'authorUserId' | 'payload'>,
    ) =>
      withSystem(owner.db, (tx) =>
        tx.insert(messages).values({
          workspaceId: id.x,
          conversationId: c.id,
          waNumberId: id.number,
          direction: 'out',
          kind: 'text',
          text: 'Já respondo',
          createdAt: new Date(Date.now() - 30_000),
          ...over,
        }),
      );
    // the app's own greeting is nobody's answer
    await person({ payload: { automatic: true }, authorType: 'phone' });
    expect(await keysOf(await asked('oi?'))).toEqual([first.key]);
    await person({ authorType: 'user', authorUserId: id.user });
    expect(await keysOf(await asked('oi?'))).toEqual([]);
    const second = await photo('e esta');
    expect(await keysOf(second.ref)).toEqual([second.key]);
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ deletedAt: new Date() })
        .where(eq(messages.waMessageId, second.waMessageId)),
    );
    expect(await keysOf(second.ref)).toEqual([]);
    await withSystem(owner.db, (tx) =>
      tx
        .update(messages)
        .set({ deletedAt: null, kind: 'sticker' })
        .where(eq(messages.waMessageId, second.waMessageId)),
    );
    expect(await keysOf(second.ref)).toEqual([]);
  });

  it('waits up to 30 s for one still downloading, then goes on with the marker (6)', async () => {
    const { ref, waMessageId } = await photo('olha', 'pending');
    expect((await prepareAiTurn(app.db, cipher, ref as AiTurnRef)).kind).toBe('wait');
    const set = (v: Partial<typeof messages.$inferInsert>) =>
      withSystem(owner.db, (tx) =>
        tx.update(messages).set(v).where(eq(messages.waMessageId, waMessageId)),
      );
    await set({ createdAt: new Date(Date.now() - 31_000) });
    expect((await callOf(ref)).messages.at(-1)).toEqual({ role: 'user', content: '[imagem] olha' });
    await set({ createdAt: new Date(), payload: { media: { status: 'failed' } } });
    expect(await keysOf(ref)).toEqual([]);
    // nothing to wait for when the agent does not read photos
    await set({ payload: { media: { status: 'pending' } } });
    await vision(false, ['m1']);
    expect(await keysOf(ref)).toEqual([]);
  });

  it('a file over 16 MB keeps its marker (5)', async () => {
    const { ref } = await photo('olha', { size: 16 * 1024 * 1024 + 1 });
    expect(await keysOf(ref)).toEqual([]);
  });

  it('none once 90% of the month is spent, and the turn goes on (8)', async () => {
    const { ref, key } = await photo('olha');
    const budget = 2_000_000;
    const before = (await callOf(ref)).photoTokensLeft;
    await spend(before - 1);
    expect((await callOf(ref)).photoTokensLeft).toBe(1);
    expect(await keysOf(ref)).toEqual([key]);
    await spend(1);
    expect(await keysOf(ref)).toEqual([]);
    expect(before).toBeLessThanOrEqual(budget * 0.9);
    await withSystem(owner.db, (tx) => tx.delete(aiUsage).where(eq(aiUsage.workspaceId, id.x)));
  });
});

describe('115-service-border: a new service does not act on the one before', () => {
  const ON_SCREEN = '1';
  const requestOf = async (ref: AiTurnRef) => {
    const p = await prepareAiTurn(app.db, cipher, ref);
    if (p.kind !== 'call') throw new Error(p.kind);
    // the turns the model answers, and the block of what was said before
    const [, ...rest] = p.call.messages.map((m) => m.content);
    const history = rest[0]?.startsWith('[Histórico') ? rest.shift() : undefined;
    return { turns: rest, history };
  };
  const choose = (ref: AiTurnRef, choice: Parameters<typeof applyAiTurn>[3]) =>
    applyAiTurn(app.db, ref, { aiAgentName: 'Vendas', stepId: 'vendas' }, choice);
  /** The bot may enter again, with no line in the history: as its re-entry hours do. */
  const openWindow = (conversationId: string) =>
    withSystem(owner.db, (tx) =>
      tx
        .update(conversations)
        .set({ botHold: false, botSince: new Date() })
        .where(eq(conversations.id, conversationId)),
    );
  /** The next message, in a second of its own: one of the same second sorts before the bot's answer. */
  const later = async (text: string, seconds: number) => {
    const { out } = await customer(text, { timestamp: Math.floor(Date.now() / 1000) + seconds });
    return refOf(out.schedule.ai as never);
  };
  /** The customer asks for a person; `farewell` is empty when the AI hands over in silence. */
  const handedOver = async (farewell: string) => {
    const ref = await aiTurnFor(ON_SCREEN);
    await choose(ref, {
      choice: { kind: 'attendant', text: farewell, summary: 'quer uma pessoa' },
    });
    return ref.conversationId;
  };

  it.each(['Já vou chamar um atendente.', ''])(
    'resolved with the bot on: only the new message is a turn (1, farewell "%s")',
    async (farewell) => {
      const conversationId = await handedOver(farewell);
      await inX((tx) => resolveConversation(tx, conversationId, actor, { bot: true }));
      // in the same second as the resolve, as WhatsApp tells it
      const { turns, history } = await requestOf(await aiTurnFor('e ai'));
      expect(turns).toEqual(['e ai']);
      expect(history).toContain('encerrados:\n- Cliente: 1');
      expect(history).not.toContain('em aberto');
    },
  );

  it('a message sent before the resolve that arrives after it is the new service (1)', async () => {
    const conversationId = await handedOver('Já vou chamar.');
    await inX((tx) => resolveConversation(tx, conversationId, actor, { bot: true }));
    const { out } = await customer('e ai', { timestamp: Math.floor(Date.now() / 1000) - 20 });
    expect((await requestOf(refOf(out.schedule.ai as never))).turns).toEqual(['e ai']);
  });

  it('a flow that resolved takes its goodbye along (3)', async () => {
    const flow = mainFlow();
    (flow.steps as Record<string, unknown>).fim = { type: 'end', text: 'Até logo!', resolve: true };
    await inX((tx) => updateAgent(tx, actor, mainId, { flow }));
    const ref = await aiTurnFor('comprei');
    await choose(ref, {
      choice: { kind: 'route', name: 'fechado', text: '', vars: { produto: 'X2' }, summary: null },
    });
    const c = await conv();
    expect(c.status).toBe('resolved');
    await openWindow(c.id);
    const { turns, history } = await requestOf(await aiTurnFor('oi'));
    expect(turns).toEqual(['oi']);
    expect(history).toContain('- Cliente: comprei\n- Empresa: Até logo!');
  });

  it('let back in without a resolve: only what was answered is history (4)', async () => {
    const conversationId = await handedOver('Já vou chamar um atendente.');
    await customer('quanto custa o X2?');
    await inX((tx) => setConversationBot(tx, conversationId, actor, true));
    const ref = await aiTurnFor('?');
    const { turns, history } = await requestOf(ref);
    expect(turns).toEqual(['quanto custa o X2?', '?']);
    expect(history).toContain('em aberto:\n- Cliente: 1\n- Empresa: Já vou chamar um atendente.');
    // switching on what already serves cuts nothing of the run
    await choose(ref, { choice: { kind: 'reply', text: 'R$ 100' } });
    await inX((tx) => setConversationBot(tx, conversationId, actor, true));
    expect((await requestOf(await later('quero', 2))).turns).toEqual([
      'quanto custa o X2?',
      '?',
      'R$ 100',
      'quero',
    ]);
  });

  it('released by a person: an answer that failed to leave answered nothing (4)', async () => {
    const conversationId = await handedOver('Já vou chamar um atendente.');
    await inX((tx) => takeConversation(tx, conversationId, actor));
    await customer('quanto custa o X2?');
    await withSystem(owner.db, (tx) =>
      tx.insert(messages).values({
        workspaceId: id.x,
        conversationId,
        waNumberId: id.number,
        direction: 'out',
        authorType: 'user',
        kind: 'text',
        text: 'Custa R$ 100',
        status: 'failed',
      }),
    );
    await inX((tx) => releaseConversation(tx, conversationId, actor));
    await openWindow(conversationId);
    const { turns, history } = await requestOf(await later('oi?', 2));
    expect(turns).toEqual(['quanto custa o X2?', 'Custa R$ 100', 'oi?']);
    expect(history).toContain('em aberto:\n- Cliente: 1\n- Empresa: Já vou chamar um atendente.');
  });

  it('a hand over with no person in between is the same service (5)', async () => {
    const conversationId = await handedOver('Já vou chamar um atendente.');
    // what the entry of a department with its own bot leaves (75-queue-bot): no hold, no history line
    await openWindow(conversationId);
    const { turns, history } = await requestOf(await later('é sobre o X2', 2));
    expect(turns).toEqual(['1', 'Já vou chamar um atendente.', 'é sobre o X2']);
    expect(history).toBeUndefined();
  });

  it('a timer of the resolved service starts nothing in the new one (8)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, mainId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const old = (
      await customer('quero um atendente', { timestamp: Math.floor(Date.now() / 1000) - 30 })
    ).out.schedule.timeout;
    const { id: conversationId } = await conv();
    await inX((tx) => resolveConversation(tx, conversationId, actor, { bot: true }));
    const fresh = (await customer('e ai')).out.schedule.timeout;
    const fire = (t: typeof old) =>
      botOnTimeout(app.db, {
        workspaceId: id.x,
        conversationId,
        messageId: t?.messageId as string,
      });
    expect((await fire(old)).schedule.ai).toBeUndefined();
    expect((await conv()).ownerType).toBe('none');
    const started = await fire(fresh);
    expect((await requestOf(refOf(started.schedule.ai as never))).turns).toEqual(['e ai']);
    await inX((tx) => updateAgent(tx, actor, mainId, { entry: { mode: 'always' } }));
  });
});
