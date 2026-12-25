import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { botOnIdle, botOnInbound, saveGroupBot } from '../src/bot.js';
import {
  createAgent,
  deleteAgent,
  getAgent,
  setNumberBot,
  updateAgent,
} from '../src/bot-agents.js';
import { type AiTurnRef, prepareAiTurn } from '../src/bot-ai.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  cleanKeywords,
  GROUP_IDLE_MS,
  GROUP_MESSAGES_PER_HOUR,
  hasKeyword,
  messagesLeft,
  participantAllowed,
} from '../src/group-bots.js';
import { type Actor, type InboundMessage, ingestInbound, takeConversation } from '../src/inbox.js';
import {
  aiAgents,
  aiConnections,
  aiUsage,
  auditLog,
  botRuns,
  contacts,
  conversations,
  customFields,
  messages,
  tags,
  users,
  waGroups,
  waNumbers,
  workspaces,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { allowConnections, createTestDatabase, type TestDatabase } from './helpers.js';

// 25-group-bots (AD-044): the group entry rule, follow-ups, limits, human priority, the end
// status, CRM isolation and the AI context of group runs, against a real Postgres with RLS.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { x: '', y: '', number: '', user: '', tag: '', conn: '', ai: '' };
let actor: Actor;
let agentActor: Actor;
let flowId = '';
let aiFlowId = '';
let otherFlowY = '';
const ANA = '111111111111111@lid';
const ANA_PN = '5511911110000@s.whatsapp.net';
const BRUNO = '222222222222222@lid';
const OWN_PN = '5511900000001@s.whatsapp.net';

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
    if (!x || !y || !u) throw new Error('seed');
    const [n] = await tx
      .insert(waNumbers)
      .values([
        { workspaceId: x.id, label: 'Loja', phone: '5511900000000' },
        { workspaceId: x.id, label: 'Loja 2', phone: '5511900000001' },
      ])
      .returning();
    const [t] = await tx
      .insert(tags)
      .values({ workspaceId: x.id, name: 'Lead', color: 'blue' })
      .returning();
    await tx.insert(customFields).values({
      workspaceId: x.id,
      key: 'pedido',
      label: 'Pedido',
      type: 'text',
      position: 0,
    });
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
      .values({
        workspaceId: x.id,
        name: 'Vendas',
        connectionId: connId,
        model: 'm1',
        tools: ['read_contact', 'save_field', 'date_time'],
      })
      .returning();
    Object.assign(id, {
      x: x.id,
      y: y.id,
      number: n?.id,
      user: u.id,
      tag: t?.id,
      conn: connId,
      ai: ai?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
  agentActor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'agent' : null) };
  flowId = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Grupo' }))).id;
  aiFlowId = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'IA' }))).id;
  otherFlowY = (
    await withTenant(app.db, { workspaceIds: [id.y] }, (tx) =>
      createAgent(
        tx,
        { id: id.user, name: 'Ana', roleIn: () => 'admin' },
        { workspaceId: id.y, name: 'Y' },
      ),
    )
  ).id;
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const groupFlow = (): Flow => ({
  version: 1,
  start: 'oi',
  steps: {
    oi: { type: 'message', text: 'Olá, {{nome}}!', next: 'tag' },
    tag: { type: 'tag', tagId: id.tag, next: 'q' },
    q: {
      type: 'question',
      text: 'Qual o pedido?',
      save: { to: 'field', key: 'pedido' },
      next: 'fim',
    },
    fim: { type: 'end', text: 'Anotado.', resolve: true },
  },
});

let seq = 0;
let jid = '';

beforeEach(async () => {
  seq += 1;
  jid = `1203630000${String(10_000 + seq)}@g.us`;
  await inX((tx) =>
    updateAgent(tx, actor, flowId, {
      flow: groupFlow(),
      active: true,
      maxMessages: 20,
      handoffKeywords: ['atendente'],
    }),
  );
  await inX((tx) =>
    updateAgent(tx, actor, aiFlowId, {
      flow: {
        version: 2,
        start: 'a',
        steps: {
          a: { type: 'ai', agentId: id.ai, goal: 'Atender', routes: [] },
        },
      } as Flow,
      active: true,
      maxMessages: 20,
    }),
  );
});

function msg(text: string, over: Partial<InboundMessage> = {}): InboundMessage {
  seq += 1;
  return {
    workspaceId: id.x,
    numberId: id.number,
    waMessageId: `G${seq}-${randomUUID().slice(0, 7)}`,
    chatJid: jid,
    fromMe: false,
    pushName: 'Ana do grupo',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text,
    sender: { jid: ANA, altJid: ANA_PN, pushName: 'Ana do grupo' },
    ...over,
  };
}

const bruno = { sender: { jid: BRUNO, pushName: 'Bruno' } };

async function say(
  text: string,
  over: Partial<InboundMessage> & { offline?: boolean } = {},
  now?: Date,
) {
  const { offline, ...rest } = over;
  const e = msg(text, rest);
  await ingestInbound(app.db, e);
  const out = await botOnInbound(app.db, { ...e, offline }, now);
  return { e, out };
}

async function conv() {
  const [row] = await withSystem(owner.db, (tx) =>
    tx
      .select({ c: conversations, g: waGroups })
      .from(conversations)
      .innerJoin(waGroups, eq(waGroups.id, conversations.groupId))
      .where(eq(waGroups.jid, jid)),
  );
  if (!row) throw new Error('no group conversation');
  return row;
}

/** Creates the group conversation (a quiet message) and picks the flow, `bot_since` an hour ago. */
async function setup(
  agentId: string | null = flowId,
  over: Partial<Parameters<typeof saveGroupBot>[3]> = {},
) {
  await ingestInbound(app.db, msg('oi pessoal', bruno));
  const { c } = await conv();
  await inX((tx) =>
    saveGroupBot(tx, actor, c.id, {
      agentId,
      keywords: [],
      participantMode: 'all',
      participants: [],
      ...over,
    }),
  );
  await withSystem(owner.db, (tx) =>
    tx
      .update(waGroups)
      .set({ botSince: new Date(Date.now() - 3600_000) })
      .where(eq(waGroups.jid, jid)),
  );
  return c;
}

async function timeline(conversationId: string) {
  return withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt), asc(messages.id)),
  );
}

async function runs(conversationId: string) {
  return withSystem(owner.db, (tx) =>
    tx.select().from(botRuns).where(eq(botRuns.conversationId, conversationId)),
  );
}

describe('pure rules', () => {
  it('keywords match whole words without case or accents (criterion 8)', () => {
    expect(hasKeyword('qual o PRECO?', ['preço'])).toBe(true);
    expect(hasKeyword('precos', ['preço'])).toBe(false);
    expect(hasKeyword('apreço', ['preço'])).toBe(false);
    expect(hasKeyword('quero o horário de hoje', ['horario de hoje'])).toBe(true);
    expect(hasKeyword('qualquer coisa', [])).toBe(false);
  });

  it('cleans keywords and refuses bad ones (criterion 30)', () => {
    expect(cleanKeywords([' Preço ', 'preco', 'frete'])).toEqual(['Preço', 'frete']);
    expect(cleanKeywords(['a'])).toBeNull();
    expect(cleanKeywords(['x'.repeat(41)])).toBeNull();
    expect(cleanKeywords(Array.from({ length: 11 }, (_, i) => `kw${i}`))).toBeNull();
  });

  it('the participant rule (criterion 9)', () => {
    expect(participantAllowed('all', [], [ANA])).toBe(true);
    expect(participantAllowed('only', [ANA_PN], [ANA, ANA_PN])).toBe(true);
    expect(participantAllowed('only', [], [ANA])).toBe(false);
    expect(participantAllowed('except', [ANA], [ANA])).toBe(false);
    expect(participantAllowed('except', [BRUNO], [ANA])).toBe(true);
  });
});

describe('S1: a mention gets a quoted reply', () => {
  it('no flow picked: a mention starts nothing and the group waits (criterion 1)', async () => {
    await setup(null);
    const { out } = await say('@loja oi', { mentionsMe: true });
    expect(out.sends).toHaveLength(0);
    const { c } = await conv();
    expect(c.status).toBe('waiting');
    expect(await runs(c.id)).toHaveLength(0);
  });

  it('a mention starts a run that quotes the person and serves them (criteria 4, 7, 25)', async () => {
    const c0 = await setup();
    const { e, out } = await say('@loja oi', { mentionsMe: true });
    expect(out.sends).toHaveLength(1);
    expect(out.sends[0]?.to).toBe(jid);
    expect(out.sends[0]?.text).toBe('Olá, Ana do grupo!\n\nQual o pedido?');
    expect(out.sends[0]?.quoted).toMatchObject({
      id: e.waMessageId,
      fromMe: false,
      participant: ANA,
      text: '@loja oi',
    });
    expect(out.schedule.idle?.delayMs).toBe(GROUP_IDLE_MS);
    const { c } = await conv();
    expect(c).toMatchObject({ id: c0.id, status: 'open', ownerType: 'bot' });
    const [run] = await runs(c.id);
    expect(run?.participant).toBe(ANA);
    const bot = (await timeline(c.id)).find((m) => m.authorType === 'bot' && m.direction === 'out');
    expect((bot?.payload as { quotedId?: string } | undefined)?.quotedId).toBe(e.waMessageId);
    // the tag step wrote nothing: group members are never contacts (criterion 25)
    const n = await withSystem(owner.db, (tx) => tx.select().from(contacts));
    expect(n).toHaveLength(0);
  });

  it('the number 1:1 bot never answers a group (criterion 3)', async () => {
    await inX((tx) => setNumberBot(tx, actor, id.number, flowId));
    await setup(null);
    const { out } = await say('@loja', { mentionsMe: true });
    expect(out.sends).toHaveLength(0);
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
  });

  it('a retry resends the pending reply with its quote (criterion 7)', async () => {
    await setup();
    const { e, out } = await say('@loja oi', { mentionsMe: true });
    const again = await botOnInbound(app.db, { ...e });
    expect(again.sends).toHaveLength(1);
    expect(again.sends[0]?.clientMessageId).toBe(out.sends[0]?.clientMessageId);
    expect(again.sends[0]?.quoted?.participant).toBe(ANA);
  });

  it('mention of everyone and a plain reply do not start a run; a keyword does (6, 8)', async () => {
    await setup(flowId, { keywords: ['preço'] });
    expect((await say('@todos', { mentionAll: true })).out.sends).toHaveLength(0);
    expect((await say('ok', { repliesToMe: true })).out.sends).toHaveLength(0);
    expect((await say('e os precos?')).out.sends).toHaveLength(0);
    expect((await say('qual o PRECO?')).out.sends).toHaveLength(1);
  });
});

describe('S2: who may call, and follow-ups', () => {
  it('participant rule "only" and "except" (criterion 9)', async () => {
    await setup(flowId, { participantMode: 'only', participants: [BRUNO] });
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
    expect((await say('@loja', { mentionsMe: true, ...bruno })).out.sends).toHaveLength(1);
  });

  it('never the workspace own numbers (criterion 12)', async () => {
    await setup();
    const own = { sender: { jid: '333@lid', altJid: OWN_PN, pushName: 'Loja 2' } };
    expect((await say('@loja', { mentionsMe: true, ...own })).out.sends).toHaveLength(0);
  });

  it('offline, old or before the flow was picked: nothing (criterion 11)', async () => {
    await setup();
    expect((await say('@loja', { mentionsMe: true, offline: true })).out.sends).toHaveLength(0);
    const old = Math.floor((Date.now() - 2 * 3600_000) / 1000);
    expect((await say('@loja', { mentionsMe: true, timestamp: old })).out.sends).toHaveLength(0);
  });

  it('feeds only the run participant; another call keeps the group waiting (10, 20, 25)', async () => {
    await setup();
    await say('@loja', { mentionsMe: true });
    const other = await say('@loja e eu?', { mentionsMe: true, ...bruno });
    expect(other.out.sends).toHaveLength(0);
    const answer = await say('12345');
    expect(answer.out.sends[0]?.text).toBe('Anotado.');
    expect(answer.out.sends[0]?.quoted?.id).toBe(answer.e.waMessageId);
    const { c } = await conv();
    expect(c).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: false });
    const t = await timeline(c.id);
    expect(t.find((m) => m.waMessageId === other.e.waMessageId)?.botTurnAt).toBeNull();
    expect(t.find((m) => m.waMessageId === answer.e.waMessageId)?.botTurnAt).not.toBeNull();
    // the field step kept the answer in the run only, no contact written (criterion 25)
    expect(await withSystem(owner.db, (tx) => tx.select().from(contacts))).toHaveLength(0);
  });

  it('a message only the phone shows answers nothing (62-special-messages criterion 5)', async () => {
    await setup();
    await say('@loja', { mentionsMe: true });
    const hidden = await say('', {
      kind: 'other',
      text: undefined,
      special: { type: 'phone_only' },
    });
    expect(hidden.out.sends).toHaveLength(0);
    expect((await say('12345')).out.sends[0]?.text).toBe('Anotado.');
  });

  it('ends resolved when nobody else called (criterion 20)', async () => {
    await setup();
    await say('@loja', { mentionsMe: true });
    await say('12345');
    expect((await conv()).c).toMatchObject({ status: 'resolved', ownerType: 'none' });
  });

  it('a call from before the run keeps the group waiting at the end (criterion 20, C1)', async () => {
    await setup(flowId, { participantMode: 'only', participants: [ANA] });
    await say('@loja socorro', { mentionsMe: true, ...bruno });
    expect((await conv()).c.status).toBe('waiting');
    await say('@loja', { mentionsMe: true });
    await say('12345');
    expect((await conv()).c.status).toBe('waiting');
  });

  it('an automatic reply answers no call from before the run (67, criterion 4)', async () => {
    await setup(flowId, { participantMode: 'only', participants: [ANA] });
    const ago = (s: number) => Math.floor(Date.now() / 1000) - s;
    await say('@loja socorro', { mentionsMe: true, ...bruno, timestamp: ago(20) });
    await say('Obrigado pelo contato!', {
      fromMe: true,
      automatic: true,
      sender: { jid: OWN_PN },
      timestamp: ago(10),
    });
    await say('@loja', { mentionsMe: true });
    await say('12345');
    expect((await conv()).c.status).toBe('waiting');
  });

  it('a call left waiting by one run stays waiting after the next run (criterion 20, F1)', async () => {
    await setup(flowId, { keywords: ['preço'] });
    await say('@loja', { mentionsMe: true });
    await say('@loja e eu?', { mentionsMe: true, ...bruno });
    await say('12345');
    expect((await conv()).c.status).toBe('waiting');
    const carla = { sender: { jid: '444444444444444@lid', pushName: 'Carla' } };
    expect((await say('qual o preço?', carla)).out.sends).toHaveLength(1);
    await say('999', carla);
    expect((await conv()).c.status).toBe('waiting');
  });

  it('the participant answering last keeps the group waiting (criterion 20, F2)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, flowId, {
        flow: {
          version: 1,
          start: 'q',
          steps: {
            q: { type: 'question', text: 'Pedido?', save: { to: 'var', name: 'p' }, next: 'fim' },
            fim: { type: 'end', resolve: true },
          },
        },
      }),
    );
    await setup();
    await say('@loja', { mentionsMe: true });
    const later = Math.floor(Date.now() / 1000) + 2;
    const { out } = await say('12345', { timestamp: later });
    expect(out.sends).toHaveLength(0);
    expect((await conv()).c.status).toBe('waiting');
  });

  it('a first mention that asks for a person gets the handoff answer, quoted (33 criterion 3)', async () => {
    await setup();
    const { e, out } = await say('@loja quero um atendente', { mentionsMe: true });
    expect(out.sends.map((x) => x.text)).toEqual(['Certo, vou chamar um atendente.']);
    expect(out.sends[0]?.quoted?.id).toBe(e.waMessageId);
    const { c } = await conv();
    expect((await runs(c.id))[0]?.endReason).toBe('customer_asked');
    expect(c).toMatchObject({ status: 'waiting', botHold: true, ownerType: 'none' });
  });

  it('handoff keywords hand the group to a person and hold the bot (criteria 13, 20)', async () => {
    await setup();
    await say('@loja', { mentionsMe: true });
    await say('quero um atendente');
    const { c } = await conv();
    expect(c).toMatchObject({ status: 'waiting', botHold: true });
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
  });
});

describe('S3: limits and human priority', () => {
  it('six runs an hour per group (criterion 14)', async () => {
    const c = await setup();
    await withSystem(owner.db, (tx) =>
      tx.insert(botRuns).values(
        Array.from({ length: 6 }, (_, i) => ({
          workspaceId: id.x,
          conversationId: c.id,
          agentName: 'Grupo',
          participant: `9${i}@lid`,
          flowVersion: 1,
          state: {},
          endedAt: new Date(Date.now() - 600_000),
          startedAt: new Date(Date.now() - 1200_000),
        })),
      ),
    );
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
  });

  it('cooldown and three runs a day per participant (criterion 16)', async () => {
    const c = await setup();
    const past = (mins: number) => new Date(Date.now() - mins * 60_000);
    await withSystem(owner.db, (tx) =>
      tx.insert(botRuns).values({
        workspaceId: id.x,
        conversationId: c.id,
        agentName: 'Grupo',
        participant: ANA,
        flowVersion: 1,
        state: {},
        startedAt: past(4),
        endedAt: past(2),
      }),
    );
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
    await withSystem(owner.db, (tx) =>
      tx
        .update(botRuns)
        .set({ startedAt: past(90), endedAt: past(80) })
        .where(eq(botRuns.conversationId, c.id)),
    );
    await withSystem(owner.db, (tx) =>
      tx.insert(botRuns).values(
        [120, 200].map((m) => ({
          workspaceId: id.x,
          conversationId: c.id,
          agentName: 'Grupo',
          participant: ANA,
          flowVersion: 1,
          state: {},
          startedAt: past(m),
          endedAt: past(m - 5),
        })),
      ),
    );
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
    expect((await say('@loja', { mentionsMe: true, ...bruno })).out.sends).toHaveLength(1);
  });

  it('twenty bot messages an hour per group end the run as limit (criterion 15)', async () => {
    const c = await setup();
    await withSystem(owner.db, (tx) =>
      tx.insert(messages).values(
        Array.from({ length: GROUP_MESSAGES_PER_HOUR }, () => ({
          workspaceId: id.x,
          conversationId: c.id,
          waNumberId: id.number,
          direction: 'out' as const,
          authorType: 'bot' as const,
          kind: 'text',
          text: 'x',
          payload: {},
          status: 'sent' as const,
          createdAt: new Date(Date.now() - 1800_000),
        })),
      ),
    );
    const { out } = await say('@loja', { mentionsMe: true });
    expect(out.sends).toHaveLength(0);
    const { c: after } = await conv();
    expect(after).toMatchObject({ status: 'waiting', botHold: false });
    expect((await runs(c.id))[0]?.endReason).toBe('limit');
  });

  it('each photo of an answer counts as a message (130-send-product-photo)', async () => {
    const c = await setup();
    const row = (kind: string, turnId: string) => ({
      workspaceId: id.x,
      conversationId: c.id,
      waNumberId: id.number,
      direction: 'out' as const,
      authorType: 'bot' as const,
      kind,
      payload: { botSay: { turnId } },
      status: 'sent' as const,
    });
    const rows = ['image', 'image', 'text', 'text'].map((kind) => row(kind, 't1'));
    await withSystem(owner.db, (tx) => tx.insert(messages).values(rows));
    const { c: now } = await conv();
    const left = await inX((tx) => messagesLeft(tx, now, new Date()));
    expect(GROUP_MESSAGES_PER_HOUR - left).toBe(3);
  });

  it('an attendant takes the group: the run ends and no new one starts (criteria 17, 18)', async () => {
    const c = await setup();
    await say('@loja', { mentionsMe: true });
    await inX((tx) => takeConversation(tx, c.id, actor));
    expect((await runs(c.id))[0]?.endReason).toBe('human');
    expect((await say('@loja', { mentionsMe: true, ...bruno })).out.sends).toHaveLength(0);
  });

  it('two hours after an attendant or phone message no run starts (criterion 17)', async () => {
    const c = await setup();
    await say('ok', { fromMe: true, sender: { jid: OWN_PN } });
    const { c: after } = await conv();
    expect(after.botHold).toBe(false);
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
    expect(c.id).toBe(after.id);
  });

  it('the human window counts from the group bot_since (criterion 17, F3)', async () => {
    await setup();
    await say('ok', {
      fromMe: true,
      sender: { jid: OWN_PN },
      timestamp: Math.floor((Date.now() - 30 * 60_000) / 1000),
    });
    await withSystem(owner.db, (tx) =>
      tx
        .update(waGroups)
        .set({ botSince: new Date(Date.now() - 10 * 60_000) })
        .where(eq(waGroups.jid, jid)),
    );
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(1);
  });

  it('a phone message ends the active run without holding the bot (criterion 17)', async () => {
    const c = await setup();
    await say('@loja', { mentionsMe: true });
    await say('deixa comigo', { fromMe: true, sender: { jid: OWN_PN } });
    const { c: after } = await conv();
    expect(after).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: false });
    expect((await runs(c.id))[0]?.endReason).toBe('human');
  });

  it('an automatic reply neither ends a run nor keeps one out (67, criteria 3, 4)', async () => {
    const c = await setup();
    const auto = { fromMe: true, automatic: true, sender: { jid: OWN_PN } };
    await say('Obrigado pelo contato!', auto);
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(1);
    await say('Obrigado pelo contato!', auto);
    expect((await runs(c.id))[0]?.endedAt).toBeNull();
    expect((await conv()).c.ownerType).toBe('bot');
  });

  it('left the group or only admins write: no run (criterion 19)', async () => {
    await setup();
    await withSystem(owner.db, (tx) =>
      tx.update(waGroups).set({ announce: true, selfAdmin: false }).where(eq(waGroups.jid, jid)),
    );
    expect((await say('@loja', { mentionsMe: true })).out.sends).toHaveLength(0);
  });

  it('unlinking a number 1:1 bot keeps group runs; switching the flow off ends them (21)', async () => {
    const c = await setup();
    await say('@loja', { mentionsMe: true });
    await inX((tx) => setNumberBot(tx, actor, id.number, flowId));
    // the flow's page names the number and the group it answers (54-number-bot criterion 8)
    expect(await inX((tx) => getAgent(tx, actor, flowId))).toMatchObject({
      numbers: [{ id: id.number }],
      groups: expect.arrayContaining([{ conversationId: c.id, name: null }]),
    });
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    expect((await runs(c.id))[0]?.endedAt).toBeNull();
    await inX((tx) => updateAgent(tx, actor, flowId, { active: false }));
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
  });

  it('idle ends the run and resolves a quiet group (criteria 20, 22)', async () => {
    const c = await setup();
    const { out } = await say('@loja', { mentionsMe: true });
    const idle = out.schedule.idle;
    if (!idle) throw new Error('no idle');
    await botOnIdle(app.db, idle);
    expect((await runs(c.id))[0]?.endReason).toBe('idle');
    expect((await conv()).c.status).toBe('resolved');
  });

  it('fast replies three times end the run as loop with the hold (criterion 23)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, flowId, {
        flow: {
          version: 1,
          start: 'q',
          steps: {
            q: { type: 'question', text: 'Pedido?', save: { to: 'var', name: 'p' }, next: 'q2' },
            q2: { type: 'question', text: 'Mais?', save: { to: 'var', name: 'p2' }, next: 'q3' },
            q3: { type: 'question', text: 'E?', save: { to: 'var', name: 'p3' }, next: 'q4' },
            q4: { type: 'question', text: 'Fim?', save: { to: 'var', name: 'p4' } },
          },
        },
      }),
    );
    const c = await setup();
    await say('@loja', { mentionsMe: true });
    await say('1');
    await say('2');
    await say('3');
    const [run] = await runs(c.id);
    expect(run?.endReason).toBe('loop');
    expect((await conv()).c.botHold).toBe(true);
  });
});

describe('S4: AI turns in a group', () => {
  it('context holds only the run, no CRM tools, the participant phone (criteria 26, 27)', async () => {
    const c = await setup(aiFlowId);
    // Ana also has a 1:1 chat with a CRM contact: none of it reaches the group (Must never)
    await ingestInbound(app.db, {
      ...msg('meu segredo 1:1'),
      chatJid: ANA_PN,
      sender: undefined,
    });
    await say('papo antigo', bruno);
    const { out } = await say('@loja quero ajuda', { mentionsMe: true });
    await say('alguém viu?', bruno);
    const ai = out.schedule.ai;
    if (!ai) throw new Error('no ai turn');
    const ref: AiTurnRef = ai;
    const prepared = await prepareAiTurn(app.db, cipher, ref);
    if (prepared.kind !== 'call') throw new Error(`not a call: ${prepared.kind}`);
    const texts = prepared.call.messages.map((m) => JSON.stringify(m)).join('\n');
    expect(texts).toContain('quero ajuda');
    expect(texts).not.toContain('papo antigo');
    expect(texts).not.toContain('alguém viu');
    expect(texts).not.toContain('meu segredo');
    expect(prepared.call.offered).toContain('date_time');
    expect(prepared.call.offered).not.toContain('read_contact');
    expect(prepared.call.offered).not.toContain('save_field');
    expect(prepared.call.contactId).toBeNull();
    expect(prepared.call.privacy?.phone).toBe('5511911110000');
    expect(c.id).toBe((await conv()).c.id);
  });

  it('who is out of the AI is not read in a group either, by any id (93-privacy 30)', async () => {
    const c = await setup(aiFlowId);
    const { out } = await say('@loja quero ajuda', { mentionsMe: true });
    const ref = out.schedule.ai as AiTurnRef;
    const of = { workspaceId: id.x, name: 'Ana', aiOff: true };
    // only the phone is known, in the old form, and the group shows the other id
    await withSystem(owner.db, async (tx) => {
      await tx.delete(contacts).where(eq(contacts.phone, '5511911110000'));
      await tx.insert(contacts).values({ ...of, phone: '551111110000' });
    });
    try {
      expect((await prepareAiTurn(app.db, cipher, ref)).kind).toBe('done');
      expect((await runs(c.id)).at(-1)?.endReason).toBe('ai_error');
    } finally {
      await withSystem(owner.db, (tx) => tx.delete(contacts).where(eq(contacts.aiOff, true)));
    }
  });

  it('100 model calls a day per group end the run as ai_budget (criterion 24)', async () => {
    const c = await setup(aiFlowId);
    await withSystem(owner.db, async (tx) => {
      const [old] = await tx
        .insert(botRuns)
        .values({
          workspaceId: id.x,
          conversationId: c.id,
          agentName: 'IA',
          participant: '77@lid',
          flowVersion: 1,
          state: {},
          startedAt: new Date(Date.now() - 7 * 3600_000),
          endedAt: new Date(Date.now() - 6 * 3600_000),
        })
        .returning();
      await tx.insert(aiUsage).values(
        Array.from({ length: 100 }, () => ({
          workspaceId: id.x,
          agentId: id.ai,
          connectionId: id.conn,
          source: 'bot',
          model: 'm1',
          promptTokens: 1,
          completionTokens: 1,
          durationMs: 1,
          outcome: 'ok',
          botRunId: old?.id,
        })),
      );
    });
    const { out } = await say('@loja', { mentionsMe: true });
    const ai = out.schedule.ai;
    if (!ai) throw new Error('no ai turn');
    const prepared = await prepareAiTurn(app.db, cipher, ai);
    expect(prepared.kind).toBe('done');
    const active = (await runs(c.id)).find((r) => r.participant === ANA);
    expect(active?.endReason).toBe('ai_budget');
  });

  it("a photo already downloaded goes, only the participant's, and nothing waits (76-ai-vision 4)", async () => {
    const vision = (on: boolean) =>
      withSystem(owner.db, async (tx) => {
        await tx.update(aiAgents).set({ readImages: on }).where(eq(aiAgents.id, id.ai));
        await tx
          .update(aiConnections)
          .set({ imageModels: on ? ['m1'] : [] })
          .where(eq(aiConnections.id, id.conn));
      });
    await vision(true);
    try {
      await setup(aiFlowId);
      await say('@loja olha', { mentionsMe: true });
      const image = (over: Partial<InboundMessage> = {}) =>
        say('', { kind: 'image', text: null, ...over } as never);
      const { e, out } = await image();
      const other = await image(bruno);
      const file = (waMessageId: string, media: Record<string, unknown>) =>
        withSystem(owner.db, async (tx) => {
          const [m] = await tx.select().from(messages).where(eq(messages.waMessageId, waMessageId));
          await tx
            .update(messages)
            .set({ payload: { ...(m?.payload as object), media } })
            .where(eq(messages.waMessageId, waMessageId));
        });
      await file(other.e.waMessageId, { status: 'stored', key: 'media/bruno' });
      const photos = async () => {
        const p = await prepareAiTurn(app.db, cipher, out.schedule.ai as AiTurnRef);
        if (p.kind !== 'call') throw new Error(p.kind);
        return p.call.messages.flatMap((m) => (m.image ? [m.image] : []));
      };
      await file(e.waMessageId, { status: 'on_demand' });
      expect(await photos()).toEqual([]);
      await file(e.waMessageId, { status: 'pending' });
      expect(await photos()).toEqual([]);
      await file(e.waMessageId, { status: 'stored', key: 'media/ana' });
      expect(await photos()).toEqual(['media/ana']);
    } finally {
      await vision(false);
    }
  });
});

describe('S5: settings', () => {
  it('validates, audits and clears on delete (criteria 2, 30)', async () => {
    const c = await setup();
    await expect(
      inX((tx) =>
        saveGroupBot(tx, actor, c.id, {
          agentId: otherFlowY,
          keywords: [],
          participantMode: 'all',
          participants: [],
        }),
      ),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_agent' });
    await expect(
      inX((tx) =>
        saveGroupBot(tx, actor, c.id, {
          agentId: flowId,
          keywords: ['a'],
          participantMode: 'all',
          participants: [],
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_group_bot' });
    await expect(
      inX((tx) =>
        saveGroupBot(tx, actor, c.id, {
          agentId: flowId,
          keywords: [],
          participantMode: 'all',
          participants: ['nope'],
        }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_group_bot' });
    await expect(
      inX((tx) =>
        saveGroupBot(tx, agentActor, c.id, {
          agentId: null,
          keywords: [],
          participantMode: 'all',
          participants: [],
        }),
      ),
    ).rejects.toMatchObject({ status: 403 });
    const audits = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'group.bot')),
    );
    expect(audits.length).toBeGreaterThan(0);
    const temp = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'Temp' })))
      .id;
    await inX((tx) =>
      saveGroupBot(tx, actor, c.id, {
        agentId: temp,
        keywords: [],
        participantMode: 'all',
        participants: [],
      }),
    );
    await inX((tx) => deleteAgent(tx, actor, temp));
    expect((await conv()).g.botAgentId).toBeNull();
  });

  it('changing the flow ends the active run (criterion 2)', async () => {
    const c = await setup();
    await say('@loja', { mentionsMe: true });
    await inX((tx) =>
      saveGroupBot(tx, actor, c.id, {
        agentId: aiFlowId,
        keywords: [],
        participantMode: 'all',
        participants: [],
      }),
    );
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
  });
});
