import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeRun,
  BOT_IDLE_MS,
  botOnIdle,
  botOnInbound,
  botOnTimeout,
  capTurn,
  endRun,
  endRunsWhere,
  joinTexts,
  lockConversation,
} from '../src/bot.js';
import {
  createAgent,
  deleteAgent,
  getAgent,
  setContactBotDisabled,
  setNumberBot,
  simulate,
  updateAgent,
} from '../src/bot-agents.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type Actor,
  conversationBot,
  getBotOnResolvePreference,
  type InboundMessage,
  ingestInbound,
  listMessages,
  postMessage,
  releaseConversation,
  resolveConversation,
  setBotOnResolvePreference,
  setConversationBot,
  takeConversation,
} from '../src/inbox.js';
import {
  agencies,
  auditLog,
  botAgents,
  botRuns,
  companies,
  contacts,
  contactTags,
  conversations,
  customFields,
  messages,
  tags,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// The bot's first message goes at once here; the opening wait is tested in bot-say.test.ts.
vi.mock('../src/bot-say.js', async (original) => ({
  ...(await original<typeof import('../src/bot-say.js')>()),
  OPENING_WAIT_MS: 0,
}));

// 11-bot: the entry rule, ownership, limits and persistence of a run (criteria 7-32, 40-43) and
// the agent configuration rules (2-6, 23, 30, 33, 36-38), against a real Postgres with RLS.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', y: '', number: '', number2: '', user: '', tag: '' };
let actor: Actor;
let agentActor: Actor;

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
    if (!x || !y || !u) throw new Error('seed');
    const [n, n2] = await tx
      .insert(waNumbers)
      .values([
        { agencyId: a.id, companyId: x.id, label: 'Loja' },
        { agencyId: a.id, companyId: x.id, label: 'Loja 2' },
      ])
      .returning();
    const [t] = await tx
      .insert(tags)
      .values({ agencyId: a.id, companyId: x.id, name: 'Lead', color: 'blue' })
      .returning();
    await tx.insert(customFields).values({
      agencyId: a.id,
      companyId: x.id,
      key: 'idade',
      label: 'Idade',
      type: 'number',
      position: 0,
    });
    Object.assign(id, {
      agency: a.id,
      x: x.id,
      y: y.id,
      number: n?.id,
      number2: n2?.id,
      user: u.id,
      tag: t?.id,
    });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
  agentActor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'agent' : null) };
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const menuFlow: Flow = {
  version: 1,
  start: 'oi',
  steps: {
    oi: { type: 'message', text: 'Olá, {{nome}}!', next: 'menu' },
    menu: {
      type: 'menu',
      text: 'Escolha:',
      options: [
        { label: 'Idade', next: 'idade' },
        { label: 'Falar com atendente', next: 'humano' },
        { label: 'Fim', next: 'fim' },
      ],
    },
    idade: {
      type: 'question',
      text: 'Qual a sua idade?',
      save: { to: 'field', key: 'idade' },
      next: 'tag',
    },
    tag: { type: 'tag', tagId: '00000000-0000-4000-8000-000000000000', next: 'menu' },
    humano: { type: 'handoff', text: 'Chamando alguém.' },
    fim: { type: 'end', text: 'Tchau.', resolve: true },
  },
};

let agentId = '';
let seq = 0;
let phone = '';

/** A fresh contact per test, so conversations never share state. */
beforeEach(async () => {
  seq += 1;
  phone = `55119${String(10_000_000 + seq)}`;
  const flow = structuredClone(menuFlow);
  (flow.steps.tag as { tagId: string }).tagId = id.tag;
  if (!agentId) {
    agentId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Atende' }))).id;
  }
  await inX((tx) =>
    updateAgent(tx, actor, agentId, { flow, active: true, maxMessages: 20, reentryHours: 12 }),
  );
  await inX((tx) =>
    updateAgent(tx, actor, agentId, { entry: { mode: 'always' }, handoffKeywords: ['atendente'] }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, agentId));
  // linked "a while ago", so messages of the test are after it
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

/** Stores the message like the worker does, then runs the bot's part. */
async function customer(text: string, over: Partial<InboundMessage> = {}, now?: Date) {
  const e = inbound(text, over);
  await ingestInbound(app.db, e);
  const out = await botOnInbound(app.db, { ...e }, now);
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

describe('S1: the bot answers, follows the menu and hands over', () => {
  it('answers a new conversation with one WhatsApp message and owns it (criterion 7)', async () => {
    const { out } = await customer('oi');
    expect(out.sends).toHaveLength(1);
    expect(out.sends[0]?.text).toBe(
      'Olá, Bia!\n\nEscolha:\n1. Idade\n2. Falar com atendente\n3. Fim',
    );
    expect(out.sends[0]?.to).toBe(`${phone}@s.whatsapp.net`);
    expect(out.schedule.idle?.delayMs).toBe(BOT_IDLE_MS);
    const c = await conv();
    expect(c).toMatchObject({ status: 'open', ownerType: 'bot', botHold: false });
    const t = await timeline(c.id);
    const bot = t.filter((m) => m.authorType === 'bot' && m.direction === 'out');
    expect(bot).toHaveLength(1);
    expect(bot[0]).toMatchObject({
      status: 'pending',
      clientMessageId: out.sends[0]?.clientMessageId,
    });
    expect(
      t.some((m) => m.kind === 'event' && (m.payload as { event?: string }).event === 'bot_start'),
    ).toBe(true);
    expect(t.find((m) => m.direction === 'in')?.botTurnAt).not.toBeNull();
  });

  it('a second active run in one conversation fails on uniqueness (PO condition 1)', async () => {
    await customer('oi');
    const c = await conv();
    await expect(
      withSystem(owner.db, (tx) =>
        tx.insert(botRuns).values({
          agencyId: id.agency,
          companyId: id.x,
          conversationId: c.id,
          agentName: 'x',
          flowVersion: 1,
          state: {},
        }),
      ),
    ).rejects.toThrow();
  });

  it('follows an option and hands off with a summary (criteria 8, 9)', async () => {
    await customer('oi');
    const { out } = await customer('2');
    expect(out.sends.map((s) => s.text)).toEqual(['Chamando alguém.']);
    const c = await conv();
    expect(c).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    const t = await timeline(c.id);
    const note = t.find((m) => m.kind === 'note');
    expect(note?.text).toBe('Resumo do bot\nEscolha:: Falar com atendente');
    expect(note?.authorType).toBe('bot');
    const end = t.find((m) => (m.payload as { event?: string }).event === 'bot_end');
    expect(end?.payload).toMatchObject({ agentName: 'Atende', reason: 'handoff' });
    expect((await runs(c.id))[0]).toMatchObject({ endReason: 'handoff' });
  });

  it('repeats the menu on an invalid answer and hands off after the third (criterion 8)', async () => {
    await customer('oi');
    const first = await customer('9');
    expect(first.out.sends[0]?.text.startsWith('Não entendi.')).toBe(true);
    await customer('xx');
    const third = await customer('yy');
    expect(third.out.sends).toEqual([]);
    expect((await runs((await conv()).id))[0]?.endReason).toBe('invalid_answer');
  });

  it('an attendant taking or replying ends the run, with the collected answers (criterion 10)', async () => {
    await customer('oi');
    await customer('1'); // waiting on the age question
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    const after = await conv();
    expect(after).toMatchObject({
      status: 'open',
      ownerType: 'user',
      ownerUserId: id.user,
      botHold: true,
    });
    const t = await timeline(c.id);
    expect(t.find((m) => m.kind === 'note')?.text).toBe('Resumo do bot\nEscolha:: Idade');
    expect((await runs(c.id))[0]?.endReason).toBe('human');
    const { out } = await customer('31');
    expect(out.sends).toEqual([]);
  });

  it('replying on a bot conversation takes it and ends the run (criterion 10)', async () => {
    await customer('oi');
    const c = await conv();
    await inX((tx) =>
      postMessage(tx, c.id, actor, { text: 'Oi, sou a Ana', clientMessageId: randomUUID() }),
    );
    expect((await runs(c.id))[0]?.endReason).toBe('human');
    expect((await conv()).botHold).toBe(true);
  });

  it('resolve clears the hold; release clears it; a reopened conversation can start again (11, 14)', async () => {
    await customer('oi');
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await inX((tx) => releaseConversation(tx, c.id, actor));
    expect((await conv()).botHold).toBe(false);
    await inX((tx) => takeConversation(tx, c.id, actor));
    await inX((tx) => resolveConversation(tx, c.id, actor));
    expect((await conv()).botHold).toBe(false);
  });

  it('a phone message holds the bot and ends an active run (criterion 12)', async () => {
    await customer('oi');
    const e = inbound('respondi do celular', { fromMe: true });
    await ingestInbound(app.db, e);
    const out = await botOnInbound(app.db, e);
    expect(out.sends).toEqual([]);
    const c = await conv();
    expect(c).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    expect((await runs(c.id))[0]?.endReason).toBe('human');
  });

  it('an automatic reply of WhatsApp Business changes nothing for the run (67, criterion 3)', async () => {
    await customer('oi');
    const { out } = await customer('Obrigado pelo contato!', { fromMe: true, automatic: true });
    expect(out.sends).toEqual([]);
    const c = await conv();
    expect(c).toMatchObject({ ownerType: 'bot', botHold: false });
    expect((await runs(c.id))[0]?.endedAt).toBeNull();
    // the flow goes on where it was
    expect((await customer('1')).out.sends).toHaveLength(1);
    const items = await inX((tx) => listMessages(tx, c.id));
    expect(items.items.filter((m) => m.automatic).map((m) => m.text)).toEqual([
      'Obrigado pelo contato!',
    ]);
  });

  it('an automatic reply stored before the bot looks does not keep it out (67, criterion 4)', async () => {
    const e = inbound('oi');
    await ingestInbound(app.db, e);
    const auto = inbound('Obrigado pelo contato!', { fromMe: true, automatic: true });
    await ingestInbound(app.db, auto);
    await botOnInbound(app.db, auto);
    expect((await conv()).botHold).toBe(false);
    expect((await botOnInbound(app.db, e)).sends).toHaveLength(1);
  });

  it('a customer message is never automatic (67, must never)', async () => {
    const { e } = await customer('oi', { automatic: true });
    const c = await conv();
    const m = (await timeline(c.id)).find((x) => x.waMessageId === e.waMessageId);
    expect(m?.payload).not.toHaveProperty('automatic');
  });

  it('a phone message in a waiting conversation keeps the bot out (break H1)', async () => {
    const e = inbound('oi', { fromMe: false });
    await ingestInbound(app.db, e); // stored, bot not called yet
    const phoneMsg = inbound('já te respondo', { fromMe: true });
    await ingestInbound(app.db, phoneMsg);
    await botOnInbound(app.db, phoneMsg);
    expect((await conv()).botHold).toBe(true);
    const { out } = await customer('alô?');
    expect(out.sends).toEqual([]);
  });

  it('a held conversation gets no reply (criterion 13)', async () => {
    await customer('oi');
    await customer('2'); // handoff, held
    const { out } = await customer('oi de novo');
    expect(out.sends).toEqual([]);
  });

  it('no agent, an inactive agent or "Don\'t use bot" -> no reply (criteria 15, 16)', async () => {
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    expect((await customer('oi')).out.sends).toEqual([]);
    await inX((tx) => setNumberBot(tx, actor, id.number, agentId));
    await withSystem(owner.db, (tx) =>
      tx
        .update(waNumbers)
        .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
        .where(eq(waNumbers.id, id.number)),
    );
    await inX((tx) => updateAgent(tx, actor, agentId, { active: false }));
    expect((await customer('oi?')).out.sends).toEqual([]);
    await inX((tx) => updateAgent(tx, actor, agentId, { active: true }));
    const c = await conv();
    await inX((tx) => setContactBotDisabled(tx, actor, c.contactId as string, true));
    expect((await customer('oi??')).out.sends).toEqual([]);
  });

  it('ignores messages older than 10 minutes or from before the link (criterion 17)', async () => {
    const now = new Date();
    const nineMin = Math.floor((now.getTime() - 9 * 60_000) / 1000);
    const elevenMin = Math.floor((now.getTime() - 11 * 60_000) / 1000);
    expect((await customer('velho', { timestamp: elevenMin }, now)).out.sends).toEqual([]);
    phone = `${phone}1`;
    expect((await customer('quase', { timestamp: nineMin }, now)).out.sends).toHaveLength(1);
    phone = `${phone}2`;
    await withSystem(owner.db, (tx) =>
      tx
        .update(waNumbers)
        .set({ botLinkedAt: new Date(now.getTime() - 60_000) })
        .where(eq(waNumbers.id, id.number)),
    );
    const before = Math.floor((now.getTime() - 61_000) / 1000);
    expect((await customer('antes', { timestamp: before }, now)).out.sends).toEqual([]);
  });

  it('a message from the offline batch is never answered (criterion 17)', async () => {
    const e = inbound('oi');
    await ingestInbound(app.db, e);
    expect((await botOnInbound(app.db, { ...e, offline: true })).sends).toEqual([]);
  });

  it('a retry never advances twice and re-queues the same pending message (criterion 19)', async () => {
    const { e, out } = await customer('oi');
    const again = await botOnInbound(app.db, e);
    expect(again.sends.map((s) => s.clientMessageId)).toEqual(
      out.sends.map((s) => s.clientMessageId),
    );
    const c = await conv();
    expect(
      (await timeline(c.id)).filter((m) => m.authorType === 'bot' && m.direction === 'out'),
    ).toHaveLength(1);
    // a later message was processed meanwhile; the retry of the first still does not advance
    const second = await customer('9');
    const retry = await botOnInbound(app.db, e);
    expect(retry.sends.map((s) => s.clientMessageId)).toEqual(
      out.sends.map((s) => s.clientMessageId),
    );
    expect(second.out.sends).toHaveLength(1);
    // once a human owns it, the leftovers fail instead
    await inX((tx) => takeConversation(tx, c.id, actor));
    const late = await botOnInbound(app.db, e);
    expect(late.sends).toEqual([]);
    const failed = (await timeline(c.id)).find(
      (m) => m.clientMessageId === out.sends[0]?.clientMessageId,
    );
    expect(failed).toMatchObject({ status: 'failed', failureReason: 'bot_cancelled' });
  });

  it('a loop hands off after 10 steps (criterion 20) and the message limit hands off (21)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, {
        flow: {
          version: 1,
          start: 'a',
          steps: {
            a: { type: 'message', text: 'A', next: 'b' },
            b: { type: 'message', text: 'B', next: 'a' },
          },
        },
      }),
    );
    const { out } = await customer('oi');
    expect(out.sends).toHaveLength(1);
    expect((await runs((await conv()).id))[0]?.endReason).toBe('loop');
    phone = `${phone}9`;
    await inX((tx) => updateAgent(tx, actor, agentId, { flow: menuFlowWithTag(), maxMessages: 2 }));
    await customer('oi');
    const second = await customer('9');
    expect(second.out.sends).toHaveLength(1);
    const third = await customer('9');
    expect(third.out.sends).toEqual([]);
    expect((await runs((await conv()).id))[0]?.endReason).toBe('limit');
  });

  it('a removed step hands off as flow_changed (criterion 22)', async () => {
    await customer('oi');
    const f = menuFlowWithTag();
    f.start = 'humano';
    delete (f.steps as Record<string, unknown>).menu;
    delete (f.steps as Record<string, unknown>).oi;
    f.steps.idade = {
      type: 'question',
      text: 'Qual a sua idade?',
      save: { to: 'field', key: 'idade' },
    };
    f.steps.tag = { type: 'tag', tagId: id.tag };
    await inX((tx) => updateAgent(tx, actor, agentId, { flow: f }));
    await customer('1');
    expect((await runs((await conv()).id))[0]?.endReason).toBe('flow_changed');
  });

  it('switching off, unlinking, deleting or "Don\'t use bot" end runs at once (criteria 23, 30)', async () => {
    await customer('oi');
    let c = await conv();
    const changed = await inX((tx) => updateAgent(tx, actor, agentId, { active: false }));
    expect(changed.conversations.map((x) => x.conversationId)).toContain(c.id);
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
    await inX((tx) => updateAgent(tx, actor, agentId, { active: true }));

    phone = `${phone}5`;
    await customer('oi');
    c = await conv();
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
    await inX((tx) => setNumberBot(tx, actor, id.number, agentId));
    await withSystem(owner.db, (tx) =>
      tx
        .update(waNumbers)
        .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
        .where(eq(waNumbers.id, id.number)),
    );

    phone = `${phone}6`;
    await customer('oi');
    c = await conv();
    const off = await inX((tx) => setContactBotDisabled(tx, actor, c.contactId as string, true));
    expect(off?.conversations.map((x) => x.conversationId)).toEqual([c.id]);
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
    const audits = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.action, 'contact.bot'), eq(auditLog.targetId, c.contactId as string)),
        ),
    );
    expect(audits).toHaveLength(1);

    phone = `${phone}7`;
    await customer('oi');
    c = await conv();
    await inX((tx) => deleteAgent(tx, actor, agentId));
    agentId = '';
    const [r] = await runs(c.id);
    expect(r).toMatchObject({ endReason: 'agent_off', agentId: null, agentName: 'Atende' });
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none' });
  });

  it('a keyword hands off without running the flow (criterion 24)', async () => {
    await customer('oi');
    const { out } = await customer('quero um ATENDENTE');
    expect(out.sends.map((s) => s.text)).toEqual(['Certo, vou chamar um atendente.']);
    expect((await runs((await conv()).id))[0]?.endReason).toBe('customer_asked');
    phone = `${phone}3`;
    await customer('oi');
    const plural = await customer('atendentes');
    expect(plural.out.sends[0]?.text.startsWith('Não entendi.')).toBe(true);
  });

  it('only 1:1 chats (criterion 43)', async () => {
    const group = inbound('oi', { chatJid: '1203630000@g.us' });
    expect(await ingestInbound(app.db, group)).toBeNull();
    expect((await botOnInbound(app.db, group)).sends).toEqual([]);
  });
});

function menuFlowWithTag(): Flow {
  const flow = structuredClone(menuFlow);
  (flow.steps.tag as { tagId: string }).tagId = id.tag;
  return flow;
}

describe('S2: questions, tags and end', () => {
  it('saves a field, re-asks an invalid one, tags and records the bot in the history (25-27, 29)', async () => {
    await customer('oi');
    await customer('1');
    const bad = await customer('abc');
    expect(bad.out.sends[0]?.text).toBe('Resposta inválida. Qual a sua idade?');
    const ok = await customer('31');
    expect(ok.out.contactId).not.toBeNull();
    const c = await conv();
    const [k] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect(k?.customFields).toEqual({ idade: 31 });
    const tagged = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contactTags)
        .where(eq(contactTags.contactId, c.contactId as string)),
    );
    expect(tagged.map((t) => t.tagId)).toEqual([id.tag]);
    const audits = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.targetId, c.contactId as string)),
    );
    expect(audits.map((a) => [a.action, a.actorName]).sort()).toEqual([
      ['contact.tag_add', 'Bot Atende'],
      ['contact.update', 'Bot Atende'],
    ]);
  });

  it('end with resolver resolves with no summary (criterion 29)', async () => {
    await customer('oi');
    const { out } = await customer('3');
    expect(out.sends.map((s) => s.text)).toEqual(['Tchau.']);
    const c = await conv();
    expect(c).toMatchObject({ status: 'resolved', ownerType: 'none', botHold: false });
    expect((await timeline(c.id)).some((m) => m.kind === 'note')).toBe(false);
  });
});

describe('S3: entry modes and the re-entry window', () => {
  it('off_hours: no bot inside the hours, bot outside (criterion 32)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, {
        entry: {
          mode: 'off_hours',
          timezone: 'UTC',
          hours: {
            '0': ['00:00-24:00'],
            '1': ['00:00-24:00'],
            '2': ['00:00-24:00'],
            '3': ['00:00-24:00'],
            '4': ['00:00-24:00'],
            '5': ['00:00-24:00'],
            '6': ['00:00-24:00'],
          },
        },
      }),
    );
    expect((await customer('oi')).out.sends).toEqual([]);
    phone = `${phone}8`;
    await inX((tx) => updateAgent(tx, actor, agentId, { entry: { mode: 'off_hours', hours: {} } }));
    expect((await customer('oi')).out.sends).toHaveLength(1);
  });

  it('after_minutes schedules a timeout and enters only if nobody answered (criterion 32)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const { out } = await customer('oi');
    expect(out.sends).toEqual([]);
    expect(out.schedule.timeout?.delayMs).toBe(5 * 60_000);
    const c = await conv();
    const ref = {
      agencyId: id.agency,
      companyId: id.x,
      conversationId: c.id,
      messageId: out.schedule.timeout?.messageId ?? '',
    };
    // nobody typed an automatic reply (67-automatic-replies criterion 4)
    await customer('Obrigado pelo contato!', {
      fromMe: true,
      automatic: true,
      timestamp: Math.floor(Date.now() / 1000) + 1,
    });
    const fired = await botOnTimeout(app.db, ref);
    expect(fired.sends).toHaveLength(1);
    expect(await conv()).toMatchObject({ ownerType: 'bot' });
    // a second timeout of the same conversation is a no-op
    expect((await botOnTimeout(app.db, ref)).sends).toEqual([]);
  });

  it('after_minutes: an attendant reply or "Don\'t use bot" before the timeout keeps the bot out (PO condition 3)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const { out } = await customer('oi');
    const c = await conv();
    const ref = {
      agencyId: id.agency,
      companyId: id.x,
      conversationId: c.id,
      messageId: out.schedule.timeout?.messageId ?? '',
    };
    await inX((tx) => setContactBotDisabled(tx, actor, c.contactId as string, true));
    expect((await botOnTimeout(app.db, ref)).sends).toEqual([]);
    await inX((tx) => setContactBotDisabled(tx, actor, c.contactId as string, false));
    await inX((tx) => updateAgent(tx, actor, agentId, { active: false }));
    expect((await botOnTimeout(app.db, ref)).sends).toEqual([]);
    await inX((tx) => updateAgent(tx, actor, agentId, { active: true }));
    const phoneMsg = inbound('respondi', { fromMe: true });
    await ingestInbound(app.db, phoneMsg);
    expect((await botOnTimeout(app.db, ref)).sends).toEqual([]);
  });

  it('no new run within 12 h of a run, nor 2 h of a human message (criterion 40)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, {
        flow: {
          version: 1,
          start: 'f',
          steps: { f: { type: 'end', text: 'Fechado.', resolve: true } },
        },
      }),
    );
    expect((await customer('oi')).out.sends).toHaveLength(1);
    expect((await conv()).status).toBe('resolved');
    expect((await customer('oi?')).out.sends).toEqual([]);
    expect((await customer('alô')).out.sends).toEqual([]);
    // 13 hours later the window is open again
    const later = new Date(Date.now() + 13 * 3600_000);
    const e = inbound('bom dia', { timestamp: Math.floor(later.getTime() / 1000) });
    await ingestInbound(app.db, e);
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await inX((tx) => resolveConversation(tx, c.id, actor));
    const e2 = inbound('bom dia de novo', { timestamp: Math.floor(later.getTime() / 1000) });
    await ingestInbound(app.db, e2);
    expect((await botOnInbound(app.db, e2, later)).sends).toHaveLength(1);
  });

  it('an idle run hands off after 30 minutes; an older turn is a no-op (criterion 41)', async () => {
    const { out } = await customer('oi');
    const idle = out.schedule.idle;
    if (!idle) throw new Error('no idle');
    const ref = { ...idle };
    await customer('9'); // another turn: the first idle job is stale
    expect((await botOnIdle(app.db, ref)).changed).toBeNull();
    const c = await conv();
    const [run] = await runs(c.id);
    await botOnIdle(app.db, { ...ref, turn: run?.turn ?? 0 });
    expect((await runs(c.id))[0]?.endReason).toBe('idle');
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
  });
});

describe('agent configuration (criteria 2-6, 33, 36-38)', () => {
  it('attendants cannot write; invalid flows are refused with problems (4, 5, 37)', async () => {
    await expect(
      inX((tx) => createAgent(tx, agentActor, { companyId: id.x, name: 'x' })),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inX((tx) => updateAgent(tx, agentActor, agentId, { active: false })),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      inX((tx) =>
        updateAgent(tx, actor, agentId, {
          flow: { version: 1, start: 'a', steps: { a: { type: 'message', text: 'x', next: 'z' } } },
        }),
      ),
    ).rejects.toMatchObject({
      status: 422,
      code: 'invalid_flow',
      detail: { problems: [{ stepId: 'a', code: 'missing_step' }] },
    });
    await expect(
      inX((tx) => createAgent(tx, actor, { companyId: id.x, name: '  ' })),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('a number has one flow: choosing another replaces it and ends its runs (54-number-bot 1, 2, 5, 6)', async () => {
    const numberRow = async (n: string) =>
      (await inX((tx) => tx.select().from(waNumbers).where(eq(waNumbers.id, n))))[0];
    const audits = () =>
      withSystem(owner.db, (tx) =>
        tx
          .select()
          .from(auditLog)
          .where(eq(auditLog.action, 'number.bot'))
          .orderBy(auditLog.createdAt),
      );
    const [n3] = await withSystem(owner.db, (tx) =>
      tx
        .insert(waNumbers)
        .values({ agencyId: id.agency, companyId: id.x, label: 'X3' })
        .returning(),
    );
    const third = n3?.id ?? '';
    await inX((tx) => setNumberBot(tx, actor, third, agentId));
    await withSystem(owner.db, (tx) =>
      tx
        .update(waNumbers)
        .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
        .where(eq(waNumbers.id, third)),
    );
    // a run on the flow's other number, which must go on
    const mine = phone;
    phone = `${phone}7`;
    await customer('oi', { numberId: third });
    const elsewhere = await conv();
    phone = mine;
    await customer('oi');
    const c = await conv();
    const { id: other } = await inX((tx) =>
      createAgent(tx, actor, { companyId: id.x, name: 'Outro' }),
    );
    const before = (await audits()).length;
    const was = await numberRow(id.number);

    // the same flow again: nothing written, ended or published
    const same = await inX((tx) => setNumberBot(tx, actor, id.number, agentId));
    expect(same).toMatchObject({ conversations: [], numbers: false });
    expect(await numberRow(id.number)).toEqual(was);
    expect(await audits()).toHaveLength(before);
    expect((await runs(c.id))[0]?.endedAt).toBeNull();

    const moved = await inX((tx) => setNumberBot(tx, actor, id.number, other));
    expect(moved.numbers).toBe(true);
    expect(moved.conversations.map((x) => x.conversationId)).toEqual([c.id]);
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none' });
    const now = await numberRow(id.number);
    expect(now?.botAgentId).toBe(other);
    expect(Date.now() - (now?.botLinkedAt?.getTime() ?? 0)).toBeLessThan(10_000);
    // the old flow keeps its other number, and its run there
    expect((await runs(elsewhere.id)).map((r) => r.endedAt)).toEqual([null]);
    expect((await numberRow(third))?.botAgentId).toBe(agentId);

    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    expect(await numberRow(id.number)).toMatchObject({ botAgentId: null, botLinkedAt: null });
    const label = was?.label;
    expect((await audits()).slice(before).map((a) => a.detail)).toEqual([
      { label, agent: 'Outro', from: 'Atende' },
      { label, agent: null, from: 'Outro' },
    ]);
    await inX((tx) => setNumberBot(tx, actor, third, null));
    await inX((tx) => deleteAgent(tx, actor, other));
  });

  it('choosing a flow never deadlocks with deleting one (54-number-bot)', async () => {
    for (let i = 0; i < 25; i++) {
      phone = `55118${String(10_000_000 + seq * 100 + i)}`;
      const { id: old } = await inX((tx) =>
        createAgent(tx, actor, { companyId: id.x, name: `Velho ${i}` }),
      );
      await inX((tx) => setNumberBot(tx, actor, id.number, old));
      await inX((tx) =>
        updateAgent(tx, actor, old, { flow: structuredClone(menuFlow), active: true }),
      );
      await withSystem(owner.db, (tx) =>
        tx
          .update(waNumbers)
          .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
          .where(eq(waNumbers.id, id.number)),
      );
      await customer('oi');
      const done = await Promise.allSettled([
        inX((tx) => deleteAgent(tx, actor, old)),
        inX((tx) => setNumberBot(tx, actor, id.number, i % 2 ? agentId : null)),
      ]);
      expect(done.filter((r) => r.status === 'rejected')).toEqual([]);
      const [n] = await inX((tx) => tx.select().from(waNumbers).where(eq(waNumbers.id, id.number)));
      expect(n?.botAgentId).toBe(i % 2 ? agentId : null);
      const c = await conv();
      expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
    }
  }, 60_000);

  it('refuses a number of another company and the 21st agent (2, 6)', async () => {
    const [ny] = await withSystem(owner.db, (tx) =>
      tx.insert(waNumbers).values({ agencyId: id.agency, companyId: id.y, label: 'Y' }).returning(),
    );
    await expect(inX((tx) => setNumberBot(tx, actor, ny?.id ?? '', agentId))).rejects.toMatchObject(
      { status: 404, code: 'not_found' },
    );
    const [fy] = await withSystem(owner.db, (tx) =>
      tx
        .insert(botAgents)
        .values({ agencyId: id.agency, companyId: id.y, name: 'De Y', flow: {} })
        .returning(),
    );
    // on the owner connection the flow is visible, so only the company rule refuses it
    await expect(
      withSystem(owner.db, (tx) => setNumberBot(tx, actor, id.number, fy?.id ?? '')),
    ).rejects.toMatchObject({ status: 422, code: 'invalid_agent' });
    await withSystem(owner.db, (tx) => tx.delete(botAgents).where(eq(botAgents.id, fy?.id ?? '')));
    const existing = await inX((tx) => tx.select().from(botAgents));
    for (let i = existing.length; i < 20; i++) {
      await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: `A${i}` }));
    }
    await expect(
      inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'demais' })),
    ).rejects.toMatchObject({ status: 422, code: 'limit_reached' });
  });

  it('another company cannot see the agent (36)', async () => {
    const seen = await withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
      tx.select().from(botRuns).where(isNull(botRuns.endedAt)),
    );
    expect(seen).toEqual([]);
  });

  it('simulate runs the edited flow and writes nothing (33)', async () => {
    const before = await withSystem(owner.db, (tx) => tx.select().from(messages));
    const first = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow: menuFlowWithTag() }),
    );
    expect(first.replies).toEqual(['Olá!\n\nEscolha:\n1. Idade\n2. Falar com atendente\n3. Fim']);
    const second = await inX((tx) =>
      simulate(tx, actor, {
        companyId: id.x,
        flow: menuFlowWithTag(),
        state: first.state,
        text: '2',
      }),
    );
    expect(second).toMatchObject({ replies: ['Chamando alguém.'], ended: { reason: 'handoff' } });
    const after = await withSystem(owner.db, (tx) => tx.select().from(messages));
    expect(after.length).toBe(before.length);
    await expect(
      inX((tx) => simulate(tx, agentActor, { companyId: id.x, flow: menuFlow })),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('joins texts and splits past 4096', () => {
    expect(joinTexts(['a', ' ', 'b'])).toEqual(['a\n\nb']);
    const parts = joinTexts(['x'.repeat(4000), 'y'.repeat(200)]);
    expect(parts).toEqual(['x'.repeat(4000), 'y'.repeat(200)]);
  });
});

describe('12-bot-resolve: the bot after resolve and per conversation', () => {
  /** A conversation an attendant answered and resolved: inside 11-bot's 2 h window. */
  async function answeredAndResolved(bot?: boolean) {
    await ingestInbound(app.db, inbound('oi')); // stored, never shown to the bot
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await inX((tx) =>
      postMessage(tx, c.id, actor, { text: 'Resolvido', clientMessageId: randomUUID() }),
    );
    await inX((tx) => resolveConversation(tx, c.id, actor, bot === undefined ? {} : { bot }));
    return c;
  }

  const events = async (conversationId: string) =>
    (await timeline(conversationId))
      .filter((m) => m.kind === 'event')
      .map((m) => (m.payload as { event: string }).event);

  it('"Yes" opens the windows; no answer keeps 11-bot\'s rule (criteria 2, 3, 11)', async () => {
    const c = await answeredAndResolved(true);
    expect(await conv()).toMatchObject({ botOff: false, status: 'resolved' });
    expect((await conv()).botSince).not.toBeNull();
    expect(await events(c.id)).toContain('bot_on');
    expect((await customer('voltei')).out.sends).toHaveLength(1);

    seq += 1;
    phone = `55119${String(10_000_000 + seq)}`;
    const plain = await answeredAndResolved();
    expect((await conv()).botSince).toBeNull();
    expect((await customer('voltei')).out.sends).toEqual([]);
    expect(await events(plain.id)).not.toContain('bot_on');
  });

  it('"Yes" on a bot-owned conversation is not blocked by the run it ended (break H3)', async () => {
    await customer('oi');
    const c = await conv();
    expect(c.ownerType).toBe('bot');
    await inX((tx) => resolveConversation(tx, c.id, actor, { bot: true }));
    expect((await runs(c.id))[0]?.endReason).toBe('human');
    expect((await customer('oi de novo')).out.sends).toHaveLength(1);
  });

  it('a phone message after "Yes" closes the 2 h window again (PO condition 2)', async () => {
    await answeredAndResolved(true);
    // WhatsApp timestamps are whole seconds: the same second as the resolve still counts (review F1)
    const ph = inbound('já te respondo', { fromMe: true });
    await ingestInbound(app.db, ph);
    await botOnInbound(app.db, ph);
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    await inX((tx) => resolveConversation(tx, c.id, actor));
    expect((await customer('oi?')).out.sends).toEqual([]);
  });

  it('"No" keeps the bot off, also after the windows pass (criterion 4)', async () => {
    const c = await answeredAndResolved(false);
    expect(await conv()).toMatchObject({ botOff: true });
    expect(await events(c.id)).toContain('bot_off');
    const later = new Date(Date.now() + 13 * 3600_000);
    const e = inbound('oi', { timestamp: Math.floor(later.getTime() / 1000) });
    await ingestInbound(app.db, e);
    expect((await botOnInbound(app.db, e, later)).sends).toEqual([]);
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none' });
    expect(await runs(c.id)).toEqual([]);
  });

  it('switching off ends the run; switching on lets the bot back (criteria 7, 12, break H1)', async () => {
    await customer('oi');
    const c = await conv();
    const off = await inX((tx) => setConversationBot(tx, c.id, agentActor, false));
    expect(off.changed).toBe(true);
    expect((await runs(c.id))[0]?.endReason).toBe('conversation_off');
    expect(await conv()).toMatchObject({ status: 'waiting', ownerType: 'none', botOff: true });
    expect((await customer('alô')).out.sends).toEqual([]);
    expect((await inX((tx) => setConversationBot(tx, c.id, agentActor, false))).changed).toBe(
      false,
    );
    await inX((tx) => setConversationBot(tx, c.id, agentActor, true));
    expect(await conv()).toMatchObject({ botOff: false, botHold: false });
    expect((await customer('oi')).out.sends).toHaveLength(1);
    expect(await events(c.id)).toEqual(expect.arrayContaining(['bot_off', 'bot_on']));
  });

  it('a retry after a switch-off cancels the pending bot texts (criterion 7a)', async () => {
    const { e } = await customer('oi');
    const c = await conv();
    await inX((tx) => setConversationBot(tx, c.id, actor, false));
    expect((await botOnInbound(app.db, e)).sends).toEqual([]);
    const bot = (await timeline(c.id)).filter(
      (m) => m.authorType === 'bot' && m.direction === 'out',
    );
    expect(bot.map((m) => [m.status, m.failureReason])).toEqual([['failed', 'bot_cancelled']]);
  });

  it('a bot.timeout that fires after a switch-off starts nothing (criterion 6)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const { out } = await customer('oi');
    const timeout = out.schedule.timeout;
    if (!timeout) throw new Error('no timeout');
    const c = await conv();
    await inX((tx) => setConversationBot(tx, c.id, actor, false));
    const fired = await botOnTimeout(app.db, timeout, new Date(Date.now() + 6 * 60_000));
    expect(fired.sends).toEqual([]);
  });

  it('a conversation the user cannot see answers 404 (criterion 8)', async () => {
    await customer('oi');
    const c = await conv();
    const stranger: Actor = { id: id.user, name: 'Ana', roleIn: () => null };
    await expect(
      withTenant(app.db, { agencyId: id.agency, companyIds: [id.y] }, (tx) =>
        setConversationBot(tx, c.id, stranger, false),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect((await conv()).botOff).toBe(false);
  });

  it("tells the chat whether a bot can answer, and keeps each user's choice (criteria 1, 5, 12a)", async () => {
    await customer('oi');
    const c = await conv();
    expect(await inX((tx) => conversationBot(tx, c.id))).toEqual({
      available: true,
      off: false,
      agentName: 'Atende',
      contactDisabled: false,
    });
    await inX((tx) => updateAgent(tx, actor, agentId, { active: false }));
    expect((await inX((tx) => conversationBot(tx, c.id))).available).toBe(false);
    expect(await getBotOnResolvePreference(app.db, id.user)).toBe('ask');
    await setBotOnResolvePreference(app.db, id.user, 'on');
    expect(await getBotOnResolvePreference(app.db, id.user)).toBe('on');
    await setBotOnResolvePreference(app.db, id.user, 'ask');
  });
});

describe('33-bot-fixes-reports S1: review fixes in the engine', () => {
  const ended = (t: Awaited<ReturnType<typeof timeline>>) =>
    t.filter((m) => m.kind === 'event' && (m.payload as { event?: string }).event === 'bot_end');
  const notes = (t: Awaited<ReturnType<typeof timeline>>) =>
    t.filter((m) => m.kind === 'note' && m.text?.startsWith('Resumo do bot'));

  it('a first message asking for a person gets the handoff answer, no flow step (criterion 1)', async () => {
    const { out } = await customer('quero falar com um atendente');
    expect(out.sends.map((s) => s.text)).toEqual(['Certo, vou chamar um atendente.']);
    const c = await conv();
    expect(c).toMatchObject({ status: 'waiting', ownerType: 'none', botHold: true });
    const [run] = await runs(c.id);
    expect(run).toMatchObject({ endReason: 'customer_asked', messagesSent: 1 });
    const t = await timeline(c.id);
    expect(notes(t)).toHaveLength(1);
    expect(ended(t)).toHaveLength(1);
    // held: the next message starts nothing
    expect((await customer('oi')).out.sends).toEqual([]);
    phone = `${phone}1`;
    expect((await customer('Atendente!')).out.sends.map((s) => s.text)).toEqual([
      'Certo, vou chamar um atendente.',
    ]);
    phone = `${phone}2`;
    expect((await customer('oi')).out.sends[0]?.text.startsWith('Olá, Bia!')).toBe(true);
  });

  it('after_minutes: a later message asking for a person is answered once at the timeout (criterion 2)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const first = await customer('oi');
    await customer('quero um atendente');
    const c = await conv();
    const ref = {
      agencyId: id.agency,
      companyId: id.x,
      conversationId: c.id,
      messageId: first.out.schedule.timeout?.messageId ?? '',
    };
    const fired = await botOnTimeout(app.db, ref);
    expect(fired.sends.map((s) => s.text)).toEqual(['Certo, vou chamar um atendente.']);
    expect((await runs(c.id))[0]?.endReason).toBe('customer_asked');
    // the second scheduled timeout (of the second message) sends nothing (Must never, PO)
    expect((await botOnTimeout(app.db, ref)).sends).toEqual([]);
    expect(await runs(c.id)).toHaveLength(1);
  });

  it('after_minutes: a request for a person followed by another message is still a handoff (review F1)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    const first = await customer('quero falar com um atendente');
    await customer('oi');
    const c = await conv();
    const fired = await botOnTimeout(app.db, {
      agencyId: id.agency,
      companyId: id.x,
      conversationId: c.id,
      messageId: first.out.schedule.timeout?.messageId ?? '',
    });
    expect(fired.sends.map((s) => s.text)).toEqual(['Certo, vou chamar um atendente.']);
    expect((await runs(c.id))[0]?.endReason).toBe('customer_asked');
    expect(await conv()).toMatchObject({ status: 'waiting', botHold: true });
  });

  it('a turn that uses the last allowed message ends the run as limit at once (criterion 5)', async () => {
    await inX((tx) => updateAgent(tx, actor, agentId, { maxMessages: 2 }));
    await customer('oi');
    const second = await customer('9');
    expect(second.out.sends).toHaveLength(1);
    const c = await conv();
    expect((await runs(c.id))[0]).toMatchObject({ endReason: 'limit', messagesSent: 2 });
    expect(c).toMatchObject({ status: 'waiting', botHold: true });
    // a turn that ends the flow at the limit keeps its own reason
    phone = `${phone}5`;
    await customer('oi');
    await customer('3');
    const r = (await runs((await conv()).id))[0];
    expect(r).toMatchObject({ endReason: 'end', messagesSent: 2 });
  });

  it('capTurn cuts past the limit and ends at it (criteria 5, 6)', () => {
    expect(capTurn(0, ['a'], 3, undefined)).toEqual({ texts: ['a'], limit: false });
    expect(capTurn(2, ['a'], 3, undefined)).toEqual({ texts: ['a'], limit: true });
    expect(capTurn(2, ['a'], 3, 'end')).toEqual({ texts: ['a'], limit: false });
    expect(capTurn(2, ['a', 'b'], 3, 'end')).toEqual({ texts: ['a'], limit: true });
  });

  it('"Test" ends at the limit on the same turn (criterion 6)', async () => {
    const flow = menuFlowWithTag();
    const first = await inX((tx) => simulate(tx, actor, { companyId: id.x, flow, maxMessages: 2 }));
    expect(first.ended).toBeUndefined();
    const second = await inX((tx) =>
      simulate(tx, actor, { companyId: id.x, flow, maxMessages: 2, state: first.state, text: '9' }),
    );
    expect(second.ended).toEqual({ reason: 'limit' });
  });

  it('endRun on a run already ended writes nothing and says false (criterion 7)', async () => {
    await customer('oi');
    const c = await conv();
    const [run] = await runs(c.id);
    if (!run) throw new Error('no run');
    expect(await inX(async (tx) => endRun(tx, c, run, 'human'))).toBe(true);
    expect(await inX(async (tx) => endRun(tx, c, run, 'agent_off'))).toBe(false);
    const t = await timeline(c.id);
    expect(ended(t)).toHaveLength(1);
    expect(notes(t)).toHaveLength(1);
    expect((await runs(c.id))[0]?.endReason).toBe('human');
  });

  it('endRunsWhere skips a run another transaction ended before the lock (criterion 8)', async () => {
    await customer('oi');
    const c = await conv();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let locked: () => void = () => {};
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    // transaction 1 holds the conversation and ends the run, then waits
    const first = inX(async (tx) => {
      const lc = await lockConversation(tx, c.id);
      const run = await activeRun(tx, c.id);
      if (!lc || !run) throw new Error('no run');
      await endRun(tx, lc, run, 'human');
      locked();
      await gate;
    });
    await isLocked;
    // transaction 2 selects the (still active for it) run and waits on the lock
    const second = inX((tx) => endRunsWhere(tx, { contactId: c.contactId as string }));
    await new Promise((r) => setTimeout(r, 300));
    release();
    await first;
    expect(await second).toEqual([]);
    const t = await timeline(c.id);
    expect(ended(t)).toHaveLength(1);
    expect(notes(t)).toHaveLength(1);
  });

  it('no bot_turn_at on a number with no agent and no run (criterion 9)', async () => {
    await customer('oi', { numberId: id.number2 });
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(messages)
        .where(and(eq(messages.waNumberId, id.number2), eq(messages.direction, 'in'))),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((m) => m.botTurnAt === null)).toBe(true);
    // a run still active after the agent was unlinked behind its back: stamped, ended agent_off
    phone = `${phone}7`;
    await customer('oi');
    const c = await conv();
    await withSystem(owner.db, (tx) =>
      tx.update(waNumbers).set({ botAgentId: null }).where(eq(waNumbers.id, id.number)),
    );
    const { e } = await customer('1');
    const [m] = await withSystem(owner.db, (tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, e.waMessageId)),
    );
    expect(m?.botTurnAt).not.toBeNull();
    expect((await runs(c.id))[0]?.endReason).toBe('agent_off');
  });
});

describe('33-bot-fixes-reports S2: per-agent re-entry window', () => {
  const endFlow: Flow = {
    version: 1,
    start: 'f',
    steps: { f: { type: 'end', text: 'Fechado.', resolve: true } },
  };
  const at = (ms: number) => new Date(Date.now() + ms);
  async function later(text: string, when: Date) {
    const e = inbound(text, { timestamp: Math.floor(when.getTime() / 1000) });
    await ingestInbound(app.db, e);
    return botOnInbound(app.db, e, when);
  }

  it('every agent starts with 12 hours (criterion 11)', async () => {
    // every agent other tests created and never set: the column default
    const others = await withSystem(owner.db, (tx) => tx.select().from(botAgents));
    const untouched = others.filter((a) => a.id !== agentId);
    expect(untouched.length).toBeGreaterThan(0);
    expect(untouched.every((a) => a.reentryHours === 12)).toBe(true);
  });

  it("the agent's hours decide when a run may start again (criterion 10)", async () => {
    await inX((tx) => updateAgent(tx, actor, agentId, { flow: endFlow, reentryHours: 3 }));
    expect((await customer('oi')).out.sends).toHaveLength(1);
    expect((await later('oi de novo', at(2 * 3600_000 + 59 * 60_000))).sends).toEqual([]);
    expect((await later('e agora', at(3 * 3600_000 + 60_000))).sends).toHaveLength(1);
  });

  it('at most 3 runs a day per conversation, whatever the hours (criterion 10a)', async () => {
    await inX((tx) => updateAgent(tx, actor, agentId, { flow: endFlow, reentryHours: 1 }));
    expect((await customer('oi')).out.sends).toHaveLength(1);
    expect((await later('2', at(61 * 60_000))).sends).toHaveLength(1);
    expect((await later('3', at(122 * 60_000))).sends).toHaveLength(1);
    expect((await later('4', at(183 * 60_000))).sends).toEqual([]);
    // an attendant switching the bot on opens a new count (bot_since)
    const c = await conv();
    await inX((tx) => setConversationBot(tx, c.id, actor, true));
    expect((await later('5', at(244 * 60_000))).sends).toHaveLength(1);
  });

  it('refuses hours outside 1..168 and audits the change (criterion 12)', async () => {
    for (const bad of [0, 169, 1.5]) {
      await expect(
        inX((tx) => updateAgent(tx, actor, agentId, { reentryHours: bad })),
      ).rejects.toMatchObject({ status: 422, code: 'invalid_reentry' });
    }
    await inX((tx) => updateAgent(tx, actor, agentId, { reentryHours: 24 }));
    expect((await inX((tx) => getAgent(tx, actor, agentId))).reentryHours).toBe(24);
    const rows = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.action, 'bot_agent.update'), eq(auditLog.targetId, agentId))),
    );
    expect(
      rows.some((r) => ((r.detail as { fields?: string[] }).fields ?? []).includes('reentryHours')),
    ).toBe(true);
  });
});

describe('special messages (62-special-messages criterion 5)', () => {
  it('a message only the phone shows starts no bot turn', async () => {
    const { e, out } = await customer('', {
      kind: 'other',
      text: undefined,
      special: { type: 'phone_only' },
    });
    expect(out).toMatchObject({ sends: [], changed: null });
    const [m] = await withSystem(owner.db, (tx) =>
      tx.select().from(messages).where(eq(messages.waMessageId, e.waMessageId)),
    );
    expect(m?.botTurnAt).toBeNull();
  });
});
