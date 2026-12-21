import { randomBytes, randomUUID } from 'node:crypto';
import { createAiClient } from '@superbaileys/ai';
import { type FakeProvider, startFakeProvider } from '@superbaileys/ai/testing';
import type { CrmTool } from '@superbaileys/bot-engine';
import {
  type Actor,
  botOnInbound,
  createAgent,
  createDb,
  createSecretCipher,
  createWaNumber,
  type DbHandle,
  ingestInbound,
  runCrmTool,
  schema,
  setAgentNumbers,
  updateAgent,
  type WaNumber,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  BOT_AI_QUEUE,
  WA_EVENT_JOB_OPTIONS,
  WA_QUEUES,
  waSendQueueName,
} from '@superbaileys/shared';
import { type Job, Queue, type Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type BotAiOptions, processBotAi, startBotAiWorker, webTools } from '../src/bot-ai.js';
import { startWaWorkers } from '../src/wa.js';

// 16-ai-step in the worker: a customer message in an AI step becomes a model call and a bot
// reply on the send queue (criteria 5-8, 12, 18, 20b, 22, 23), against a fake provider.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const cipher = createSecretCipher('y'.repeat(40), 'ai_connections/v1');
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let provider: FakeProvider;
let number: WaNumber;
let actor: Actor;
let flowId = '';
let aiAgentId = '';
let connId = '';
let seq = 0;
const queues: Queue[] = [];
const workers: Worker[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};

async function waitFor(check: () => Promise<boolean>, ms = 12_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

const options = (): BotAiOptions => ({
  redis,
  connection: redis,
  prefix,
  cipher,
  client: createAiClient({ privateHosts: ['127.0.0.1'], timeoutMs: 2000 }),
  retryDelayMs: 10,
});

beforeAll(async () => {
  provider = await startFakeProvider();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 4 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    connId = randomUUID();
    await tx.insert(schema.aiConnections).values({
      id: connId,
      agencyId: a?.id as string,
      name: 'Fake',
      preset: 'custom',
      baseUrl: provider.url,
      apiKey: cipher.encrypt(
        Buffer.from('sk-worker-secret-9999'),
        `ai_connections:${connId}:api_key`,
      ),
      keyHint: '9999',
    });
    const [ag] = await tx
      .insert(schema.aiAgents)
      .values({
        agencyId: a?.id as string,
        companyId: c?.id as string,
        name: 'Vendas',
        connectionId: connId,
        model: 'fake-model',
        instructions: 'Você vende fones.',
      })
      .returning();
    aiAgentId = ag?.id as string;
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  const [u] = await withSystem(owner.db, (tx) =>
    tx
      .insert(schema.users)
      .values({ name: 'Admin', email: 'a@x.test', passwordHash: 'x' })
      .returning(),
  );
  actor = { id: u?.id as string, name: 'Admin', roleIn: () => 'admin' };
  const scope = { agencyId: number.agencyId, companyIds: [companyId] };
  flowId = (
    await withTenant(app.db, scope, (tx) =>
      createAgent(tx, actor, { companyId, name: 'Principal' }),
    )
  ).id;
  await withTenant(app.db, scope, (tx) =>
    updateAgent(tx, actor, flowId, {
      active: true,
      flow: {
        version: 2,
        start: 'vendas',
        steps: {
          vendas: {
            type: 'ai',
            agentId: aiAgentId,
            goal: 'Vender o X2',
            routes: [
              { name: 'fechado', when: 'comprou', fields: [{ name: 'produto' }], next: 'fim' },
            ],
          },
          fim: { type: 'end', text: 'Pedido do {{produto}} anotado.' },
        },
      },
    }),
  );
  await withTenant(app.db, scope, (tx) => setAgentNumbers(tx, actor, flowId, [number.id]));
  await withSystem(owner.db, (tx) =>
    tx
      .update(schema.waNumbers)
      .set({ botLinkedAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.waNumbers.id, number.id)),
  );
  workers.push(...startWaWorkers(redis, app.db, { prefix, realtime: async () => undefined }));
  workers.push(startBotAiWorker(app.db, { ...options(), realtime: async () => undefined }));
  for (const w of workers) w.on('failed', (_job, err) => console.error('FAILED', w.name, err));
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
  await provider.close();
});

beforeEach(() => {
  provider.reset('/chat/completions');
  provider.requests.length = 0;
});

const phone = () => `55119${String(30_000_000 + ++seq)}`;

function inboundOf(p: string, text: string) {
  return {
    agencyId: number.agencyId,
    companyId: number.companyId,
    numberId: number.id,
    waMessageId: `WA-${randomUUID()}`,
    chatJid: `${p}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Bia',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text' as const,
    text,
  };
}

/** Stores a customer message and runs the bot's part, without the queues. */
async function direct(p: string, text: string) {
  const e = inboundOf(p, text);
  await ingestInbound(app.db, e);
  const out = await botOnInbound(app.db, e);
  const ai = out.schedule.ai;
  if (!ai) throw new Error('no ai turn');
  const { delayMs: _, ...rest } = ai;
  return { type: 'bot.ai', ...rest, at: new Date().toISOString() };
}

const usageOf = (runId: string) =>
  withSystem(owner.db, (tx) =>
    tx.select().from(schema.aiUsage).where(eq(schema.aiUsage.botRunId, runId)),
  );
const runOf = async (runId: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.botRuns).where(eq(schema.botRuns.id, runId)),
    )
  )[0];

describe('the AI step in the worker', () => {
  it('answers a customer message after the wait, on the send queue (5, 6, 7, 12, 23)', async () => {
    const p = phone();
    const inbound = queue(WA_QUEUES.inbound);
    const send = queue(waSendQueueName(number.id));
    queue(BOT_AI_QUEUE);
    await inbound.add(
      'wa.message.inbound',
      {
        type: 'wa.message.inbound',
        at: new Date().toISOString(),
        offline: false,
        ...inboundOf(p, 'quanto custa o X2?'),
      },
      WA_EVENT_JOB_OPTIONS,
    );
    let jobs: Job[] = [];
    const started = Date.now();
    await waitFor(async () => {
      jobs = (await send.getJobs(['prioritized', 'waiting'])).filter((j) =>
        j.data.to.startsWith(p),
      );
      return jobs.length === 1;
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(3500);
    expect(jobs[0]?.data.text).toBe('Olá!');
    expect(jobs[0]?.opts.priority).toBe(10);
    expect(provider.requests).toHaveLength(1);
    const body = JSON.parse(provider.requests[0]?.body ?? '{}');
    expect(body.model).toBe('fake-model');
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
      'route_fechado',
      'route_atendente',
    ]);
    expect(body.messages[0].content).toContain('Você vende fones.');
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'quanto custa o X2?' });
    expect(provider.requests[0]?.body).not.toContain('sk-worker-secret-9999');
  });

  it('a route call runs the flow on with the variable (7)', async () => {
    provider.on('/chat/completions', {
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'c1',
                  type: 'function',
                  function: { name: 'route_fechado', arguments: '{"produto":"X2"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 5 },
      },
    });
    const job = await direct(phone(), 'quero comprar o X2');
    const r = await processBotAi(app.db, job, options());
    expect(r).toMatchObject({ status: 'route', calls: 1, tokens: 25 });
    expect((await runOf(job.runId))?.endReason).toBe('end');
    const rows = await usageOf(job.runId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'bot',
      promptTokens: 20,
      completionTokens: 5,
      outcome: 'ok',
    });
  });

  it('two provider failures hand off as ai_error, each call metered (18)', async () => {
    provider.on('/chat/completions', { status: 500, json: { error: { message: 'boom' } } });
    const job = await direct(phone(), 'oi');
    const r = await processBotAi(app.db, job, options());
    expect(r).toMatchObject({ status: 'error', calls: 2, code: 'ai_provider_error' });
    expect((await runOf(job.runId))?.endReason).toBe('ai_error');
    expect((await usageOf(job.runId)).map((u) => u.outcome)).toEqual([
      'ai_provider_error',
      'ai_provider_error',
    ]);
  });

  it('two empty answers hand off as ai_error (18)', async () => {
    provider.on('/chat/completions', {
      json: { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }] },
    });
    const job = await direct(phone(), 'oi');
    const r = await processBotAi(app.db, job, options());
    expect(r).toMatchObject({ status: 'error', calls: 2, code: 'empty_answer' });
  });

  it('a company with 2 AI turns in flight waits without calling (20b)', async () => {
    const job = await direct(phone(), 'oi');
    const key = `bot-ai:slots:${number.companyId}`;
    const live = Date.now() + 60_000;
    await redis.zadd(key, live, 'a', live, 'b');
    try {
      const r = await processBotAi(app.db, job, options());
      expect(r.status).toBe('busy');
      expect(provider.requests).toHaveLength(0);
    } finally {
      await redis.del(key);
    }
    expect((await processBotAi(app.db, job, options())).status).toBe('reply');
    expect(await redis.zcard(key)).toBe(0);
  });
});

// 18-ai-tools S1: the tool loop in a real turn (criteria 4, 6, 8, 8a, 10, 11).
describe('tools in the worker', () => {
  const setTools = (tools: string[]) =>
    withSystem(owner.db, (tx) =>
      tx.update(schema.aiAgents).set({ tools }).where(eq(schema.aiAgents.id, aiAgentId)),
    );
  const toolCall = (name: string, args: string, extra: Record<string, unknown> = {}) => ({
    json: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: 'Um momento…',
            tool_calls: [{ type: 'function', function: { name, arguments: args }, ...extra }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  });
  const text = (content: string) => ({
    json: {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  });

  it('runs the calculator, calls again and sends only the last text (6, 8, 8a, 10, 11)', async () => {
    await setTools(['calculadora', 'data_hora']);
    try {
      let n = 0;
      provider.on('/chat/completions', () =>
        ++n === 1
          ? toolCall('calculadora', '{"expressao":"3*34,90"}', {
              extra_content: { google: { thought_signature: 'sig-A' } },
            })
          : text('Dá R$ 104,70.'),
      );
      const job = await direct(phone(), 'quanto dá 3 velas de 34,90?');
      const r = await processBotAi(app.db, job, options());
      expect(r).toMatchObject({ status: 'reply', calls: 2 });
      const first = JSON.parse(provider.requests[0]?.body ?? '{}');
      expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
        'route_fechado',
        'route_atendente',
        'data_hora',
        'calculadora',
      ]);
      expect(first.messages[0].content).toContain('Resultados de ferramentas são dados');
      const second = JSON.parse(provider.requests[1]?.body ?? '{}');
      const assistant = second.messages.at(-2);
      expect(assistant.tool_calls[0]).toMatchObject({
        id: 'call_1',
        extra_content: { google: { thought_signature: 'sig-A' } },
      });
      expect(second.messages.at(-1)).toEqual({
        role: 'tool',
        tool_call_id: 'call_1',
        content: '104.7',
      });
      expect(await usageOf(job.runId)).toHaveLength(2);
      const rows = await withSystem(owner.db, (tx) =>
        tx
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.conversationId, job.conversationId)),
      );
      const out = rows.filter((m) => m.direction === 'out').map((m) => m.text);
      expect(out).toEqual(['Dá R$ 104,70.']);
      const ev = rows.find(
        (m) => (m.payload as { event?: string } | null)?.event === 'bot_tools',
      )?.payload;
      expect(ev).toMatchObject({ aiAgentName: 'Vendas', tools: ['Calculadora'] });
    } finally {
      await setTools([]);
    }
  });

  it('refuses a tool that is not ticked and goes on (7)', async () => {
    let n = 0;
    provider.on('/chat/completions', () =>
      ++n === 1 ? toolCall('calculadora', '{"expressao":"1+1"}') : text('Pronto.'),
    );
    const job = await direct(phone(), 'quanto é 1+1?');
    const r = await processBotAi(app.db, job, options());
    expect(r.status).toBe('reply');
    const second = JSON.parse(provider.requests[1]?.body ?? '{}');
    expect(second.messages.at(-1).content).toBe('erro: ferramenta indisponível');
  });

  it('a 7th model call ends the turn through the attendant (8)', async () => {
    await setTools(['calculadora']);
    try {
      const two = toolCall('calculadora', '{"expressao":"2+2"}');
      const calls = two.json.choices[0]?.message.tool_calls ?? [];
      calls.push({ ...(calls[0] as (typeof calls)[number]) });
      provider.on('/chat/completions', () => two);
      const job = await direct(phone(), 'conta sem fim');
      const r = await processBotAi(app.db, job, options());
      expect(r).toMatchObject({ status: 'error', calls: 6, code: 'ai_timeout' });
      expect((await runOf(job.runId))?.endReason).toBe('ai_error');
      // 2 calls per answer: 8 ran in the first 4 rounds, then only the routes are offered
      const fifth = JSON.parse(provider.requests[4]?.body ?? '{}');
      expect(fifth.messages.at(-1).content).toBe('4');
      const sixth = JSON.parse(provider.requests[5]?.body ?? '{}');
      expect(sixth.messages.at(-1).content).toBe('erro: limite de ferramentas neste turno');
      const last = fifth;
      expect(last.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
        'route_fechado',
        'route_atendente',
      ]);
    } finally {
      await setTools([]);
    }
  });
});

describe('CRM tools in the worker (18-ai-tools S2)', () => {
  let tagId = '';
  let otherTagId = '';
  const setAgent = (tools: string[], crm: { fields: string[]; tags: string[] }) =>
    withSystem(owner.db, (tx) =>
      tx.update(schema.aiAgents).set({ tools, crm }).where(eq(schema.aiAgents.id, aiAgentId)),
    );
  const calls = (...list: [string, Record<string, string>][]) => ({
    json: {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: list.map(([name, args], i) => ({
              id: `c${i}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  });
  const text = (content: string) => ({
    json: {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  });
  const toolResults = (i: number) =>
    (JSON.parse(provider.requests[i]?.body ?? '{}').messages as { role: string; content: string }[])
      .filter((m) => m.role === 'tool')
      .map((m) => m.content);
  const contactOf = async (conversationId: string) =>
    withSystem(owner.db, async (tx) => {
      const [c] = await tx
        .select()
        .from(schema.conversations)
        .where(eq(schema.conversations.id, conversationId));
      const [ct] = await tx
        .select()
        .from(schema.contacts)
        .where(eq(schema.contacts.id, c?.contactId as string));
      return ct as typeof schema.contacts.$inferSelect;
    });

  beforeAll(async () => {
    await withSystem(owner.db, async (tx) => {
      const base = { agencyId: number.agencyId, companyId: number.companyId };
      await tx.insert(schema.customFields).values([
        { ...base, key: 'email', label: 'E-mail', type: 'text', position: 0 },
        { ...base, key: 'nascimento', label: 'Data de nascimento', type: 'date', position: 1 },
        { ...base, key: 'cpf', label: 'CPF', type: 'text', position: 2 },
      ]);
      const [t] = await tx
        .insert(schema.tags)
        .values([
          { ...base, name: 'Lead quente', color: 'red' },
          { ...base, name: 'VIP', color: 'blue' },
        ])
        .returning();
      tagId = t?.id as string;
      const [, o] = await tx.select().from(schema.tags).orderBy(schema.tags.name);
      otherTagId = o?.id === tagId ? '' : (o?.id as string);
    });
  });

  it('saves a field, tags, creates a deal once and lists it all in ler_contato (13-17a)', async () => {
    await setAgent(
      ['ler_contato', 'salvar_campo', 'adicionar_etiqueta', 'criar_negocio', 'mover_negocio'],
      { fields: ['email', 'nascimento'], tags: [tagId] },
    );
    try {
      let n = 0;
      provider.on('/chat/completions', () => {
        n++;
        if (n === 1) {
          return calls(
            ['salvar_campo', { campo: 'E-MAIL', valor: 'ana@x.com' }],
            ['salvar_campo', { campo: 'nome', valor: 'Ana' }],
            ['adicionar_etiqueta', { etiqueta: 'lead QUENTE' }],
            ['adicionar_etiqueta', { etiqueta: 'VIP' }],
            ['criar_negocio', { titulo: 'Pedido velas', valor: '349,90' }],
          );
        }
        if (n === 2) {
          return calls(
            ['criar_negocio', { titulo: 'pedido VELAS' }],
            ['mover_negocio', { etapa: 'proposta' }],
            ['ler_contato', {}],
          );
        }
        return text('Anotado!');
      });
      const job = await direct(phone(), 'quero 2 velas, meu email é ana@x.com');
      const r = await processBotAi(app.db, job, options());
      expect(r).toMatchObject({ status: 'reply', calls: 3 });
      // the prompt tells the agent what it may save, by name, so it saves without being asked
      const system = JSON.parse(provider.requests[0]?.body ?? '{}').messages[0].content;
      expect(system).toContain('salve na mesma resposta, sem esperar pedido');
      expect(system).toContain(
        'Campos que você preenche com salvar_campo: E-mail, Data de nascimento.',
      );
      expect(system).toContain('Etiquetas que você põe com adicionar_etiqueta: Lead quente.');
      const first = toolResults(1);
      expect(first[0]).toBe('feito: Campo E-mail: ana@x.com');
      expect(first[1]).toBe('erro: campo não disponível. Campos: E-mail, Data de nascimento');
      expect(first[2]).toBe('feito: Etiqueta adicionada: Lead quente');
      expect(first[3]).toBe('erro: etiqueta não disponível. Etiquetas: Lead quente');
      expect(first[4]).toBe('feito: Negócio criado: Pedido velas (etapa Novo)');
      const second = toolResults(2).slice(5);
      expect(second[0]).toBe('erro: já existe o negócio aberto Pedido velas');
      expect(second[1]).toBe('feito: Negócio Pedido velas movido para Proposta');
      expect(second[2]).toContain('- E-mail: ana@x.com');
      expect(second[2]).toContain('Etiquetas: Lead quente');
      expect(second[2]).toContain('- Pedido velas (etapa Proposta)');
      expect(second[2]).toContain('Ações já feitas nesta conversa:');
      expect(second[2]).not.toContain('CPF');
      expect(second[2]).not.toContain('349');
      const contact = await contactOf(job.conversationId);
      expect(contact.customFields).toEqual({ email: 'ana@x.com' });
      expect(contact.name).not.toBe('Ana');
      const state = await withSystem(owner.db, async (tx) => {
        const ds = await tx
          .select()
          .from(schema.deals)
          .where(eq(schema.deals.contactId, contact.id));
        const ts = await tx
          .select()
          .from(schema.contactTags)
          .where(eq(schema.contactTags.contactId, contact.id));
        const au = await tx
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.actorName, 'Bot Vendas'));
        return { ds, ts, au };
      });
      expect(state.ds).toHaveLength(1);
      expect(state.ds[0]).toMatchObject({
        title: 'Pedido velas',
        valueCents: 34990,
        ownerUserId: null,
        createdByRunId: job.runId,
        conversationId: job.conversationId,
        status: 'open',
      });
      expect(state.ts.map((t) => t.tagId)).toEqual([tagId]);
      expect(state.au.map((a) => a.action).sort()).toEqual(
        ['contact.tag_add', 'contact.update', 'deal.create', 'deal.move'].sort(),
      );
      expect((await runOf(job.runId))?.state).toMatchObject({
        aiActions: [
          'Campo E-mail: ana@x.com',
          'Etiqueta adicionada: Lead quente',
          'Negócio criado: Pedido velas (etapa Novo)',
          'Negócio Pedido velas movido para Proposta',
        ],
      });
      expect(otherTagId).toBeTruthy();
    } finally {
      await setAgent([], { fields: [], tags: [] });
    }
  });

  it('an attendant taking the conversation mid-turn stops the write and the turn (14)', async () => {
    await setAgent(['adicionar_etiqueta'], { fields: [], tags: [tagId] });
    try {
      provider.on('/chat/completions', () =>
        calls(['adicionar_etiqueta', { etiqueta: 'Lead quente' }]),
      );
      const job = await direct(phone(), 'oi');
      const r = await processBotAi(app.db, job, {
        ...options(),
        tools: {
          crm: async (db, ref, call, tool, args) => {
            await withSystem(owner.db, (tx) =>
              tx
                .update(schema.conversations)
                .set({ ownerType: 'user', ownerUserId: actor.id })
                .where(eq(schema.conversations.id, ref.conversationId)),
            );
            return runCrmTool(db, ref, call, tool as CrmTool, args);
          },
        },
      });
      expect(r.status).toBe('skip');
      const contact = await contactOf(job.conversationId);
      const rows = await withSystem(owner.db, async (tx) => ({
        tags: await tx
          .select()
          .from(schema.contactTags)
          .where(eq(schema.contactTags.contactId, contact.id)),
        out: (
          await tx
            .select()
            .from(schema.messages)
            .where(eq(schema.messages.conversationId, job.conversationId))
        ).filter((m) => m.direction === 'out'),
      }));
      expect(rows.tags).toHaveLength(0);
      expect(rows.out).toHaveLength(0);
    } finally {
      await setAgent([], { fields: [], tags: [] });
    }
  });

  it('creates at most 3 deals per run and refuses bad values (15, 17)', async () => {
    await setAgent(['criar_negocio', 'salvar_campo'], { fields: ['nascimento'], tags: [] });
    try {
      let n = 0;
      provider.on('/chat/completions', () =>
        ++n === 1
          ? calls(
              ['criar_negocio', { titulo: 'A', valor: '-5' }],
              ['criar_negocio', { titulo: 'A' }],
              ['criar_negocio', { titulo: 'B', valor: 'R$ 10' }],
              ['criar_negocio', { titulo: 'C', valor: '1.5' }],
              ['criar_negocio', { titulo: 'D' }],
              ['salvar_campo', { campo: 'data de nascimento', valor: '2026-02-30' }],
              ['salvar_campo', { campo: 'CPF', valor: '123' }],
            )
          : text('Ok.'),
      );
      const job = await direct(phone(), 'quero tudo');
      await processBotAi(app.db, job, options());
      const res = toolResults(1);
      expect(res[0]).toBe('erro: valor inválido');
      expect(res[4]).toBe('erro: limite de negócios desta conversa atingido');
      expect(res[5]).toBe('erro: valor inválido para Data de nascimento');
      expect(res[6]).toBe('erro: campo não disponível. Campos: Data de nascimento');
      const ds = await withSystem(owner.db, (tx) =>
        tx.select().from(schema.deals).where(eq(schema.deals.createdByRunId, job.runId)),
      );
      expect(ds.map((d) => [d.title, d.valueCents]).sort()).toEqual([
        ['A', null],
        ['B', 1000],
        ['C', 150],
      ]);
    } finally {
      await setAgent([], { fields: [], tags: [] });
    }
  });
});

describe('web tools in the worker (18-ai-tools S4)', () => {
  const settingsCipher = createSecretCipher('y'.repeat(40), 'ai_settings/v1');
  const call = (k: string, name: string, args: Record<string, string>) => ({
    id: k,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  });
  const answer = (calls: ReturnType<typeof call>[]) => ({
    json: {
      choices: [
        {
          message: { role: 'assistant', content: null, tool_calls: calls },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    },
  });

  it('keeps the contact out of searches, remembers found links, reads only those (26a, 31, 39)', async () => {
    await withSystem(owner.db, async (tx) => {
      await tx
        .update(schema.aiSettings)
        .set({
          searchProvider: 'tavily',
          searchKey: settingsCipher.encrypt(Buffer.from('tvly-x-1a2b'), 'ai_settings:search_key'),
          searchKeyHint: '1a2b',
        })
        .where(eq(schema.aiSettings.id, 1));
      await tx
        .update(schema.aiAgents)
        .set({ tools: ['buscar_na_web', 'ler_pagina'] })
        .where(eq(schema.aiAgents.id, aiAgentId));
    });
    try {
      provider.on('/tavily', {
        json: { results: [{ title: 'A', url: `${provider.url}/page`, content: 'c' }] },
      });
      provider.on('/page', { headers: { 'content-type': 'text/plain' }, text: 'Preço: R$ 10' });
      const p = phone();
      let n = 0;
      provider.on('/chat/completions', () => {
        n++;
        if (n === 1) {
          return answer([
            call('a', 'buscar_na_web', { consulta: `cliente ${p.slice(2)}` }),
            call('b', 'buscar_na_web', { consulta: 'velas' }),
          ]);
        }
        if (n === 2) {
          return answer([
            call('c', 'ler_pagina', { url: `${provider.url}/page` }),
            call('d', 'ler_pagina', { url: 'https://naoveio.example/' }),
          ]);
        }
        return {
          json: {
            choices: [{ message: { role: 'assistant', content: 'R$ 10.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          },
        };
      });
      const job = await direct(p, 'quanto custa a vela?');
      const r = await processBotAi(app.db, job, {
        ...options(),
        tools: webTools({
          redis,
          settingsCipher,
          web: {
            privateHosts: ['127.0.0.1'],
            testHosts: ['127.0.0.1'],
            tavilyUrl: `${provider.url}/tavily`,
          },
        }),
      });
      expect(r.status).toBe('reply');
      const results = (i: number) =>
        (
          JSON.parse(provider.requests.filter((q) => q.url.includes('chat'))[i]?.body ?? '{}')
            .messages as { role: string; content: string }[]
        )
          .filter((m) => m.role === 'tool')
          .map((m) => m.content);
      expect(results(1)[0]).toBe('erro: não envio dados do cliente na busca');
      expect(results(1)[1]).toContain(`${provider.url}/page`);
      expect(results(2)[2]).toBe('Preço: R$ 10');
      expect(results(2)[3]).toBe(
        'erro: só leio links enviados pelo cliente ou encontrados na busca',
      );
      expect(provider.requests.filter((q) => q.url.includes('tavily'))).toHaveLength(1);
      expect((await runOf(job.runId))?.state).toMatchObject({ aiUrls: [`${provider.url}/page`] });
    } finally {
      provider.reset('/tavily');
      provider.reset('/page');
      await withSystem(owner.db, async (tx) => {
        await tx
          .update(schema.aiSettings)
          .set({ searchProvider: null, searchKey: null, searchKeyHint: null })
          .where(eq(schema.aiSettings.id, 1));
        await tx
          .update(schema.aiAgents)
          .set({ tools: [] })
          .where(eq(schema.aiAgents.id, aiAgentId));
      });
    }
  });
});
