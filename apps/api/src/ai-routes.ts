import {
  type AiClient,
  AiError,
  type BotTurnInput,
  type CallUsage,
  CHECK_MAX_MS,
  type Connection,
  PRESETS,
  runBotTurn,
  runToolLoop,
  TURN_LIMITS,
} from '@superbaileys/ai';
import {
  crmMemoryOf,
  currentCall,
  currentToolIds,
  DISCRETION_NOTICE,
  extrasParts,
  isRouteCall,
  linksIn,
  maskSecrets,
  readAiAnswer,
} from '@superbaileys/bot-engine';
import {
  type AiActor,
  type AiConfig,
  type AiSettingsRow,
  type AuthCipher,
  assertWithinBudget,
  checkAgentDraft,
  checkAgentMcp,
  checkAgentTools,
  checkTokensLeft,
  checkTranscript,
  createAiAgent,
  createConnection,
  createSkill,
  deleteAiAgent,
  deleteConnection,
  deleteSkill,
  duplicateAiAgent,
  fillLoop,
  getAiAgent,
  getAiAutofill,
  getSkill,
  InboxError,
  listAiAgents,
  listConnections,
  listSkills,
  type McpEntry,
  MODELS_SHOWN,
  mcpSetup,
  prepareSimAi,
  putAiAutofill,
  readAiSettings,
  readFill,
  readHidden,
  recordUsage,
  saveKnownImageModels,
  searchKnowledge,
  simSecrets,
  simulateAiChoice,
  simulateDealFill,
  simulateLoopEnd,
  skillsByIds,
  type Tx,
  toolCatalog,
  toolSetup,
  updateAiAgent,
  updateConnection,
  updateSkill,
  usageReport,
  useConnection,
  usedThisMonth,
} from '@superbaileys/db';
import { takeSlot } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { createTestMcp, type McpOpen } from './ai-mcp-test.js';
import { type TestToolIo, testExecutor, toolLines, withDetails } from './ai-tools-exec.js';
import { simulateBody } from './bot-routes.js';
import type { Auth } from './session.js';

// AI connections, AI agents and "Test" (13-ai-agents, AD-034). Rules live in `@superbaileys/db`
// ai.ts and `@superbaileys/ai`; these parse, scope (AD-018), rate-limit and make the provider call
// outside any transaction.

export interface AiRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  redis: Redis;
  cfg: AiConfig;
  client: AiClient;
  /** The client's `AI_TIMEOUT_MS`: an in-flight slot outlives the longest test call. */
  timeoutMs: number;
  /** "Read page" and "Web search" of "Test" (18-ai-tools S4); absent = unavailable. */
  testToolIo?: (companyId: string, links: string[], settings: AiSettingsRow) => TestToolIo;
  /** 35-mcp-servers: the header key of MCP servers; absent = MCP tools are only simulated. */
  mcpCipher?: AuthCipher;
  /** Tests only: an MCP session against a local server. */
  mcpOpen?: McpOpen;
}

const UNAVAILABLE_IO: TestToolIo = {
  readPage: async () => ({ content: 'erro: ferramenta indisponível', ok: false }),
  search: async () => ({ content: 'erro: ferramenta indisponível', ok: false }),
};

/** Test calls per company per minute (criterion 23) and in flight per company (criterion 35). */
export const TEST_PER_MINUTE = 20;
export const TEST_IN_FLIGHT = 3;
/** "Test" of connections per agency per minute. */
export const CONNECTION_TESTS_PER_MINUTE = 20;
/** Model lists per user and per agency per minute (21-ai-review-fixes criterion 8). */
export const MODEL_LISTS_PER_USER_MINUTE = 30;
export const MODEL_LISTS_PER_AGENCY_MINUTE = 120;

const uuid = z.string().uuid();
const presetId = z.string().max(40);
const connectionBody = z
  .object({
    name: z.string().max(1000),
    preset: presetId,
    baseUrl: z.string().max(2000).optional(),
    apiKey: z.string().max(5000).nullable().optional(),
    defaultModel: z.string().max(1000).nullable().optional(),
    monthlyTokensPerCompany: z.number().optional(),
    monthlyAudioMinutesPerCompany: z.number().optional(),
    // the rule of the list answers for its size and names (76-ai-vision criterion 2)
    imageModels: z.array(z.string().max(1000)).max(1000).optional(),
  })
  .strict();
const connectionPatch = z
  .object({
    name: z.string().max(1000).optional(),
    baseUrl: z.string().max(2000).optional(),
    apiKey: z.string().max(5000).nullable().optional(),
    defaultModel: z.string().max(1000).nullable().optional(),
    monthlyTokensPerCompany: z.number().optional(),
    monthlyAudioMinutesPerCompany: z.number().optional(),
    // the rule of the list answers for its size and names (76-ai-vision criterion 2)
    imageModels: z.array(z.string().max(1000)).max(1000).optional(),
  })
  .strict();
const usageQuery = z.object({ month: z.string().max(7).optional() });
const listQuery = z.object({ companyId: uuid.optional() });
const newAgent = z.object({ companyId: uuid, name: z.string().max(1000) }).strict();
const mcpPick = z
  .object({
    serverId: z.string().max(100),
    global: z.boolean(),
    tool: z.string().max(200),
    // 56-bot-reevaluate: when a write runs in a planned turn
    runMode: z.enum(['now', 'after_send']).optional(),
  })
  .strict();
const agentPatch = z
  .object({
    name: z.string().max(1000).optional(),
    connectionId: uuid.optional(),
    model: z.string().max(1000).optional(),
    instructions: z.string().max(100_000).optional(),
    temperature: z.number().nullable().optional(),
    maxTokens: z.number().optional(),
    tools: z.array(z.string().max(100)).max(100).transform(currentToolIds).optional(),
    toolsOff: z.array(z.string().max(100)).max(100).transform(currentToolIds).optional(),
    crm: z
      .object({
        fields: z.array(z.string().max(200)).max(500),
        tags: z.array(z.string().max(100)).max(500),
        dealFields: z.array(z.string().max(200)).max(500).optional(),
      })
      .strict()
      .optional(),
    skillIds: z.array(z.string().max(100)).max(100).optional(),
    mcpTools: z.array(mcpPick).max(200).optional(),
    readImages: z.boolean().optional(),
    checkReplies: z.boolean().optional(),
  })
  .strict();
const testBody = z
  .object({
    companyId: uuid,
    agentId: uuid.optional(),
    agent: z
      .object({
        connectionId: uuid,
        model: z.string().max(1000),
        instructions: z.string().max(100_000),
        temperature: z.number().nullable(),
        maxTokens: z.number(),
        tools: z.array(z.string().max(100)).max(100).transform(currentToolIds).default([]),
        toolsOff: z.array(z.string().max(100)).max(100).transform(currentToolIds).default([]),
        dealFields: z.array(z.string().max(200)).max(500).default([]),
        skillIds: z.array(z.string().max(100)).max(100).default([]),
        mcpTools: z.array(mcpPick).max(200).default([]),
        checkReplies: z.boolean().default(true),
      })
      .strict(),
    messages: z
      .array(
        z
          .object({ role: z.enum(['user', 'assistant']), content: z.string().max(100_000) })
          .strict(),
      )
      .max(1000),
  })
  .strict();

const simAiBody = simulateBody
  .omit({ text: true })
  .extend({
    state: simulateBody.shape.state.unwrap(),
    transcript: z
      .array(
        z.object({ role: z.enum(['customer', 'bot']), text: z.string().max(100_000) }).strict(),
      )
      .max(1000),
  })
  .strict();

const skillBody = z
  .object({
    companyId: z.string().uuid(),
    name: z.string().max(1000),
    when: z.string().max(5000),
    content: z.string().max(100_000),
  })
  .strict();
const autofillBody = z.object({ enabled: z.boolean() }).strict();
const skillPatch = skillBody.omit({ companyId: true }).partial().strict();

const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function actorOf(auth: Auth): AiActor {
  const agencyId = auth.access.activeAgencyId;
  if (!agencyId) throw new InboxError(404, 'not_found');
  return {
    id: auth.actor.id,
    name: auth.actor.name,
    agencyId,
    isMaster: auth.access.isMaster,
    roleIn: auth.actor.roleIn,
  };
}

const companyIdsOf = (auth: Auth) => auth.access.companies.map((c) => c.id);

/** A fixed window counter; true when the call is within `limit` for the current minute. */
export async function withinRate(redis: Redis, key: string, limit: number): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const k = `${key}:${minute}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 70);
  return n <= limit;
}

/** How long a test call's slot can live: the loop's deadline, one last call, a margin (21 criterion 3). */
export const testSlotLifetimeMs = (timeoutMs: number) =>
  TURN_LIMITS.deadlineMs + timeoutMs + 60_000 + CHECK_MAX_MS;

const aiFailure = (err: unknown) => {
  if (err instanceof AiError) return err.toJSON();
  throw err;
};

export function registerAiRoutes(app: FastifyInstance, c: AiRouteContext): void {
  const { authed, scoped, idParam, redis, cfg, client } = c;
  const toolIo = (companyId: string, links: string[], settings: AiSettingsRow) =>
    c.testToolIo ? c.testToolIo(companyId, links, settings) : UNAVAILABLE_IO;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  /** The provider's models; what it says about images is kept (76-ai-vision criterion 11). */
  const describeModels = async (auth: Auth, id: string, conn: Connection) => {
    const list = await client.describeModels(conn);
    const { images } = list;
    if (images) {
      await scoped(auth, (tx) => saveKnownImageModels(tx, actorOf(auth), id, conn.baseUrl, images));
    }
    return list;
  };

  // ---------------------------------------------------------------- connections (S1)

  // The form's preset list (criterion 2): one source for labels and base URLs.
  app.get(
    '/ai-presets',
    authed(async () =>
      PRESETS.map((p) => ({
        id: p.id,
        label: p.label,
        baseUrl: p.baseUrl,
        ...(p.baseUrlHint ? { baseUrlHint: p.baseUrlHint } : {}),
      })),
    ),
  );

  app.get(
    '/ai-connections',
    authed(async (_req, _reply, auth) =>
      scoped(auth, (tx) => listConnections(tx, actorOf(auth), cfg, companyIdsOf(auth))),
    ),
  );

  app.post(
    '/ai-connections',
    authed(async (req, reply, auth) => {
      const body = parse(connectionBody, req.body);
      const item = await scoped(auth, (tx) => createConnection(tx, actorOf(auth), cfg, body));
      return reply.code(201).send(item);
    }),
  );

  app.patch(
    '/ai-connections/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = defined(parse(connectionPatch, req.body));
      const { item, keyDropped } = await scoped(auth, (tx) =>
        updateConnection(tx, actorOf(auth), cfg, id, body),
      );
      return { ...item, keyDropped };
    }),
  );

  app.delete(
    '/ai-connections/:id',
    authed(async (req, reply, auth) => {
      await scoped(auth, (tx) => deleteConnection(tx, actorOf(auth), idParam(req)));
      return reply.code(204).send();
    }),
  );

  // "Test" a connection (criterion 7): the list of models, or a one-token chat.
  app.post(
    '/ai-connections/:id/test',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const id = idParam(req);
      let used: Awaited<ReturnType<typeof useConnection>>;
      try {
        used = await scoped(auth, (tx) =>
          useConnection(tx, a, cfg, id, { masterOnly: true, companyIds: [] }),
        );
      } catch (err) {
        return aiFailure(err);
      }
      if (!(await withinRate(redis, `ai:conntest:${a.agencyId}`, CONNECTION_TESTS_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      try {
        const { models } = await describeModels(auth, id, used.conn);
        return {
          ok: true,
          via: 'models',
          count: models.length,
          models: models.slice(0, MODELS_SHOWN),
        };
      } catch (err) {
        if (!(err instanceof AiError) || err.code !== 'ai_models_unavailable')
          return aiFailure(err);
        if (!used.defaultModel) return err.toJSON();
      }
      try {
        await client.chat(used.conn, {
          model: used.defaultModel,
          messages: [{ role: 'user', content: 'ping' }],
          maxTokens: 1,
        });
        return { ok: true, via: 'chat', count: 0, models: [] };
      } catch (err) {
        return aiFailure(err);
      }
    }),
  );

  // The model picker of the agent editor (criterion 19).
  app.get(
    '/ai-connections/:id/models',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const id = idParam(req);
      try {
        const used = await scoped(auth, (tx) =>
          useConnection(tx, a, cfg, id, { masterOnly: false, companyIds: companyIdsOf(auth) }),
        );
        // the user's own limit first, so one user's refused calls never use up the agency's
        if (
          !(await withinRate(redis, `ai:models:user:${a.id}`, MODEL_LISTS_PER_USER_MINUTE)) ||
          !(await withinRate(
            redis,
            `ai:models:agency:${a.agencyId}`,
            MODEL_LISTS_PER_AGENCY_MINUTE,
          ))
        ) {
          throw new InboxError(429, 'models_rate_limited');
        }
        const { models, images } = await describeModels(auth, id, used.conn);
        return { ok: true, models: models.slice(0, 500), images };
      } catch (err) {
        return aiFailure(err);
      }
    }),
  );

  app.get(
    '/ai-usage',
    authed(async (req, _reply, auth) => {
      const q = parse(usageQuery, req.query);
      return scoped(auth, (tx) => usageReport(tx, actorOf(auth), q.month));
    }),
  );

  // ---------------------------------------------------------------- tools (18-ai-tools S1)

  app.get(
    '/ai-tools',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      const a = actorOf(auth);
      const companyId = q.companyId ?? auth.access.companies.find((co) => co.role === 'admin')?.id;
      if (!companyId) throw new InboxError(403, 'forbidden');
      const role = a.roleIn(companyId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      return scoped(auth, async (tx) =>
        toolCatalog(await readAiSettings(tx), (await readHidden(tx, a.agencyId)).tool),
      );
    }),
  );

  // ---------------------------------------------------------------- auto-fill switch (34 criterion 9)

  app.get(
    '/companies/:id/ai-autofill',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getAiAutofill(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.put(
    '/companies/:id/ai-autofill',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(autofillBody, req.body);
      return scoped(auth, (tx) => putAiAutofill(tx, actorOf(auth), id, body.enabled));
    }),
  );

  // ---------------------------------------------------------------- AI agents (S2)

  app.get(
    '/ai-agents',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      const companyId = q.companyId ?? auth.access.companies.find((co) => co.role === 'admin')?.id;
      if (!companyId) throw new InboxError(403, 'forbidden');
      return scoped(auth, (tx) => listAiAgents(tx, actorOf(auth), companyId));
    }),
  );

  app.post(
    '/ai-agents',
    authed(async (req, reply, auth) => {
      const body = parse(newAgent, req.body);
      const created = await scoped(auth, (tx) => createAiAgent(tx, actorOf(auth), body));
      return reply.code(201).send(created);
    }),
  );

  // Registered before `/ai-agents/:id`: "Test" (S3) with the draft as it is on screen.
  app.post(
    '/ai-agents/test',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const body = parse(testBody, req.body);
      const role = a.roleIn(body.companyId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      checkTranscript(body.messages);
      let prepared: {
        used: Awaited<ReturnType<typeof useConnection>>;
        agentId: string | null;
        model: string;
        setup: Awaited<ReturnType<typeof toolSetup>>;
        mcp: McpEntry[];
        checkTokens: number;
      };
      try {
        prepared = await scoped(auth, async (tx) => {
          const draft = await checkAgentDraft(tx, a, body.agent);
          const used = await useConnection(tx, a, cfg, draft.connectionId, {
            masterOnly: false,
            companyIds: companyIdsOf(auth),
          });
          await assertWithinBudget(tx, body.companyId, draft.connectionId, used.budget);
          const checkTokens = checkTokensLeft(
            used.budget,
            await usedThisMonth(tx, body.companyId, draft.connectionId),
          );
          let agentId: string | null = null;
          if (body.agentId) {
            const saved = await getAiAgent(tx, a, body.agentId).catch(() => null);
            if (saved && saved.companyId === body.companyId) agentId = saved.id;
          }
          const ids = await checkAgentTools(tx, body.companyId, {
            tools: body.agent.tools,
            toolsOff: body.agent.toolsOff,
            crm: { fields: [], tags: [], dealFields: [] },
            skillIds: body.agent.skillIds,
          });
          const skills = await skillsByIds(tx, body.companyId, ids);
          const setup = await toolSetup(tx, body.companyId, body.agent, skills, {
            dealFields: body.agent.dealFields,
          });
          // the draft's ticks as they are on screen; hidden or gone ones drop out (criterion 20)
          const owner = { agencyId: a.agencyId, companyId: body.companyId };
          const picks = await checkAgentMcp(tx, owner, body.agent.mcpTools, body.agent.mcpTools);
          const mcp = await mcpSetup(tx, owner, picks);
          setup.specs.push(...mcp.specs);
          setup.offered.push(...mcp.entries.map((e) => e.modelName));
          return { used, agentId, model: draft.model, setup, mcp: mcp.entries, checkTokens };
        });
      } catch (err) {
        return aiFailure(err);
      }
      if (!(await withinRate(redis, `ai:test:${body.companyId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `ai:test:slots:${body.companyId}`,
        TEST_IN_FLIGHT,
        testSlotLifetimeMs(c.timeoutMs),
      );
      if (!release) throw new InboxError(429, 'test_busy');
      const started = Date.now();
      const { agent } = body;
      const { setup } = prepared;
      const testMcp = createTestMcp({
        entries: prepared.mcp,
        cipher: c.mcpCipher,
        read: (fn) => scoped(auth, fn),
        ...(c.mcpOpen ? { open: c.mcpOpen } : {}),
      });
      const system = [
        agent.instructions.trim(),
        ...extrasParts({
          skills: setup.skills.map((sk) => ({ name: sk.name, when: sk.when })),
          tools: setup.offered.length > 0,
          memory: crmMemoryOf(setup.offered),
        }),
        DISCRETION_NOTICE,
      ].filter(Boolean);
      const messages = [
        { role: 'system' as const, content: system.join('\n\n') },
        ...body.messages,
      ];
      // the tester's own messages are the customer's for "Read page" (criterion 43)
      const links = body.messages
        .filter((m) => m.role === 'user')
        .flatMap((m) => linksIn(m.content));
      const usage = { promptTokens: 0, completionTokens: 0 };
      const knowledge = (q: string) => scoped(auth, (tx) => searchKnowledge(tx, body.companyId, q));
      const record = async (u: CallUsage) => {
        usage.promptTokens += u.promptTokens;
        usage.completionTokens += u.completionTokens;
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            agencyId: a.agencyId,
            companyId: body.companyId,
            agentId: prepared.agentId,
            connectionId: agent.connectionId,
            source: 'test',
            model: prepared.model,
            ...u,
          }),
        );
      };
      const loop = await runBotTurn({
        client,
        conn: prepared.used.conn,
        request: {
          model: prepared.model,
          messages,
          ...(agent.temperature !== null ? { temperature: agent.temperature } : {}),
          maxTokens: agent.maxTokens,
          tools: setup.specs,
        },
        isFinal: () => false,
        execute: testExecutor({
          offered: setup.offered,
          skills: setup.skills,
          timeZone: setup.timeZone,
          currency: setup.currency,
          io: withLinks(toolIo(body.companyId, links, setup.settings), links),
          knowledge: async (q) => ({ content: await knowledge(q), ok: true }),
          mcp: testMcp.exec,
        }),
        onCall: record,
        retryDelayMs: 0,
        testing: true,
        ...(agent.checkReplies
          ? { check: checkOf(prepared.checkTokens, prepared.mcp, knowledge, record) }
          : {}),
      }).finally(async () => {
        await testMcp.close();
        await release();
      });
      const durationMs = Date.now() - started;
      const tools = toolLines(loop.tools, testMcp.labels);
      if (loop.kind !== 'answer') {
        const code = loop.kind === 'error' ? loop.code : 'empty_answer';
        return {
          ...(loop.kind === 'error' && loop.error ? loop.error.toJSON() : { ok: false, code }),
          tools,
        };
      }
      const { answer, check } = loop;
      return {
        ok: true,
        reply: answer.text,
        finishReason: answer.finishReason,
        ...usage,
        durationMs,
        tools,
        ...(check ? { check } : {}),
      };
    }),
  );

  // The flow "Test" at an AI step (16-ai-step criteria 32, 33): the real model, the draft
  // flow, the saved AI agent; the same counters and budget as the agent "Test".
  app.post(
    '/bot-agents/simulate-ai',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const body = parse(simAiBody, req.body);
      const role = a.roleIn(body.companyId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      if (body.transcript.some((l) => !l.text.trim() || l.text.length > 4000)) {
        throw new InboxError(400, 'invalid_messages');
      }
      let call: Awaited<ReturnType<typeof prepareSimAi>>;
      try {
        call = await scoped(auth, (tx) =>
          prepareSimAi(tx, a, cfg, { ...body, companyIds: companyIdsOf(auth) }),
        );
      } catch (err) {
        return aiFailure(err);
      }
      // "Maximum AI answers" reached: "No decision" without a model call (review 4)
      if ('exhausted' in call) {
        const sim = await scoped(auth, (tx) =>
          simulateAiChoice(tx, auth.actor, body, { kind: 'no_decision' }, call.aiAgentName),
        );
        const ai = { agentName: call.aiAgentName, promptTokens: 0, completionTokens: 0 };
        return { ok: true, ...sim, ai: { ...ai, durationMs: 0 } };
      }
      if ('looped' in call) {
        const sim = await scoped(auth, (tx) => simulateLoopEnd(tx, auth.actor, body));
        const ai = { agentName: call.aiAgentName, promptTokens: 0, completionTokens: 0 };
        return { ok: true, ...sim, ai: { ...ai, durationMs: 0 } };
      }
      if ('noFill' in call) {
        const sim = await scoped(auth, (tx) =>
          simulateDealFill(tx, auth.actor, body, null, call.noFill),
        );
        const ai = { agentName: call.aiAgentName, promptTokens: 0, completionTokens: 0 };
        return { ok: true, ...sim, ai: { ...ai, durationMs: 0 } };
      }
      if (!(await withinRate(redis, `ai:test:${body.companyId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `ai:test:slots:${body.companyId}`,
        TEST_IN_FLIGHT,
        testSlotLifetimeMs(c.timeoutMs),
      );
      if (!release) throw new InboxError(429, 'test_busy');
      const started = Date.now();
      const usage = { promptTokens: 0, completionTokens: 0 };
      // a "Deal" step: the real model fills the deal, nothing is created (57 criterion 13)
      if ('fill' in call) {
        const fill = call.fill;
        const loop = await runToolLoop({
          rename: currentCall,
          client,
          ...fillLoop(fill),
          retryDelayMs: 0,
          onCall: async (u) => {
            usage.promptTokens += u.promptTokens;
            usage.completionTokens += u.completionTokens;
            await scoped(auth, (tx) =>
              recordUsage(tx, {
                agencyId: a.agencyId,
                companyId: body.companyId,
                agentId: fill.aiAgentId,
                connectionId: fill.connectionId,
                source: 'test',
                model: fill.model,
                ...u,
              }),
            );
          },
        }).finally(release);
        const got = readFill(loop);
        const sim = await scoped(auth, (tx) =>
          simulateDealFill(tx, auth.actor, body, got.filled, got.note),
        );
        const durationMs = Date.now() - started;
        const ai = { agentName: fill.aiAgentName, ...usage, durationMs, asked: call.asked };
        return { ok: true, ...sim, ai };
      }
      const urls: string[] = [];
      const io = withLinks(toolIo(body.companyId, call.links, call.settings), call.links, urls);
      const testMcp = createTestMcp({
        entries: call.mcp,
        cipher: c.mcpCipher,
        read: (fn) => scoped(auth, fn),
        ...(c.mcpOpen ? { open: c.mcpOpen } : {}),
      });
      const knowledge = (q: string) => scoped(auth, (tx) => searchKnowledge(tx, body.companyId, q));
      const record = async (u: CallUsage) => {
        usage.promptTokens += u.promptTokens;
        usage.completionTokens += u.completionTokens;
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            agencyId: a.agencyId,
            companyId: body.companyId,
            agentId: call.aiAgentId,
            connectionId: call.connectionId,
            source: 'test',
            model: call.model,
            ...u,
          }),
        );
      };
      const loop = await runBotTurn({
        client,
        conn: call.conn,
        request: {
          model: call.model,
          messages: call.messages,
          ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
          maxTokens: call.maxTokens,
          tools: call.tools,
        },
        isFinal: (name) => isRouteCall(call.step, name),
        execute: testExecutor({
          offered: call.offered,
          skills: call.skills,
          timeZone: call.timeZone,
          currency: call.currency,
          io,
          knowledge: async (q) => ({ content: await knowledge(q), ok: true }),
          mcp: testMcp.exec,
        }),
        onCall: record,
        retryDelayMs: 0,
        testing: true,
        ...(call.checkTokensLeft !== undefined
          ? { check: checkOf(call.checkTokensLeft, call.mcp, knowledge, record) }
          : {}),
      }).finally(async () => {
        await testMcp.close();
        await release();
      });
      const durationMs = Date.now() - started;
      // a tool may have been given, or have returned, a secret the flow keeps (116 criterion 8)
      // before the texts are cut, so no piece of one is left
      const used = maskSecrets(loop.tools, simSecrets(body.state));
      const tools = withDetails(toolLines(used, testMcp.labels), used);
      // what the reader found, and the first answer, may quote a secret too
      const check =
        loop.kind === 'answer' && loop.check
          ? { check: maskSecrets(loop.check, simSecrets(body.state)) }
          : {};
      const ai = {
        agentName: call.aiAgentName,
        ...usage,
        durationMs,
        tools,
        asked: call.asked,
        ...check,
      };
      if (loop.kind !== 'answer') {
        const code = loop.kind === 'error' ? loop.code : 'empty_answer';
        return {
          ...(loop.kind === 'error' && loop.error ? loop.error.toJSON() : { ok: false, code }),
          tools,
          ai,
        };
      }
      const choice = readAiAnswer(call.step, loop.answer);
      if (!choice) return { ok: false, code: 'empty_answer', tools, ai };
      const sim = await scoped(auth, (tx) =>
        simulateAiChoice(tx, auth.actor, body, choice, call.aiAgentName, urls),
      );
      return { ok: true, ...sim, ai };
    }),
  );

  app.get(
    '/ai-agents/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getAiAgent(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.patch(
    '/ai-agents/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = defined(parse(agentPatch, req.body));
      return scoped(auth, (tx) => updateAiAgent(tx, actorOf(auth), id, body));
    }),
  );

  app.post(
    '/ai-agents/:id/duplicate',
    authed(async (req, reply, auth) => {
      const created = await scoped(auth, (tx) => duplicateAiAgent(tx, actorOf(auth), idParam(req)));
      return reply.code(201).send(created);
    }),
  );

  app.delete(
    '/ai-agents/:id',
    authed(async (req, reply, auth) => {
      await scoped(auth, (tx) => deleteAiAgent(tx, actorOf(auth), idParam(req)));
      return reply.code(204).send();
    }),
  );

  // ---------------------------------------------------------------- skills (S3, 20-23)

  app.get(
    '/ai-skills',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(z.object({ companyId: z.string().uuid() }), req.query);
      return scoped(auth, (tx) => listSkills(tx, actorOf(auth), companyId));
    }),
  );

  app.post(
    '/ai-skills',
    authed(async (req, reply, auth) => {
      const body = parse(skillBody, req.body);
      const created = await scoped(auth, (tx) => createSkill(tx, actorOf(auth), body));
      return reply.code(201).send(created);
    }),
  );

  app.get(
    '/ai-skills/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getSkill(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.patch(
    '/ai-skills/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = defined(parse(skillPatch, req.body));
      return scoped(auth, (tx) => updateSkill(tx, actorOf(auth), id, body));
    }),
  );

  app.delete(
    '/ai-skills/:id',
    authed(async (req, reply, auth) => {
      await scoped(auth, (tx) => deleteSkill(tx, actorOf(auth), idParam(req)));
      return reply.code(204).send();
    }),
  );
}

/** The check of a test's answer: a real turn's, with the test's own usage rows (AD-137). */
const checkOf = (
  tokensLeft: number,
  mcp: readonly McpEntry[],
  knowledge: (query: string) => Promise<string>,
  onCall: (usage: CallUsage) => Promise<void>,
): NonNullable<BotTurnInput['check']> => ({
  tokensLeft,
  readOnlyMcp: new Set(mcp.filter((e) => e.readOnly).map((e) => e.modelName)),
  knowledge,
  onCall,
});

/** Search results become readable links of the same test (criterion 26a). */
function withLinks(io: TestToolIo, links: string[], urls: string[] = []): TestToolIo {
  return {
    readPage: io.readPage,
    search: async (q) => {
      const r = await io.search(q);
      links.push(...(r.urls ?? []));
      urls.push(...(r.urls ?? []));
      return r;
    },
  };
}
