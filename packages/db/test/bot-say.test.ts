import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activeRun, BOT_IDLE_MS, botOnInbound, endRunsWhere } from '../src/bot.js';
import { createAgent, getAgent, setNumberBot, updateAgent } from '../src/bot-agents.js';
import {
  type BotSayPlan,
  botSayStep,
  planSays,
  SAY_OVERDUE_MS,
  typingMoments,
  typingMs,
  validReplyDelay,
} from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import {
  type Actor,
  type InboundMessage,
  ingestInbound,
  listMessages,
  setConversationBot,
  takeConversation,
} from '../src/inbox.js';
import {
  agencies,
  auditLog,
  botRuns,
  companies,
  contacts,
  conversations,
  messages,
  users,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 43-bot-typing (AD-059): "Simulate an attendant" plans each bot message with a wait and a typing
// time; `bot.say` steps re-check the conversation before "typing" and before the send.

describe('planSays and friends (criteria 2, 4)', () => {
  it('typing time is 50 ms per character within 1.5..15 s', () => {
    expect(typingMs('x'.repeat(40))).toBe(2_000);
    expect(typingMs('x'.repeat(1000))).toBe(15_000);
    expect(typingMs('x'.repeat(10))).toBe(1_500);
  });

  it('the first message waits the range from the customer message, the next follow closely', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const [a, b] = planSays(
      ['x'.repeat(40), 'y'.repeat(100)],
      { minSeconds: 10, maxSeconds: 10 },
      {
        now,
      },
      () => 0,
    );
    expect(a?.dueAt.toISOString()).toBe('2026-12-21T12:00:10.000Z');
    expect(a?.typingAt.toISOString()).toBe('2026-12-21T12:00:08.000Z');
    // 1 s gap (rand 0) + 5 s typing
    expect(b?.dueAt.toISOString()).toBe('2026-12-21T12:00:16.000Z');
    expect(b?.typingAt.toISOString()).toBe('2026-12-21T12:00:11.000Z');
  });

  it('counts the wait from the customer message, never shorter than the typing from now', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const start = new Date('2026-12-21T11:59:55Z');
    const [a] = planSays(['x'.repeat(40)], { minSeconds: 10, maxSeconds: 10 }, { now, start });
    expect(a?.dueAt.toISOString()).toBe('2026-12-21T12:00:05.000Z');
    const [late] = planSays(['x'.repeat(200)], { minSeconds: 1, maxSeconds: 1 }, { now, start });
    // 10 s typing from now
    expect(late?.dueAt.toISOString()).toBe('2026-12-21T12:00:10.000Z');
  });

  it('goes after a message still planned (criterion 6)', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const after = new Date('2026-12-21T12:01:00Z');
    const [a] = planSays(['x'], { minSeconds: 3, maxSeconds: 3 }, { now, after });
    expect(a?.dueAt.toISOString()).toBe('2026-12-21T12:01:04.000Z');
  });

  it('never goes before the opening wait of a run (109)', () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const notBefore = new Date('2026-12-21T12:00:05Z');
    const [a] = planSays(['oi'], { minSeconds: 1, maxSeconds: 1 }, { now, notBefore });
    expect(a?.dueAt).toEqual(notBefore);
    expect(a?.typingAt.toISOString()).toBe('2026-12-21T12:00:03.500Z');
  });

  it('a random wait stays inside the range', () => {
    const now = new Date();
    for (const r of [0, 0.3, 0.999, 1]) {
      const [a] = planSays(['oi'], { minSeconds: 5, maxSeconds: 20 }, { now }, () => r);
      const wait = (a?.dueAt.getTime() ?? 0) - now.getTime();
      expect(wait).toBeGreaterThanOrEqual(5_000);
      expect(wait).toBeLessThanOrEqual(20_000);
    }
  });

  it('refreshes typing every 8 s while more than 10 s remain', () => {
    const t = new Date('2026-12-21T12:00:00Z');
    expect(typingMoments({ typingAt: t, dueAt: new Date(t.getTime() + 5_000) })).toHaveLength(1);
    expect(typingMoments({ typingAt: t, dueAt: new Date(t.getTime() + 15_000) })).toHaveLength(2);
  });

  it('validates the settings', () => {
    expect(validReplyDelay(5, 5)).toBe(true);
    expect(validReplyDelay(1, 120)).toBe(true);
    expect(validReplyDelay(0, 10)).toBe(false);
    expect(validReplyDelay(30, 10)).toBe(false);
    expect(validReplyDelay(1, 121)).toBe(false);
    expect(validReplyDelay(1.5, 10)).toBe(false);
  });
});

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const id = { agency: '', x: '', number: '', user: '' };
let actor: Actor;
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(companies).values({ agencyId: a.id, name: 'X' }).returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    if (!x || !u) throw new Error('seed');
    const [n] = await tx
      .insert(waNumbers)
      .values({ agencyId: a.id, companyId: x.id, label: 'Loja' })
      .returning();
    Object.assign(id, { agency: a.id, x: x.id, number: n?.id, user: u.id });
  });
  actor = { id: id.user, name: 'Ana', roleIn: (c) => (c === id.x ? 'admin' : null) };
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const flow: Flow = {
  version: 1,
  start: 'oi',
  steps: {
    oi: { type: 'message', text: 'Olá!', next: 'nome' },
    nome: {
      type: 'question',
      text: 'Qual o seu nome?',
      save: { to: 'name' },
      next: 'menu',
    },
    menu: {
      type: 'menu',
      text: 'Escolha:',
      options: [
        { label: 'Fim', next: 'fim' },
        { label: 'Atendente', next: 'humano' },
      ],
    },
    humano: { type: 'handoff', text: 'Chamando alguém.' },
    fim: { type: 'end', text: 'Tchau.', resolve: true },
  },
};

let agentId = '';
let seq = 0;
let phone = '';

beforeEach(async () => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
  if (!agentId) {
    agentId = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Atende' }))).id;
  }
  await inX((tx) =>
    updateAgent(tx, actor, agentId, {
      flow,
      active: true,
      maxMessages: 20,
      entry: { mode: 'always' },
      handoffKeywords: ['atendente'],
      simulate: { on: true, minSeconds: 5, maxSeconds: 5 },
    }),
  );
  await inX((tx) => setNumberBot(tx, actor, id.number, agentId));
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

/** A customer message old enough for the bot's first message to go at once (109). */
const secondsAgo = (s: number) => ({ timestamp: Math.floor(Date.now() / 1000) - s });

async function customer(text: string, over: Partial<InboundMessage> = {}) {
  const e = inbound(text, over);
  await ingestInbound(app.db, e);
  return { e, out: await botOnInbound(app.db, { ...e }) };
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

async function botMessages(conversationId: string) {
  return withSystem(owner.db, (tx) =>
    tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.authorType, 'bot')))
      .orderBy(asc(messages.createdAt), asc(messages.id)),
  );
}

const planned = (rows: Awaited<ReturnType<typeof botMessages>>) =>
  rows.filter((m) => m.direction === 'out' && m.status === 'pending');
const planOf = (m: { payload: unknown }) => (m.payload as { botSay?: BotSayPlan }).botSay;
const say = (c: { id: string }, messageId: string, step: 'typing' | 'send') => ({
  agencyId: id.agency,
  companyId: id.x,
  conversationId: c.id,
  messageId,
  step,
});

describe('S1: planned replies (criteria 1-8)', () => {
  it('stores and returns the settings, audits them, refuses bad values (criterion 2)', async () => {
    const a = await inX((tx) => getAgent(tx, actor, agentId));
    expect(a.simulate).toEqual({ on: true, minSeconds: 5, maxSeconds: 5 });
    for (const bad of [
      { on: true, minSeconds: 0, maxSeconds: 5 },
      { on: true, minSeconds: 30, maxSeconds: 10 },
      { on: true, minSeconds: 1, maxSeconds: 121 },
    ]) {
      await expect(
        inX((tx) => updateAgent(tx, actor, agentId, { simulate: bad })),
      ).rejects.toMatchObject({ status: 422, code: 'invalid_reply_delay' });
    }
    expect((await inX((tx) => getAgent(tx, actor, agentId))).simulate.minSeconds).toBe(5);
    const rows = await withSystem(owner.db, (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.action, 'bot_agent.update')),
    );
    expect(
      rows.some((r) => ((r.detail as { fields?: string[] }).fields ?? []).includes('simulate')),
    ).toBe(true);
  });

  it('with the switch off, the turn is one message sent at once (criterion 1)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { simulate: { on: false, minSeconds: 5, maxSeconds: 5 } }),
    );
    const { out } = await customer('oi', secondsAgo(6));
    expect(out.sends).toHaveLength(1);
    expect(out.sends[0]?.say).toBeUndefined();
    expect(out.sends[0]?.text).toBe('Olá!\n\nQual o seu nome?');
  });

  it('the first message of a run leaves 5 s after the customer, behind the greeting (109)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { simulate: { on: false, minSeconds: 5, maxSeconds: 5 } }),
    );
    const { e, out } = await customer('oi');
    // one message, as without the simulation, with no "typing" before it
    expect(out.sends.map((s) => s.text)).toEqual(['Olá!\n\nQual o seu nome?']);
    const plan = out.sends[0]?.say;
    expect(Date.parse(plan?.dueAt ?? '')).toBe((e.timestamp + 5) * 1000);
    expect(plan?.typingAt).toBe(plan?.dueAt);
    const c = await conv();
    expect(c).toMatchObject({ status: 'open', ownerType: 'bot' });
    const id = plan?.messageId ?? '';
    const due = new Date(plan?.dueAt ?? '');
    expect((await botSayStep(app.db, say(c, id, 'typing'), due)).kind).toBe('none');

    // the greeting comes a second later: the chat shows it before the bot's message too
    const greeting = { fromMe: true, automatic: true, timestamp: e.timestamp + 2 } as const;
    expect((await customer('Obrigado pelo contato!', greeting)).out.changed).toBeTruthy();
    const { items } = await inX((tx) => listMessages(tx, c.id));
    expect(items.flatMap((m) => (m.direction === 'internal' ? [] : [m.text]))).toEqual([
      'oi',
      'Obrigado pelo contato!',
      'Olá!\n\nQual o seu nome?',
    ]);
    const sent = await botSayStep(app.db, say(c, id, 'send'), due);
    expect(sent.kind === 'send' && sent.read?.keys.map((k) => k.waMessageId)).toEqual([
      e.waMessageId,
    ]);

    // from the second message on it answers at once
    const next = await customer('Bia');
    expect(next.out.sends[0]?.text).toContain('Escolha:');
    expect(next.out.sends[0]?.say).toBeUndefined();
  });

  it('in the opening wait the customer answers no step, and a person keeps the bot out (109)', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { simulate: { on: false, minSeconds: 5, maxSeconds: 5 } }),
    );
    const { out } = await customer('oi');
    // the customer has not seen the question yet: this answers no step
    expect((await customer('quero saber o preço')).out.sends).toEqual([]);
    // nor does a greeting move the bot's message behind words it does not answer
    const soon = Math.floor(Date.now() / 1000);
    await customer('E a entrega?', { timestamp: soon + 1 });
    const greeting = { fromMe: true, automatic: true, timestamp: soon + 2 } as const;
    expect((await customer('Obrigado pelo contato!', greeting)).out.changed).toBeNull();
    await customer('Oi, sou a dona', { fromMe: true });
    const c = await conv();
    const step = await botSayStep(app.db, say(c, out.sends[0]?.say?.messageId ?? '', 'send'));
    expect(step.kind).toBe('none');
    expect((await botMessages(c.id)).map((m) => m.failureReason)).toContain('bot_cancelled');
  });

  it('plans one message per text, counted as one turn, timers after the plan (criteria 3, 3a, 4, 5a)', async () => {
    const before = Date.now();
    const { out } = await customer('oi');
    expect(out.sends.map((s) => s.text)).toEqual(['Olá!', 'Qual o seu nome?']);
    const [a, b] = out.sends;
    expect(a?.say && b?.say).toBeTruthy();
    const dueA = Date.parse(a?.say?.dueAt ?? '');
    const dueB = Date.parse(b?.say?.dueAt ?? '');
    expect(dueA - before).toBeGreaterThanOrEqual(4_000);
    expect(dueA - before).toBeLessThanOrEqual(6_000);
    expect(dueB).toBeGreaterThan(dueA);
    expect(Date.parse(a?.say?.typingAt ?? '')).toBe(dueA - 1_500);
    expect(out.schedule.idle?.delayMs).toBeGreaterThan(BOT_IDLE_MS);
    const c = await conv();
    const rows = planned(await botMessages(c.id));
    expect(rows).toHaveLength(2);
    expect(planOf(rows[0] as { payload: unknown })?.turnId).toBe(
      planOf(rows[1] as { payload: unknown })?.turnId,
    );
    const [run] = await withSystem(owner.db, (tx) =>
      tx.select().from(botRuns).where(eq(botRuns.conversationId, c.id)),
    );
    expect(run?.messagesSent).toBe(1);
    // the timeline shows the plan (criterion 14)
    const page = await inX((tx) => listMessages(tx, c.id));
    const shown = page.items.filter((m) => m.botSay);
    expect(shown).toHaveLength(2);
  });

  it('a message during the wait answers no flow step (criterion 6a)', async () => {
    await customer('oi');
    const c = await conv();
    const { out } = await customer('tem alguém aí?');
    expect(out.sends).toHaveLength(0);
    // 56-bot-reevaluate: the run moves to the question only when it was sent; until then the
    // turn's step change waits in `pending`
    const run = await withSystem(owner.db, (tx) => activeRun(tx, c.id));
    const state = run?.state as { stepId?: string | null; pending?: { next: { stepId: string } } };
    expect(state.stepId ?? null).toBeNull();
    expect(state.pending?.next.stepId).toBe('nome');
    const [contact] = await withSystem(owner.db, (tx) =>
      tx
        .select()
        .from(contacts)
        .where(eq(contacts.id, c.contactId as string)),
    );
    expect(contact?.name).not.toBe('tem alguém aí?');
  });

  it('a handoff keyword during the wait cancels the plan and plans the handoff text (criterion 6c)', async () => {
    await customer('oi');
    const c = await conv();
    const { out } = await customer('quero um atendente');
    expect(out.sends).toHaveLength(1);
    expect(out.sends[0]?.say).toBeTruthy();
    const rows = await botMessages(c.id);
    expect(rows.filter((m) => m.failureReason === 'bot_cancelled')).toHaveLength(2);
    expect(planned(rows)).toHaveLength(1);
  });

  it('typing then send pass the guard; a queued message is never acted on again (criteria 7, 8, 12)', async () => {
    await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    const typing = await botSayStep(app.db, say(c, m.id, 'typing'));
    expect(typing).toMatchObject({
      kind: 'presence',
      presence: { numberId: id.number, to: `${phone}@s.whatsapp.net` },
    });
    const send = await botSayStep(app.db, say(c, m.id, 'send'));
    expect(send).toMatchObject({ kind: 'send', send: { clientMessageId: m.clientMessageId } });
    // a retry before the mark gives the same message (deduped by its client id)
    // 56-bot-reevaluate break H2: the send step claims the message under the lock; a retry
    // re-queues the same send (deduped by its client id), with no second commit
    const again = await botSayStep(app.db, say(c, m.id, 'send'));
    expect(again).toMatchObject({ kind: 'send', send: { clientMessageId: m.clientMessageId } });
    expect(again.kind === 'send' && again.outcome?.changed).toBeFalsy();
    expect((await botSayStep(app.db, say(c, m.id, 'typing'))).kind).toBe('none');
  });

  it('the bot reads the customer before typing, once; without the switch, before its reply (AD-074)', async () => {
    const { e } = await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    const typing = await botSayStep(app.db, say(c, m.id, 'typing'));
    expect(typing.kind === 'presence' && typing.read?.keys).toEqual([
      { chatJid: `${phone}@s.whatsapp.net`, waMessageId: e.waMessageId },
    ]);
    // already read: the send step has none left
    const send = await botSayStep(app.db, say(c, m.id, 'send'));
    expect(send.kind === 'send' && send.read).toBeNull();
    await inX((tx) =>
      updateAgent(tx, actor, agentId, { simulate: { on: false, minSeconds: 5, maxSeconds: 5 } }),
    );
    // a message the planned turn ignores is not shown as read (criterion 6a)
    const late = await customer('ainda aí?');
    const left = await botSayStep(app.db, say(c, m.id, 'send'));
    expect(left.kind === 'send' && left.read).toBeFalsy();
    expect(late.e.waMessageId).toBeTruthy();
    phone = `55119${String(30_000_000 + seq)}`;
    const second = await customer('oi', secondsAgo(6));
    expect(second.out.read?.keys.map((k) => k.waMessageId)).toEqual([second.e.waMessageId]);
  });

  it('a planned handoff text still reads the customer who asked for it (AD-074 review)', async () => {
    await customer('oi');
    const c = await conv();
    for (const m of planned(await botMessages(c.id))) {
      await botSayStep(app.db, say(c, m.id, 'typing'));
      await botSayStep(app.db, say(c, m.id, 'send'));
    }
    const { e } = await customer('atendente');
    const h = planned(await botMessages(c.id)).find((m) => !planOf(m)?.queued);
    if (!h) throw new Error('no handoff text');
    const typing = await botSayStep(app.db, say(c, h.id, 'typing'));
    expect(typing.kind === 'presence' && typing.read?.keys.map((k) => k.waMessageId)).toEqual([
      e.waMessageId,
    ]);
  });

  it('a retried inbound job re-plans the same messages, never sends them at once (criterion 12)', async () => {
    const { e, out } = await customer('oi');
    const again = await botOnInbound(app.db, { ...e });
    expect(again.sends.map((s) => s.clientMessageId)).toEqual(
      out.sends.map((s) => s.clientMessageId),
    );
    expect(again.sends.every((s) => s.say)).toBe(true);
  });

  it('a new turn goes after the planned messages of the conversation (criterion 6)', async () => {
    const { out } = await customer('oi');
    const c = await conv();
    // the send steps queue them and commit the turn (56-bot-reevaluate criterion 2)
    for (const s of out.sends) {
      await botSayStep(app.db, say(c, s.say?.messageId as string, 'send'));
    }
    // the first two are queued now: the answer plans from the customer message
    const next = await customer('Bia');
    expect(next.out.sends.length).toBeGreaterThan(0);
    // a third turn while the second is planned waits behind it
    const lastDue = Date.parse(next.out.sends.at(-1)?.say?.dueAt ?? '');
    const run = await withSystem(owner.db, (tx) => activeRun(tx, c.id));
    expect(run).not.toBeNull();
    expect(lastDue).toBeGreaterThan(Date.now());
  });
});

describe('S2: a person or a switch stops a planned reply (criteria 9-12a)', () => {
  it('assuming the conversation cancels the plan at once (criterion 9)', async () => {
    await customer('oi');
    const c = await conv();
    await inX((tx) => takeConversation(tx, c.id, actor));
    const rows = await botMessages(c.id);
    expect(planned(rows)).toHaveLength(0);
    expect(rows.filter((m) => m.failureReason === 'bot_cancelled')).toHaveLength(2);
  });

  it('a handoff farewell still planned is cancelled when a person assumes later (criterion 9)', async () => {
    await customer('oi');
    await customer('atendente');
    const c = await conv();
    expect(await withSystem(owner.db, (tx) => activeRun(tx, c.id))).toBeNull();
    expect(planned(await botMessages(c.id))).toHaveLength(1);
    await inX((tx) => takeConversation(tx, c.id, actor));
    expect(planned(await botMessages(c.id))).toHaveLength(0);
  });

  it('switching the bot off in the conversation cancels the plan (criterion 9)', async () => {
    await customer('oi');
    const c = await conv();
    await inX((tx) => setConversationBot(tx, c.id, actor, false));
    expect(planned(await botMessages(c.id))).toHaveLength(0);
  });

  it('an agent switched off cancels the plan (criterion 9)', async () => {
    await customer('oi');
    const c = await conv();
    await inX((tx) => endRunsWhere(tx, { agentId }));
    expect(planned(await botMessages(c.id))).toHaveLength(0);
  });

  it('the send step cancels when the guard fails (criteria 10, 11)', async () => {
    await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    // the agent is switched off behind the bot's back (no bulk end ran)
    await withSystem(owner.db, (tx) =>
      tx.execute(`update bot_agents set active = false where id = '${agentId}'`),
    );
    const typing = await botSayStep(app.db, say(c, m.id, 'typing'));
    expect(typing.kind).toBe('cancelled');
    const [after] = (await botMessages(c.id)).filter((r) => r.id === m.id);
    expect(after).toMatchObject({ status: 'failed', failureReason: 'bot_cancelled' });
  });

  it('a message by the business phone after the plan cancels the send (criterion 10)', async () => {
    await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    await withSystem(owner.db, (tx) =>
      tx.insert(messages).values({
        agencyId: id.agency,
        companyId: id.x,
        conversationId: c.id,
        waNumberId: id.number,
        direction: 'out',
        authorType: 'phone',
        kind: 'text',
        text: 'oi, sou eu',
        status: 'sent',
        createdAt: new Date(Date.now() + 1_000),
      }),
    );
    expect((await botSayStep(app.db, say(c, m.id, 'send'))).kind).toBe('cancelled');
  });

  it('an automatic reply after the plan lets it leave (67, criteria 3, 4)', async () => {
    await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    await customer('Obrigado pelo contato!', {
      fromMe: true,
      automatic: true,
      timestamp: Math.floor(Date.now() / 1000) + 2,
    });
    expect((await botSayStep(app.db, say(c, m.id, 'send'))).kind).not.toBe('cancelled');
  });

  it('a send step far past its time fails the message as expired (criterion 12a)', async () => {
    await customer('oi');
    const c = await conv();
    const [m] = planned(await botMessages(c.id));
    if (!m) throw new Error('no plan');
    const late = new Date(Date.now() + SAY_OVERDUE_MS + 60_000);
    expect((await botSayStep(app.db, say(c, m.id, 'send'), late)).kind).toBe('cancelled');
    const [after] = (await botMessages(c.id)).filter((r) => r.id === m.id);
    expect(after?.failureReason).toBe('bot_expired');
  });
});
