import { randomUUID } from 'node:crypto';
import type { Flow, RunState } from '@superbaileys/bot-engine';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiActor } from '../src/ai.js';
import { botOnInbound, botOnTimeout, resumeRun, saveGroupBot } from '../src/bot.js';
import { createAgent, setNumberBot, updateAgent } from '../src/bot-agents.js';
import { applyHttpTurn, type HttpTurnRef, prepareHttpTurn } from '../src/bot-http.js';
import { createDb, type DbHandle } from '../src/client.js';
import { createHttpCredential, HTTP_CIPHER_INFO } from '../src/http-credentials.js';
import {
  type Actor,
  type InboundMessage,
  ingestInbound,
  listMessages,
  takeConversation,
} from '../src/inbox.js';
import {
  agencies,
  botRuns,
  companies,
  contacts,
  conversations,
  httpCredentials,
  messages,
  users,
  waGroups,
  waNumbers,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createSecretCipher } from '../src/wa-crypto.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// The bot's first message goes at once here; the opening wait is tested in bot-say.test.ts.
vi.mock('../src/bot-say.js', async (original) => ({
  ...(await original<typeof import('../src/bot-say.js')>()),
  OPENING_WAIT_MS: 0,
}));

// 51-http-integrations S2 on a real conversation, against Postgres with RLS (criteria 10, 13,
// 15-19). The request itself is the worker's (apps/worker/test/bot-http.test.ts).

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const cipher = createSecretCipher('x'.repeat(40), HTTP_CIPHER_INFO);
const id = { agency: '', x: '', number: '', user: '', cred: '', flow: '' };
let actor: Actor & AiActor;

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: id.agency, companyIds: [id.x] }, fn);

const flow = (http: Record<string, unknown> = {}): Flow =>
  ({
    version: 2,
    start: 'oi',
    steps: {
      oi: { type: 'message', text: 'Vou consultar', next: 'busca' },
      busca: {
        type: 'http',
        method: 'POST',
        url: 'https://api.loja.com/pedidos',
        credentialId: id.cred,
        body: '{"nome": "{{nome}}"}',
        save: [{ path: 'status', name: 'status' }],
        next: 'conta',
        ...http,
      },
      conta: { type: 'message', text: 'Seu pedido: {{status}}', next: 'mais' },
      mais: { type: 'question', text: 'Algo mais?', save: { to: 'var', name: 'mais' } },
      falha: { type: 'message', text: 'Sistema fora do ar', next: 'mais' },
    },
  }) as Flow;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    const [x] = await tx
      .insert(companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    const [u] = await tx
      .insert(users)
      .values({ name: 'Ana', email: 'ana@x.test', passwordHash: 'x' })
      .returning();
    const [n] = await tx
      .insert(waNumbers)
      .values({
        agencyId: a?.id as string,
        companyId: x?.id as string,
        label: 'Loja',
        phone: '5511900000001',
      })
      .returning();
    Object.assign(id, { agency: a?.id, x: x?.id, user: u?.id, number: n?.id });
  });
  actor = {
    id: id.user,
    name: 'Ana',
    agencyId: id.agency,
    isMaster: false,
    roleIn: (c: string) => (c === id.x ? 'admin' : null),
  };
  id.flow = (await inX((tx) => createAgent(tx, actor, { companyId: id.x, name: 'Pedidos' }))).id;
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

let seq = 0;
let phone = '';
const setFlow = (http: Record<string, unknown> = {}) =>
  inX((tx) =>
    updateAgent(tx, actor, id.flow, {
      flow: flow(http),
      active: true,
      handoffKeywords: ['atendente'],
    }),
  );

beforeEach(async () => {
  phone = `55119${String(20_000_000 + ++seq)}`;
  await inX((tx) => tx.delete(httpCredentials));
  id.cred = (
    await inX((tx) =>
      createHttpCredential(tx, actor, cipher, id.x, {
        name: 'Loja',
        kind: 'bearer',
        host: 'api.loja.com',
        secret: { value: 'segredo-longo' },
      }),
    )
  ).id;
  await setFlow();
  await inX((tx) => setNumberBot(tx, actor, id.number, id.flow));
  await withSystem(owner.db, (tx) =>
    tx
      .update(waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 3600_000) })
      .where(eq(waNumbers.id, id.number)),
  );
});

async function customer(text: string, over: Partial<InboundMessage> = {}) {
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
  return { e, out: await botOnInbound(app.db, e) };
}
const system = <T>(fn: Parameters<typeof withSystem<T>>[1]) => withSystem(owner.db, fn);
const convOf = async (ref: HttpTurnRef) =>
  (
    await system((tx) =>
      tx.select().from(conversations).where(eq(conversations.id, ref.conversationId)),
    )
  )[0];
const runOf = async (ref: HttpTurnRef) =>
  (await system((tx) => tx.select().from(botRuns).where(eq(botRuns.id, ref.runId))))[0];
const botTexts = async (ref: HttpTurnRef) =>
  (
    await system((tx) =>
      tx
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, ref.conversationId), eq(messages.authorType, 'bot')))
        .orderBy(asc(messages.createdAt)),
    )
  ).map((m) => m.text);

/** A customer message that brings the run to the call it owes. */
async function waiting(): Promise<HttpTurnRef> {
  const { out } = await customer('oi');
  if (!out.schedule.http) throw new Error('no call queued');
  expect(out.sends.map((s) => s.text)).toEqual(['Vou consultar']);
  const { conversationId, runId, turn } = out.schedule.http;
  return { agencyId: id.agency, companyId: id.x, conversationId, runId, turn };
}
const prepare = (ref: HttpTurnRef, retried = false) =>
  prepareHttpTurn(app.db, cipher, ref, { retried });
const good = { ok: true, status: 200, text: '{"status":"pago"}' };
const bad = { ok: false, status: 500, text: '' };

describe('the call of a run', () => {
  it('sends the texts, calls with the credential and goes on with the answer (10, 14)', async () => {
    const ref = await waiting();
    const p = await prepare(ref);
    expect(p).toMatchObject({
      kind: 'call',
      stepId: 'busca',
      request: { method: 'POST', url: 'https://api.loja.com/pedidos', body: '{"nome": "Bia"}' },
      auth: { value: 'Bearer segredo-longo' },
    });
    const out = await applyHttpTurn(app.db, ref, 'busca', good);
    expect(out.sends.map((s) => s.text)).toEqual(['Seu pedido: pago\n\nAlgo mais?']);
    const run = await runOf(ref);
    expect(run?.turn).toBe(ref.turn + 1);
    expect((run?.state as RunState | undefined)?.vars).toMatchObject({ status: 'pago' });
    expect(JSON.stringify(run?.state)).not.toContain('segredo');
    // applied once
    expect((await applyHttpTurn(app.db, ref, 'busca', good)).sends).toEqual([]);
  });

  it('a customer who writes during the call is not left in a loop (117-flow-loops 4)', async () => {
    const ref = await waiting();
    const loop = async () => ((await runOf(ref))?.state as RunState | undefined)?.loop;
    expect((await loop())?.said).toHaveLength(1);
    await customer('e aí?');
    expect(await loop()).toBeUndefined();
    expect((await prepare(ref)).kind).toBe('call');
  });

  it('writes the site and status, for admins only (18)', async () => {
    const ref = await waiting();
    await prepare(ref);
    await applyHttpTurn(app.db, ref, 'busca', good);
    const events = async (isAdmin: boolean) =>
      (
        await inX((tx) => listMessages(tx, ref.conversationId, undefined, () => isAdmin))
      ).items.flatMap((m) => (m.event?.event === 'bot_http' ? [m.event] : []));
    expect(await events(true)).toEqual([
      expect.objectContaining({ site: 'api.loja.com', status: 200 }),
    ]);
    expect(await events(false)).toEqual([]);
  });

  it('an error takes "Failed", or hands off with the reason (10)', async () => {
    await setFlow({ error: 'falha' });
    const a = await waiting();
    await prepare(a);
    const out = await applyHttpTurn(app.db, a, 'busca', bad);
    expect(out.sends.map((s) => s.text)).toEqual(['Sistema fora do ar\n\nAlgo mais?']);

    phone = `55119${String(20_000_000 + ++seq)}`;
    await setFlow();
    const b = await waiting();
    await prepare(b);
    await applyHttpTurn(app.db, b, 'busca', { ok: false, code: 'http_timeout', text: '' });
    expect(await runOf(b)).toMatchObject({ endReason: 'http_error' });
    expect(await convOf(b)).toMatchObject({ status: 'waiting', ownerType: 'none' });
    const all = await system((tx) =>
      tx.select().from(messages).where(eq(messages.conversationId, b.conversationId)),
    );
    expect(all.some((m) => m.text?.includes('O sistema não respondeu a tempo.'))).toBe(true);
  });

  it('no request leaves without its credential (13)', async () => {
    const ref = await waiting();
    await inX((tx) => tx.update(httpCredentials).set({ host: 'outro.com' }));
    expect(await prepare(ref)).toMatchObject({ kind: 'refused', code: 'credential_host' });
    await inX((tx) =>
      tx.update(httpCredentials).set({ host: 'api.loja.com', secret: Buffer.from('lixo') }),
    );
    expect(await prepare(ref)).toMatchObject({ kind: 'refused', code: 'credential_unreadable' });
    await inX((tx) => tx.delete(httpCredentials));
    expect(await prepare(ref)).toMatchObject({ kind: 'refused', code: 'credential_missing' });
  });
});

describe('what happens during a call (15)', () => {
  it('a customer message is stored and changes nothing', async () => {
    const ref = await waiting();
    await prepare(ref);
    const { out } = await customer('alguém aí?');
    expect(out.sends).toEqual([]);
    // the same call and timer: their job ids dedupe them, unless the first try never queued them
    expect(out.schedule.http).toMatchObject({ runId: ref.runId, turn: ref.turn });
    expect(out.schedule.idle).toMatchObject({ runId: ref.runId, turn: ref.turn });
    expect((await runOf(ref))?.turn).toBe(ref.turn);
    expect((await applyHttpTurn(app.db, ref, 'busca', good)).sends).toHaveLength(1);
  });

  it('a handoff word hands off and the late answer says nothing', async () => {
    const ref = await waiting();
    await prepare(ref);
    await customer('quero um atendente');
    expect(await runOf(ref)).toMatchObject({ endReason: 'customer_asked' });
    expect((await applyHttpTurn(app.db, ref, 'busca', good)).sends).toEqual([]);
    expect(await botTexts(ref)).not.toContain('Seu pedido: pago\n\nAlgo mais?');
  });

  it('an attendant who takes the conversation, or a changed flow, discards it', async () => {
    const a = await waiting();
    await prepare(a);
    await inX((tx) => takeConversation(tx, a.conversationId, actor));
    expect((await applyHttpTurn(app.db, a, 'busca', good)).sends).toEqual([]);

    phone = `55119${String(20_000_000 + ++seq)}`;
    const b = await waiting();
    await prepare(b);
    await inX((tx) =>
      updateAgent(tx, actor, id.flow, {
        flow: { version: 2, start: 'a', steps: { a: { type: 'handoff' } } },
      }),
    );
    expect((await applyHttpTurn(app.db, b, 'busca', good)).sends).toEqual([]);
    expect((await runOf(b))?.endReason).toBe('flow_changed');
  });
});

const httpEvents = async (ref: HttpTurnRef) =>
  (
    await system((tx) =>
      tx
        .select({ payload: messages.payload })
        .from(messages)
        .where(and(eq(messages.conversationId, ref.conversationId), eq(messages.kind, 'event'))),
    )
  ).filter((m) => (m.payload as { event?: string } | null)?.event === 'bot_http');

describe('a call whose result is discarded still shows in the history (18)', () => {
  it('after a handoff word, an attendant or a changed flow, once each', async () => {
    const discard: ((ref: HttpTurnRef) => Promise<unknown>)[] = [
      () => customer('quero um atendente'),
      (ref) => inX((tx) => takeConversation(tx, ref.conversationId, actor)),
      () =>
        inX((tx) =>
          updateAgent(tx, actor, id.flow, {
            flow: { version: 2, start: 'a', steps: { a: { type: 'handoff' } } },
          }),
        ),
    ];
    for (const stop of discard) {
      phone = `55119${String(20_000_000 + ++seq)}`;
      const ref = await waiting();
      await prepare(ref);
      await stop(ref);
      await applyHttpTurn(app.db, ref, 'busca', good);
      await applyHttpTurn(app.db, ref, 'busca', good);
      expect(await httpEvents(ref)).toEqual([
        { payload: { event: 'bot_http', agentName: 'Pedidos', site: 'api.loja.com', status: 200 } },
      ]);
    }
  });

  it('nothing is written when no request left, nor twice when the call ended the run', async () => {
    const a = await waiting();
    await inX((tx) => takeConversation(tx, a.conversationId, actor));
    await applyHttpTurn(app.db, a, 'busca', bad);
    expect(await httpEvents(a)).toEqual([]);

    phone = `55119${String(20_000_000 + ++seq)}`;
    const b = await waiting();
    await prepare(b);
    await applyHttpTurn(app.db, b, 'busca', bad);
    await applyHttpTurn(app.db, b, 'busca', bad);
    expect(await httpEvents(b)).toHaveLength(1);
  });
});

describe('retries (16, 17)', () => {
  it('the last text of a run that ended is queued again, unless a person has the chat', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, id.flow, {
        flow: {
          ...flow({ next: 'tchau' }),
          steps: {
            ...flow({ next: 'tchau' }).steps,
            tchau: { type: 'end', text: 'Pedido {{status}}. Até logo!' },
          },
        } as Flow,
      }),
    );
    const ref = await waiting();
    await prepare(ref);
    const lost = await applyHttpTurn(app.db, ref, 'busca', good);
    expect((await runOf(ref))?.endReason).toBe('end');
    const again = await prepare(ref, true);
    if (again.kind !== 'done') throw new Error(again.kind);
    expect(again.outcome.sends).toEqual(expect.arrayContaining(lost.sends));
    expect(again.outcome.schedule).toEqual({});

    await inX((tx) => takeConversation(tx, ref.conversationId, actor));
    const late = await prepare(ref, true);
    if (late.kind !== 'done') throw new Error(late.kind);
    expect(late.outcome.sends).toEqual([]);
    expect(await prepare(ref, true)).toEqual({ kind: 'skip' });
  });

  it('a run entered by a timeout whose job died is recovered by its retry', async () => {
    await inX((tx) =>
      updateAgent(tx, actor, id.flow, { entry: { mode: 'after_minutes', minutes: 5 } }),
    );
    try {
      const { out } = await customer('oi');
      const t = out.schedule.timeout;
      if (!t) throw new Error('no timeout');
      const lost = await botOnTimeout(app.db, t);
      expect(lost.schedule.http).toBeDefined();
      expect((await botOnTimeout(app.db, t)).schedule).toEqual({});
      const again = await botOnTimeout(app.db, t, new Date(), { retried: true });
      expect(again.sends).toEqual(lost.sends);
      expect(again.schedule).toMatchObject({
        http: lost.schedule.http,
        idle: { runId: lost.schedule.http?.runId, turn: 1 },
      });
    } finally {
      await inX((tx) => updateAgent(tx, actor, id.flow, { entry: { mode: 'always' } }));
    }
  });

  it('nothing is recovered once the run went further', async () => {
    const ref = await waiting();
    await prepare(ref);
    await applyHttpTurn(app.db, ref, 'busca', good);
    await customer('sim');
    expect(await inX((tx) => resumeRun(tx, { ...ref, turn: ref.turn - 2 }))).toBeNull();
  });

  it('a call that changes data never leaves twice; a GET may', async () => {
    const ref = await waiting();
    expect((await prepare(ref)).kind).toBe('call');
    expect(await prepare(ref, true)).toMatchObject({ kind: 'refused', code: 'http_unknown' });

    await setFlow({ method: 'GET', body: undefined });
    phone = `55119${String(20_000_000 + ++seq)}`;
    const get = await waiting();
    expect((await prepare(get)).kind).toBe('call');
    expect((await prepare(get, true)).kind).toBe('call');
    expect(((await runOf(get))?.state as RunState | undefined)?.httpCalls).toBe(1);
  });

  it('a turn stored by a job that died is queued again, nothing twice', async () => {
    const ref = await waiting();
    await prepare(ref);
    const lost = await applyHttpTurn(app.db, ref, 'busca', good);
    // the job died before queueing `lost`; its retry finds the turn gone
    expect(await prepare(ref)).toEqual({ kind: 'skip' });
    const again = await prepare(ref, true);
    if (again.kind !== 'done') throw new Error(again.kind);
    // the first text was sent by the inbound job, and its own id keeps it from doubling
    expect(again.outcome.sends).toEqual(expect.arrayContaining(lost.sends));
    expect(again.outcome.schedule.idle).toMatchObject({ runId: ref.runId, turn: ref.turn + 1 });
    expect((await botTexts(ref)).filter(Boolean)).toHaveLength(2);
  });

  it('a retried inbound job queues the call its first try stored', async () => {
    const { e, out } = await customer('oi');
    const again = await botOnInbound(app.db, e);
    expect(again.schedule.http).toEqual(out.schedule.http);
    expect(again.schedule.idle).toMatchObject({ turn: out.schedule.idle?.turn });
  });

  it('ends as a loop after 20 calls', async () => {
    const ref = await waiting();
    const run = await runOf(ref);
    await system((tx) =>
      tx
        .update(botRuns)
        .set({ state: { ...(run?.state as RunState), httpCalls: 20 } })
        .where(eq(botRuns.id, ref.runId)),
    );
    expect((await prepare(ref)).kind).toBe('done');
    expect((await runOf(ref))?.endReason).toBe('loop');
  });
});

describe('groups (19)', () => {
  it('a group run calls and answers in the group', async () => {
    const jid = `1203630000${20_000 + ++seq}@g.us`;
    const inGroup = (text: string) =>
      customer(text, {
        chatJid: jid,
        sender: {
          jid: '111111111111111@lid',
          altJid: '5511911110000@s.whatsapp.net',
          pushName: 'Ana do grupo',
        },
      });
    await inGroup('bom dia');
    const [g] = await system((tx) => tx.select().from(waGroups).where(eq(waGroups.jid, jid)));
    const [c] = await system((tx) =>
      tx
        .select()
        .from(conversations)
        .where(eq(conversations.groupId, g?.id as string)),
    );
    await inX((tx) =>
      saveGroupBot(tx, actor, c?.id as string, {
        agentId: id.flow,
        keywords: ['pedido'],
        participantMode: 'all',
        participants: [],
      }),
    );
    await system((tx) =>
      tx
        .update(waGroups)
        .set({ botSince: new Date(Date.now() - 3600_000) })
        .where(eq(waGroups.jid, jid)),
    );
    const { out } = await inGroup('pedido');
    const http = out.schedule.http;
    if (!http) throw new Error('no call queued');
    const ref = { ...http, agencyId: id.agency, companyId: id.x };
    expect((await prepare(ref)).kind).toBe('call');
    expect((await inGroup('e aí?')).out.sends).toEqual([]);
    const done = await applyHttpTurn(app.db, ref, 'busca', good);
    expect(done.sends.map((s) => s.to)).toEqual([jid]);
  });
});

it('keeps contacts clean of the call values', async () => {
  const rows = await system((tx) => tx.select().from(contacts));
  expect(JSON.stringify(rows)).not.toContain('pago');
});
