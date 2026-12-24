import { randomUUID } from 'node:crypto';
import type { Flow } from '@superbaileys/bot-engine';
import { asc, desc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BotOutcome,
  botOnEnter,
  botOnIdle,
  botOnInbound,
  botOnTimeout,
  type EnterRef,
} from '../src/bot.js';
import {
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  setContactBotDisabled,
  setNumberBot,
  updateAgent,
} from '../src/bot-agents.js';
import { type AiTurnRef, applyAiTurn } from '../src/bot-ai.js';
import { botSayStep } from '../src/bot-say.js';
import { createDb, type DbHandle } from '../src/client.js';
import { departmentEntriesDue } from '../src/department-bot.js';
import {
  createDepartment,
  deleteDepartment,
  distributeDepartments,
  moveToDepartment,
  openedByOwner,
  updateDepartment,
} from '../src/departments.js';
import {
  type Actor,
  conversationBot,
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
  auditLog,
  botAgents,
  botRuns,
  contacts,
  conversations,
  departments,
  messages,
  users,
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

// 75-queue-bot (AD-095): a department's own bot. "Triage" answers on the number and sends customers to
// Sales or Support; "Seller" and "Helper" are the bots of those departments.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), 'ai_connections/v1');
const id = { x: '', y: '', number: '', user: '', ai: '' };
const bot = { triage: '', seller: '', helper: '', foreign: '' };
let actor: Actor;
let sales = '';
let support = '';
let phone = '';
let seq = 0;

const MIN = 60_000;
const HOUR = 60 * MIN;
const later = (ms: number) => new Date(Date.now() + ms);
const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { workspaceIds: [id.x] }, fn);
const asOwner = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const code = (c: string) => expect.objectContaining({ code: c });

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 6 });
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
    Object.assign(id, { x: x.id, y: y.id, user: u.id, number: n?.id, ai: ai?.id });
  });
  actor = { id: id.user, name: 'Ana', roleIn: () => 'admin' };
  bot.foreign = await withTenant(app.db, { workspaceIds: [id.y] }, (tx) =>
    createAgent(tx, actor, { workspaceId: id.y, name: 'De outra' }).then((r) => r.id),
  );
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const flowOf = (steps: Record<string, unknown>, start: string) =>
  ({ version: 2, start, steps }) as Flow;
const toDepartment = (departmentId: string) => ({
  type: 'department',
  departmentId,
  text: 'Um momento',
});
/** Asks one thing, then goes to `end`. */
const ask = (text: string, end: unknown) =>
  flowOf(
    {
      q: { type: 'question', text, save: { to: 'var', name: 'v' }, next: 'f' },
      f: end,
    },
    'q',
  );
const person = { type: 'handoff', text: 'Vou chamar alguém' };

const save = (agentId: string, flow: Flow, over: Parameters<typeof updateAgent>[3] = {}) =>
  inX((tx) =>
    updateAgent(tx, actor, agentId, {
      flow,
      active: true,
      handoffKeywords: ['atendente'],
      entry: { mode: 'always' },
      ...over,
    }),
  );
const makeDepartment = (name: string, botAgentId: string | null, autoAssign = false) =>
  inX((tx) =>
    createDepartment(tx, actor, {
      workspaceId: id.x,
      name,
      autoAssign,
      maxOpen: 20,
      memberIds: [id.user],
      botAgentId,
    }),
  ).then((q) => q.id);
const setDepartmentBot = (departmentId: string, botAgentId: string | null) =>
  inX((tx) => updateDepartment(tx, actor, departmentId, { botAgentId }));
/** The links are older than the messages, which carry WhatsApp's whole second. */
const oldLinks = () =>
  asOwner(async (tx) => {
    await tx.update(waNumbers).set({ botLinkedAt: later(-HOUR) });
    await tx.update(departments).set({ botLinkedAt: later(-HOUR) });
  });

// whatever a test wrote, v0.1.0 can read (124-departments criterion 4)
afterEach(() => expectStoredNames(owner.db));

beforeEach(async () => {
  seq += 1;
  phone = `55119${String(20_000_000 + seq)}`;
  await asOwner(async (tx) => {
    await tx.delete(botRuns);
    await tx.delete(messages);
    await tx.delete(conversations);
    await tx.delete(departments);
    await tx.delete(botAgents).where(eq(botAgents.workspaceId, id.x));
    await tx.update(waNumbers).set({ departmentId: null });
  });
  for (const k of ['triage', 'seller', 'helper'] as const) {
    bot[k] = (await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: k }))).id;
  }
  await save(bot.seller, ask('Qual produto?', person));
  await save(bot.helper, ask('Qual problema?', person));
  sales = await makeDepartment('Vendas', bot.seller);
  support = await makeDepartment('Suporte', bot.helper);
  await save(bot.triage, ask('Seu nome?', toDepartment(sales)));
  await inX((tx) => setNumberBot(tx, actor, id.number, bot.triage));
  await oldLinks();
});

async function customer(
  text: string,
  over: Partial<InboundMessage> & { offline?: boolean } = {},
  now?: Date,
) {
  const e: InboundMessage = {
    workspaceId: id.x,
    numberId: id.number,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor((now?.getTime() ?? Date.now()) / 1000),
    kind: 'text',
    text,
    ...over,
  };
  await ingestInbound(app.db, e);
  return botOnInbound(app.db, e, now);
}
const texts = (o: BotOutcome) => o.sends.map((s) => s.text);
const conv = async () => {
  const [c] = await asOwner((tx) => tx.select().from(conversations));
  if (!c) throw new Error('no conversation');
  return c;
};
const runs = () => asOwner((tx) => tx.select().from(botRuns).orderBy(asc(botRuns.startedAt)));
const lines = async (event: string) =>
  (await asOwner((tx) => tx.select().from(messages).orderBy(asc(messages.createdAt))))
    .map((m) => m.payload as Record<string, unknown>)
    .filter((p) => p?.event === event);
/** What the worker does every 10 s: the entries due, each as its `bot.enter`. */
const due = (now?: Date) => departmentEntriesDue(app.db, now);
const enter = async (now?: Date) => {
  const out: string[] = [];
  for (const e of await due(now)) out.push(...texts(await botOnEnter(app.db, e, now)));
  return out;
};
const sweep = (now?: Date) =>
  distributeDepartments(app.db, { workspaceIds: [id.x] }, [id.user], now ? { now } : {});
/** A customer who went through Triage and now waits for Sales. */
const triaged = async () => {
  expect(texts(await customer('oi'))).toEqual(['Seu nome?']);
  await customer('Bia');
  return conv();
};
const take = async () => inX(async (tx) => takeConversation(tx, (await conv()).id, actor));
const waitingFor = { status: 'waiting', ownerType: 'none' };

describe('the link (1)', () => {
  it('is saved with the department, audited, listed on both sides, and refuses another workspace', async () => {
    const q = await inX((tx) => updateDepartment(tx, actor, sales, { botAgentId: bot.helper }));
    expect(q.department.bot).toMatchObject({ id: bot.helper, name: 'helper', active: true });
    const detail = async () =>
      (
        await asOwner((tx) =>
          tx.select().from(auditLog).where(eq(auditLog.targetId, sales)).orderBy(desc(auditLog.id)),
        )
      )
        .map((r) => [r.action, (r.detail as { bot?: unknown }).bot])
        .sort();
    expect(await detail()).toEqual([
      ['department.created', 'seller'],
      ['department.updated', 'helper'],
    ]);
    const list = await inX((tx) => listAgents(tx, actor, id.x));
    const names = (a: { departments: { name: string }[] } | undefined) =>
      a?.departments.map((x) => x.name);
    expect(names(list.items.find((a) => a.id === bot.helper))).toEqual(['Suporte', 'Vendas']);
    expect(names(list.items.find((a) => a.id === bot.seller))).toEqual([]);
    expect(names(await inX((tx) => getAgent(tx, actor, bot.helper)))).toEqual([
      'Suporte',
      'Vendas',
    ]);
    // the same choice again writes nothing
    await setDepartmentBot(sales, bot.helper);
    expect(await detail()).toHaveLength(2);
    await expect(setDepartmentBot(sales, bot.foreign)).rejects.toEqual(code('invalid_agent'));
    await expect(setDepartmentBot(sales, randomUUID())).rejects.toEqual(code('invalid_agent'));
    await expect(makeDepartment('Outra', bot.foreign)).rejects.toEqual(code('invalid_agent'));
    expect((await setDepartmentBot(sales, null)).department.bot).toBeNull();
  });
});

describe('which bot answers (2, 3, 4)', () => {
  const feed = (departmentId: string | null) =>
    asOwner((tx) => tx.update(waNumbers).set({ departmentId }));

  it("the bot of the number's department goes before the number's, and names itself", async () => {
    await feed(sales);
    expect(texts(await customer('oi'))).toEqual(['Qual produto?']);
    expect(await runs()).toMatchObject([
      { trigger: 'department', departmentId: sales, agentId: bot.seller },
    ]);
    expect(await lines('bot_start')).toMatchObject([
      { agentName: 'seller', departmentName: 'Vendas' },
    ]);
    expect(texts(await customer('camisa'))).toEqual(['Vou chamar alguém']);
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentId: sales });
  });

  it('answers on a number with no bot too', async () => {
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    await feed(sales);
    expect(texts(await customer('oi'))).toEqual(['Qual produto?']);
    expect(texts(await customer('camisa'))).toEqual(['Vou chamar alguém']);
  });

  it('one that is off, or removed, counts as none', async () => {
    await feed(sales);
    await inX((tx) => updateAgent(tx, actor, bot.seller, { active: false }));
    expect(texts(await customer('oi'))).toEqual(['Seu nome?']);
  });

  it('keeps the window: no second run in 12 h, unless a person lets the bot back', async () => {
    await feed(sales);
    await customer('oi');
    await customer('camisa');
    await take();
    const cid = (await conv()).id;
    await inX((tx) => resolveConversation(tx, cid, actor));
    expect(texts(await customer('voltei'))).toEqual([]);
    await take();
    await inX((tx) => resolveConversation(tx, cid, actor, { bot: true }));
    expect(texts(await customer('voltei', {}, later(1_500)))).toEqual(['Qual produto?']);
    await take();
    await inX((tx) => resolveConversation(tx, cid, actor, { bot: false }));
    expect(texts(await customer('voltei', {}, later(3_000)))).toEqual([]);
  });

  it('ends its runs when changed, removed, switched off or the department is deleted', async () => {
    await feed(sales);
    const talking = async () => {
      await asOwner(async (tx) => {
        await tx.delete(botRuns);
        await tx.delete(messages);
        await tx.delete(conversations);
      });
      expect(texts(await customer('oi'))).toEqual(['Qual produto?']);
    };
    const ended = async () => {
      expect(await runs()).toMatchObject([{ endReason: 'agent_off' }]);
      expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    };
    await talking();
    expect((await setDepartmentBot(sales, bot.helper)).conversations).toHaveLength(1);
    await ended();
    await setDepartmentBot(sales, bot.seller);
    await oldLinks();
    await talking();
    await inX((tx) => updateAgent(tx, actor, bot.seller, { active: false }));
    await ended();
    await inX((tx) => updateAgent(tx, actor, bot.seller, { active: true }));
    await talking();
    expect(await inX((tx) => deleteDepartment(tx, actor, sales))).toHaveLength(1);
    await ended();
  });

  it('changing the number leaves the run of the department alone', async () => {
    await feed(sales);
    await customer('oi');
    await inX((tx) => setNumberBot(tx, actor, id.number, bot.helper));
    expect(texts(await customer('camisa'))).toEqual(['Vou chamar alguém']);
  });

  it('linking starts nothing for who waits, nor through an old timer', async () => {
    await setDepartmentBot(sales, null);
    await feed(sales);
    await save(bot.triage, ask('Seu nome?', person), {
      entry: { mode: 'after_minutes', minutes: 1 },
    });
    await save(bot.seller, ask('Qual produto?', person), {
      entry: { mode: 'after_minutes', minutes: 1 },
    });
    const timeout = (await customer('oi', { timestamp: Math.floor(Date.now() / 1000) - 5 }))
      .schedule.timeout;
    expect(timeout).toBeTruthy();
    await setDepartmentBot(sales, bot.seller);
    expect(await due(later(2 * MIN))).toEqual([]);
    const fired = await botOnTimeout(app.db, timeout as never, later(MIN));
    expect(texts(fired)).toEqual([]);
    // the next message does, by the same rules
    await oldLinks();
    const next = (await customer('tem alguém?')).schedule.timeout;
    expect(texts(await botOnTimeout(app.db, next as never, later(MIN)))).toEqual(['Qual produto?']);
    expect((await runs())[0]).toMatchObject({ trigger: 'department', departmentId: sales });
  });
});

describe("a flow's transfer (5, 6, 9-11)", () => {
  it('starts the bot of the department by itself, once, and then waits for a person', async () => {
    const c = await triaged();
    expect(c).toMatchObject({
      ...waitingFor,
      departmentId: sales,
      botHold: false,
      departmentHold: true,
    });
    expect(c.departmentBotAt).toBeInstanceOf(Date);
    const [entry] = await due();
    expect(await enter()).toEqual(['Qual produto?']);
    expect(await conv()).toMatchObject({ ownerType: 'bot', departmentBotAt: null });
    // the same job again, and the next sweep, do nothing
    expect(texts(await botOnEnter(app.db, entry as EnterRef))).toEqual([]);
    expect(await enter()).toEqual([]);
    expect(texts(await customer('camisa'))).toEqual(['Vou chamar alguém']);
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentId: sales });
    expect(await enter()).toEqual([]);
    expect(texts(await customer('alguém?'))).toEqual([]);
    expect(await runs()).toHaveLength(2);
  });

  it('starts at once when the customer writes first, inside every window', async () => {
    await triaged();
    expect(texts(await customer('oi?'))).toEqual(['Qual produto?']);
    expect(await enter()).toEqual([]);
  });

  it('a department with no bot, or with one that is off, holds as before', async () => {
    await inX((tx) => updateAgent(tx, actor, bot.seller, { active: false }));
    expect(await triaged()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    expect(await due()).toEqual([]);
  });

  it('waits for the last words of the bot before it', async () => {
    await save(bot.triage, ask('Seu nome?', toDepartment(sales)), {
      simulate: { on: true, minSeconds: 5, maxSeconds: 5 },
    });
    const sendAll = async () => {
      const rows = await asOwner((tx) =>
        tx.select().from(messages).where(eq(messages.status, 'pending')),
      );
      for (const m of rows) {
        await botSayStep(app.db, {
          workspaceId: id.x,
          conversationId: m.conversationId,
          messageId: m.id,
          step: 'send',
        } as Parameters<typeof botSayStep>[1]);
      }
    };
    await customer('oi');
    await sendAll();
    await customer('Bia');
    expect((await conv()).departmentBotAt).toBeNull();
    expect(await enter()).toEqual([]);
    await sendAll();
    expect(await enter()).toEqual(['Qual produto?']);
  });

  it('a planned message of the bot of the department leaves, on a number with no bot', async () => {
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    await asOwner((tx) => tx.update(waNumbers).set({ departmentId: sales }));
    await save(bot.seller, ask('Qual produto?', person), {
      simulate: { on: true, minSeconds: 1, maxSeconds: 1 },
    });
    const [s] = (await customer('oi')).sends;
    const step = await botSayStep(app.db, {
      workspaceId: id.x,
      conversationId: s?.say?.conversationId,
      messageId: s?.say?.messageId,
      step: 'send',
    } as Parameters<typeof botSayStep>[1]);
    expect(step.kind).toBe('send');
  });

  it('outside hours: not inside them, and by itself when they end', async () => {
    const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, ['09:00-18:00']]));
    await save(bot.seller, ask('Qual produto?', person), {
      entry: { mode: 'off_hours', timezone: 'UTC', hours },
    });
    await triaged();
    const at = (h: number) => {
      const d = new Date();
      d.setUTCHours(h, 5, 0, 0);
      return d;
    };
    await asOwner((tx) => tx.update(conversations).set({ departmentBotAt: at(12) }));
    await asOwner((tx) => tx.update(messages).set({ createdAt: at(11) }));
    await asOwner((tx) => tx.update(departments).set({ botLinkedAt: at(1) }));
    expect(await due(at(13))).toEqual([]);
    expect(await enter(at(18))).toEqual(['Qual produto?']);
  });

  it('who asks for a person while it waits gets a person, whatever came after (6)', async () => {
    const asks = async () => {
      await triaged();
      expect(texts(await customer('quero um atendente'))).toEqual([]);
      expect(texts(await customer('por favor'))).toEqual([]);
    };
    await save(bot.seller, ask('Qual produto?', person), {
      entry: { mode: 'after_minutes', minutes: 10 },
    });
    await asks();
    const said = await enter(later(11 * MIN));
    expect(said).toHaveLength(1);
    expect(said[0]).not.toBe('Qual produto?');
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
  });

  it('a message of the offline batch that asks for a person is read too (6)', async () => {
    await triaged();
    expect(texts(await customer('atendente', { offline: true }))).toEqual([]);
    expect(await enter()).not.toContain('Qual produto?');
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true });
  });

  it('a job that runs a day late sends nothing (5)', async () => {
    await triaged();
    const [entry] = await due();
    const o = await botOnEnter(app.db, entry as EnterRef, later(30 * HOUR));
    expect(texts(o)).toEqual([]);
    expect(await runs()).toHaveLength(1);
  });

  it('after minutes: counted from the entry, a person may come first', async () => {
    await save(bot.seller, ask('Qual produto?', person), {
      entry: { mode: 'after_minutes', minutes: 10 },
    });
    await inX((tx) => updateDepartment(tx, actor, sales, { autoAssign: true }));
    await triaged();
    // the customer writing does not start it, nor sets another timer
    expect(await customer('oi?')).toMatchObject({ sends: [], schedule: {} });
    expect(await enter(later(9 * MIN))).toEqual([]);
    expect((await sweep()).assigned).toBe(0);
    expect((await sweep(later(MIN))).assigned).toBe(1);
    // nobody opened it: the entry is as it was
    expect((await sweep(later(7 * MIN))).returned).toBe(1);
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: false });
    expect(await enter(later(11 * MIN))).toEqual(['Qual produto?']);
  });

  it('opened by who got it: the bot is out', async () => {
    await inX((tx) => updateDepartment(tx, actor, sales, { autoAssign: true }));
    const c = await triaged();
    await sweep(later(MIN));
    await inX((tx) => openedByOwner(tx, c.id, id.user));
    await inX((tx) => releaseConversation(tx, c.id, actor));
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    expect(await enter(later(2 * MIN))).toEqual([]);
  });

  it('a day later it starts nothing by itself, only when the customer writes', async () => {
    await triaged();
    expect(await due(later(24 * HOUR - MIN))).toHaveLength(1);
    expect(await due(later(24 * HOUR + MIN))).toEqual([]);
    const day = later(25 * HOUR);
    expect(texts(await customer('oi?', {}, day))).toEqual(['Qual produto?']);
  });

  it('a handoff word, silence and a plain handoff wait for a person', async () => {
    expect(texts(await customer('oi'))).toEqual(['Seu nome?']);
    await customer('atendente');
    expect(await conv()).toMatchObject({ botHold: true, departmentBotAt: null });

    phone = `${phone.slice(0, -4)}9999`;
    await asOwner((tx) => tx.delete(conversations));
    await customer('oi');
    const [c, [r]] = [await conv(), await runs()];
    await botOnIdle(app.db, {
      workspaceId: id.x,
      conversationId: c.id,
      runId: r?.id as string,
      turn: r?.turn as number,
    });
    expect(await conv()).toMatchObject({ botHold: true, departmentBotAt: null });
    expect(await due()).toEqual([]);
  });

  it.each([true, false])(
    "an AI chat's own department is for people; a route to the block is not (simulate %s)",
    async (on) => {
      const flow = flowOf(
        {
          ia: {
            type: 'ai',
            agentId: id.ai,
            goal: 'Ajudar',
            departmentId: sales,
            routes: [{ name: 'vendas', when: 'comprar', next: 'f' }],
          },
          f: { type: 'department', departmentId: sales },
        },
        'ia',
      );
      const turn = async (choice: unknown) => {
        await asOwner(async (tx) => {
          await tx.delete(botRuns);
          await tx.delete(messages);
          await tx.delete(conversations);
        });
        const { delayMs: _d, ...ref } = (await customer('oi')).schedule.ai as NonNullable<
          BotOutcome['schedule']['ai']
        >;
        await applyAiTurn(app.db, ref as AiTurnRef, { aiAgentName: 'Lia', stepId: 'ia' }, {
          choice,
        } as Parameters<typeof applyAiTurn>[3]);
        const [m] = await asOwner((tx) =>
          tx.select().from(messages).where(eq(messages.status, 'pending')),
        );
        if (m && on) {
          await botSayStep(app.db, {
            workspaceId: id.x,
            conversationId: m.conversationId,
            messageId: m.id,
            step: 'send',
          } as Parameters<typeof botSayStep>[1]);
        }
        return conv();
      };
      await save(bot.triage, flow, { simulate: { on, minSeconds: 1, maxSeconds: 1 } });
      const attendant = { kind: 'attendant', text: 'Vou chamar', summary: null };
      expect(await turn(attendant)).toMatchObject({
        departmentId: sales,
        botHold: true,
        departmentBotAt: null,
      });
      const route = { kind: 'route', name: 'vendas', text: 'Certo', vars: {}, summary: null };
      const c = await turn(route);
      expect(c).toMatchObject({ departmentId: sales, botHold: false });
      expect(c.departmentBotAt).toBeInstanceOf(Date);
    },
  );

  it('a bot that transfers to its own department, or to one with the same bot, hands to people', async () => {
    await save(bot.seller, ask('Qual produto?', toDepartment(sales)));
    await triaged();
    await enter();
    await customer('camisa');
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    const twin = await makeDepartment('Vendas 2', bot.seller);
    await oldLinks();
    await save(bot.seller, ask('Qual produto?', toDepartment(twin)));
    await inX(async (tx) => setConversationBot(tx, (await conv()).id, actor, true));
    expect(texts(await customer('oi', {}, later(1_500)))).toEqual(['Qual produto?']);
    await customer('camisa', {}, later(1_600));
    expect(await conv()).toMatchObject({
      departmentId: twin,
      botHold: true,
      departmentBotAt: null,
    });
  });

  it('a flow the run continued in does not start again by its own transfer (10)', async () => {
    await save(bot.seller, ask('Qual produto?', toDepartment(sales)));
    await save(bot.triage, ask('Seu nome?', { type: 'bridge', flowId: bot.seller }));
    await customer('oi');
    expect(texts(await customer('Bia'))).toEqual(['Qual produto?']);
    await customer('camisa');
    expect(await conv()).toMatchObject({
      departmentId: sales,
      botHold: true,
      departmentBotAt: null,
    });
    expect(await enter()).toEqual([]);
  });

  it('two bots passing the customer to each other stop at three runs, and the line says so', async () => {
    await save(bot.seller, ask('Qual produto?', toDepartment(support)));
    await save(bot.helper, ask('Qual problema?', toDepartment(sales)));
    await triaged();
    expect(await enter()).toEqual(['Qual produto?']);
    await customer('a');
    expect(await enter()).toEqual(['Qual problema?']);
    await customer('b');
    expect(await enter()).toEqual(['Qual produto?']);
    await customer('c');
    expect(await enter()).toEqual([]);
    expect(await conv()).toMatchObject({
      departmentId: support,
      botHold: true,
      departmentBotAt: null,
    });
    expect((await lines('bot_end')).at(-1)).toMatchObject({
      departmentName: 'Suporte',
      departmentBotLimit: true,
    });
    // a person's transfer has no such limit
    await inX(async (tx) => moveToDepartment(tx, (await conv()).id, actor, sales));
    expect(await enter()).toEqual(['Qual produto?']);
  });
});

describe("a person's transfer (5, 7, 9, 10)", () => {
  const move = async (departmentId: string) =>
    inX(async (tx) => moveToDepartment(tx, (await conv()).id, actor, departmentId));
  const reset = async () => {
    await customer('oi');
    await take();
  };

  it('starts the bot; "Return to department" later does not; the switch does', async () => {
    await reset();
    await move(sales);
    expect(await enter()).toEqual(['Qual produto?']);
    await customer('camisa');
    await take();
    const cid = (await conv()).id;
    await inX((tx) => releaseConversation(tx, cid, actor));
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true });
    expect(await enter()).toEqual([]);
    await inX((tx) => setConversationBot(tx, cid, actor, true));
    expect(texts(await customer('oi', {}, later(1_500)))).toEqual(['Qual produto?']);
  });

  it('to the department whose bot is talking: a person was asked for', async () => {
    await reset();
    await move(sales);
    await enter();
    await move(sales);
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    expect(await enter()).toEqual([]);
  });

  it('of a customer silent for a day: only when they write', async () => {
    await reset();
    await asOwner((tx) => tx.update(messages).set({ createdAt: later(-25 * HOUR) }));
    await move(sales);
    expect(await enter()).toEqual([]);
    expect(texts(await customer('oi'))).toEqual(['Qual produto?']);
  });

  it('nothing starts once somebody takes, answers, moves, resolves or marks it', async () => {
    const cid = async () => (await conv()).id;
    const phoneSays = () => customer('já vai', { fromMe: true } as Partial<InboundMessage>);
    const plain = await makeDepartment('Sem bot', null);
    const stops: [string, () => Promise<unknown>][] = [
      ['take', take],
      ['move', () => move(plain)],
      ['resolve', async () => inX(async (tx) => resolveConversation(tx, await cid(), actor))],
      ['phone', phoneSays],
      ['off', async () => inX(async (tx) => setConversationBot(tx, await cid(), actor, false))],
    ];
    await reset();
    for (const [name, stop] of stops) {
      await asOwner((tx) =>
        tx.update(conversations).set({ status: 'open', ownerType: 'user', ownerUserId: id.user }),
      );
      await asOwner((tx) => tx.update(conversations).set({ botOff: false }));
      await move(sales);
      const [entry] = await due();
      expect(entry, name).toBeTruthy();
      await stop();
      expect(await due(), name).toEqual([]);
      expect(texts(await botOnEnter(app.db, entry as EnterRef)), name).toEqual([]);
      expect((await conv()).departmentBotAt, name).toBeNull();
    }
  });

  it('a contact marked "Do not use bot", or a bot gone meanwhile, ends in a hold', async () => {
    await reset();
    await move(sales);
    const contact = (await conv()).contactId as string;
    await inX((tx) => setContactBotDisabled(tx, actor, contact, true));
    expect(await enter()).toEqual([]);
    expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    await asOwner((tx) => tx.update(contacts).set({ botDisabled: false }));

    for (const gone of [
      () => setDepartmentBot(sales, bot.helper),
      () => inX((tx) => updateAgent(tx, actor, bot.seller, { active: false })),
      () => inX((tx) => deleteAgent(tx, actor, bot.seller)),
      () => inX((tx) => deleteDepartment(tx, actor, sales)),
    ]) {
      const [seller] = await asOwner((tx) =>
        tx.select().from(botAgents).where(eq(botAgents.id, bot.seller)),
      );
      if (!seller) {
        bot.seller = (
          await inX((tx) => createAgent(tx, actor, { workspaceId: id.x, name: 'seller' }))
        ).id;
      }
      await save(bot.seller, ask('Qual produto?', person));
      await setDepartmentBot(sales, bot.seller);
      await take();
      await move(sales);
      expect((await conv()).departmentBotAt).toBeInstanceOf(Date);
      await gone();
      // the number's bot does not come instead
      expect(texts(await customer('oi'))).toEqual([]);
      expect(await enter()).toEqual([]);
      expect(await conv()).toMatchObject({ ...waitingFor, botHold: true, departmentBotAt: null });
    }
  });
});

describe('around it (8, 12, 13)', () => {
  it('a crash after storing the run: the retry sends what it owes, once', async () => {
    await triaged();
    const [entry] = await due();
    const first = await botOnEnter(app.db, entry as EnterRef);
    const again = await botOnEnter(app.db, entry as EnterRef, new Date(), { retried: true });
    expect(again.sends.map((s) => s.clientMessageId)).toEqual(
      first.sends.map((s) => s.clientMessageId),
    );
    expect(again.schedule.idle).toBeTruthy();
    expect(await runs()).toHaveLength(2);
  });

  it('two jobs and a customer at the same moment: one run', async () => {
    await triaged();
    const [entry] = await due();
    const all = await Promise.all([
      botOnEnter(app.db, entry as EnterRef),
      customer('oi?'),
      botOnEnter(app.db, entry as EnterRef),
    ]);
    expect(all.flatMap(texts).filter((t) => t === 'Qual produto?')).toHaveLength(1);
    expect(await runs()).toHaveLength(2);
  });

  it('round-robin gives the bot 15 s, for an entry and for a message', async () => {
    await inX((tx) => updateDepartment(tx, actor, sales, { autoAssign: true }));
    await triaged();
    expect((await sweep(later(10_000))).assigned).toBe(0);
    expect((await sweep(later(16_000))).assigned).toBe(1);
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    await asOwner(async (tx) => {
      await tx.delete(botRuns);
      await tx.delete(messages);
      await tx.delete(conversations);
      await tx.update(waNumbers).set({ departmentId: sales });
    });
    await ingestInbound(app.db, {
      workspaceId: id.x,
      numberId: id.number,
      waMessageId: 'WA-look',
      chatJid: `${phone}@s.whatsapp.net`,
      fromMe: false,
      pushName: 'Bia',
      timestamp: Math.floor(Date.now() / 1000),
      kind: 'text',
      text: 'oi',
    });
    expect((await sweep(later(10_000))).assigned).toBe(0);
    expect((await sweep(later(16_000))).assigned).toBe(1);
  });

  it('the switch of the conversation shows for the bot of its department, or of the one it comes back to', async () => {
    await inX((tx) => setNumberBot(tx, actor, id.number, null));
    await customer('oi');
    const seen = async () => inX(async (tx) => conversationBot(tx, (await conv()).id));
    expect(await seen()).toMatchObject({ available: false });
    await asOwner((tx) => tx.update(waNumbers).set({ departmentId: support }));
    expect(await seen()).toMatchObject({ available: true, agentName: 'helper' });
    await asOwner((tx) => tx.update(conversations).set({ departmentId: sales }));
    expect(await seen()).toMatchObject({ available: true, agentName: 'seller' });
    await inX((tx) => updateAgent(tx, actor, bot.seller, { active: false }));
    await inX((tx) => updateAgent(tx, actor, bot.helper, { active: false }));
    expect(await seen()).toMatchObject({ available: false });
  });

  it('an entry of a workspace archived since is not looked at', async () => {
    await triaged();
    await asOwner((tx) =>
      tx.update(workspaces).set({ status: 'archived' }).where(eq(workspaces.id, id.x)),
    );
    expect(await due()).toEqual([]);
    await asOwner((tx) =>
      tx.update(workspaces).set({ status: 'active' }).where(eq(workspaces.id, id.x)),
    );
    expect(await due()).toHaveLength(1);
  });
});
