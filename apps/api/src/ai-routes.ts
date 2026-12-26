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
  productPhotos,
  productSearch,
  readAiAnswer,
  type ShopLook,
} from '@superbaileys/bot-engine';
import {
  type AiActor,
  type AiConfig,
  type AiSettingsRow,
  type AuthCipher,
  activeStore,
  assertWithinBudget,
  checkAgentDraft,
  checkAgentMcp,
  checkAgentTools,
  checkTokensLeft,
  checkTranscript,
  createAiAgent,
  createSkill,
  type Db,
  deleteAiAgent,
  deleteSkill,
  duplicateAiAgent,
  fillLoop,
  findKnowledge,
  getAiAgent,
  getAiAutofill,
  getSkill,
  InboxError,
  listAiAgents,
  listConnections,
  listSkills,
  type McpEntry,
  mcpSetup,
  prepareSimAi,
  putAiAutofill,
  readAiSettings,
  readFill,
  readHidden,
  recordUsage,
  saveKnownImageModels,
  simSecrets,
  simulateAiChoice,
  simulateDealFill,
  simulateLoopEnd,
  skillsByIds,
  storeIsOn,
  type Tx,
  toolCatalog,
  toolSetup,
  updateAiAgent,
  updateSkill,
  useConnection,
  usedThisMonth,
  withSystem,
} from '@superbaileys/db';
import { takeSlot } from '@superbaileys/shared';
import { storeLook } from '@superbaileys/store';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { createTestMcp, type McpOpen } from './ai-mcp-test.js';
import { type TestToolIo, testExecutor, toolLines, withDetails } from './ai-tools-exec.js';
import { simulateBody } from './bot-routes.js';
import type { Auth } from './session.js';
import type { StoreReadContext } from './store-read.js';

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
  /** Keeps what a provider says of its models: the runtime role never writes a connection. */
  ownerDb?: Db | undefined;
  /** The client's `AI_TIMEOUT_MS`: an in-flight slot outlives the longest test call. */
  timeoutMs: number;
  /** "Read page" and "Web search" of "Test" (18-ai-tools S4); absent = unavailable. */
  testToolIo?: (workspaceId: string, links: string[], settings: AiSettingsRow) => TestToolIo;
  /** 35-mcp-servers: the header key of MCP servers; absent = MCP tools are only simulated. */
  mcpCipher?: AuthCipher;
  /** The workspaces' stores, read as a real turn does; absent = its tool is unavailable. */
  store?: Pick<StoreReadContext, 'cipher' | 'mode' | 'simHosts' | 'timeoutMs'> | undefined;
  /** Tests only: an MCP session against a local server. */
  mcpOpen?: McpOpen;
}

const UNAVAILABLE_IO: TestToolIo = {
  readPage: async () => ({ content: 'erro: ferramenta indisponível', ok: false }),
  search: async () => ({ content: 'erro: ferramenta indisponível', ok: false }),
};

/** Test calls per workspace per minute (criterion 23) and in flight per workspace (criterion 35). */
export const TEST_PER_MINUTE = 20;
export const TEST_IN_FLIGHT = 3;
/** Model lists per user and per connection per minute (21-ai-review-fixes criterion 8). */
export const MODEL_LISTS_PER_USER_MINUTE = 30;
export const MODEL_LISTS_PER_CONNECTION_MINUTE = 120;
/** `LIST_CUT` of `apps/web/lib/models.ts` is the same number. */
const MODELS_LISTED = 2000;

const uuid = z.string().uuid();
const listQuery = z.object({ workspaceId: uuid.optional() });
const newAgent = z.object({ workspaceId: uuid, name: z.string().max(1000) }).strict();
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
    workspaceId: uuid,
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
    workspaceId: z.string().uuid(),
    name: z.string().max(1000),
    when: z.string().max(5000),
    content: z.string().max(100_000),
  })
  .strict();
const autofillBody = z.object({ enabled: z.boolean() }).strict();
const skillPatch = skillBody.omit({ workspaceId: true }).partial().strict();

export const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function actorOf(auth: Auth): AiActor {
  if (!auth.access.ctx) throw new InboxError(404, 'not_found');
  return { id: auth.actor.id, name: auth.actor.name, roleIn: auth.actor.roleIn };
}

const workspaceIdsOf = (auth: Auth) => auth.access.workspaces.map((c) => c.id);

/** The provider's models; what it says about images is kept (76-ai-vision criterion 11). */
export async function describeModels(
  client: AiClient,
  ownerDb: Db | undefined,
  id: string,
  conn: Connection,
) {
  const list = await client.describeModels(conn);
  const { images } = list;
  if (images && ownerDb) {
    await withSystem(ownerDb, (tx) => saveKnownImageModels(tx, id, conn.baseUrl, images));
  }
  return list;
}

/** A fixed window counter; true when the call is within `limit` for the current minute. */
export async function withinRate(redis: Redis, key: string, limit: number): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const k = `${key}:${minute}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 70);
  return n <= limit;
}

/** The models a field offers (133-model-picker): for an admin of a workspace and for the platform's form. */
export async function listModels(
  c: { redis: Redis; client: AiClient; ownerDb?: Db | undefined },
  userId: string,
  id: string,
  conn: Connection,
) {
  // the user's own limit first, so one user's refused calls never use up the connection's
  if (
    !(await withinRate(c.redis, `ai:models:user:${userId}`, MODEL_LISTS_PER_USER_MINUTE)) ||
    !(await withinRate(c.redis, `ai:models:connection:${id}`, MODEL_LISTS_PER_CONNECTION_MINUTE))
  ) {
    throw new InboxError(429, 'models_rate_limited');
  }
  const { models, images, embeddings } = await describeModels(c.client, c.ownerDb, id, conn);
  return { ok: true, models: models.slice(0, MODELS_LISTED), images, embeddings };
}

/** How long a test call's slot can live: the loop's deadline, one last call, a margin (21 criterion 3). */
export const testSlotLifetimeMs = (timeoutMs: number) =>
  TURN_LIMITS.deadlineMs + timeoutMs + 60_000 + CHECK_MAX_MS;

export const aiFailure = (err: unknown) => {
  if (err instanceof AiError) return err.toJSON();
  throw err;
};

export function registerAiRoutes(app: FastifyInstance, c: AiRouteContext): void {
  const { authed, scoped, idParam, redis, cfg, client, ownerDb } = c;
  const toolIo = (workspaceId: string, links: string[], settings: AiSettingsRow) =>
    c.testToolIo ? c.testToolIo(workspaceId, links, settings) : UNAVAILABLE_IO;

  /** The store as one test turn reads it (119-store-product-search criterion 7). */
  const shopOf = (auth: Auth, workspaceId: string): ShopLook | undefined => {
    const { store } = c;
    if (!store) return undefined;
    const { cipher, mode, simHosts, timeoutMs } = store;
    return storeLook({
      open: () => scoped(auth, (tx) => activeStore(tx, cipher, workspaceId)),
      redis,
      client: { mode, simHosts, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
    });
  };

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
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

  // What the agents and the transcription of a workspace may choose, or of every one of the caller's.
  app.get(
    '/ai-connections',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(listQuery, req.query);
      return scoped(auth, (tx) =>
        listConnections(tx, actorOf(auth), workspaceId ? [workspaceId] : workspaceIdsOf(auth)),
      );
    }),
  );

  // The models a field of a workspace offers (criterion 19).
  app.get(
    '/ai-connections/:id/models',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const id = idParam(req);
      try {
        const used = await scoped(auth, (tx) =>
          useConnection(tx, a, cfg, id, workspaceIdsOf(auth)),
        );
        return await listModels(c, a.id, id, used.conn);
      } catch (err) {
        return aiFailure(err);
      }
    }),
  );

  // ---------------------------------------------------------------- tools (18-ai-tools S1)

  app.get(
    '/ai-tools',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      const a = actorOf(auth);
      const workspaceId =
        q.workspaceId ?? auth.access.workspaces.find((co) => co.role === 'admin')?.id;
      if (!workspaceId) throw new InboxError(403, 'forbidden');
      const role = a.roleIn(workspaceId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      return scoped(auth, async (tx) =>
        toolCatalog(
          await readAiSettings(tx),
          (await readHidden(tx, workspaceId)).tool,
          await storeIsOn(tx, workspaceId),
        ),
      );
    }),
  );

  // ---------------------------------------------------------------- auto-fill switch (34 criterion 9)

  app.get(
    '/workspaces/:id/ai-autofill',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getAiAutofill(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.put(
    '/workspaces/:id/ai-autofill',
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
      const workspaceId =
        q.workspaceId ?? auth.access.workspaces.find((co) => co.role === 'admin')?.id;
      if (!workspaceId) throw new InboxError(403, 'forbidden');
      return scoped(auth, (tx) => listAiAgents(tx, actorOf(auth), workspaceId));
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
      const role = a.roleIn(body.workspaceId);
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
          const draft = await checkAgentDraft(tx, body.workspaceId, body.agent);
          const used = await useConnection(tx, a, cfg, draft.connectionId, [body.workspaceId]);
          await assertWithinBudget(tx, body.workspaceId, draft.connectionId, used.budget);
          const checkTokens = checkTokensLeft(
            used.budget,
            await usedThisMonth(tx, body.workspaceId, draft.connectionId),
          );
          let agentId: string | null = null;
          if (body.agentId) {
            const saved = await getAiAgent(tx, a, body.agentId).catch(() => null);
            if (saved && saved.workspaceId === body.workspaceId) agentId = saved.id;
          }
          const ids = await checkAgentTools(tx, body.workspaceId, {
            tools: body.agent.tools,
            toolsOff: body.agent.toolsOff,
            crm: { fields: [], tags: [], dealFields: [] },
            skillIds: body.agent.skillIds,
          });
          const skills = await skillsByIds(tx, body.workspaceId, ids);
          const setup = await toolSetup(tx, body.workspaceId, body.agent, skills, {
            dealFields: body.agent.dealFields,
          });
          // the draft's ticks as they are on screen; hidden or gone ones drop out (criterion 20)
          const owner = {
            workspaceId: body.workspaceId,
          };
          const picks = await checkAgentMcp(tx, owner, body.agent.mcpTools, body.agent.mcpTools);
          const mcp = await mcpSetup(tx, owner, picks);
          setup.specs.push(...mcp.specs);
          setup.offered.push(...mcp.entries.map((e) => e.modelName));
          return { used, agentId, model: draft.model, setup, mcp: mcp.entries, checkTokens };
        });
      } catch (err) {
        return aiFailure(err);
      }
      if (!(await withinRate(redis, `ai:test:${body.workspaceId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `ai:test:slots:${body.workspaceId}`,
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
      const knowledge = (q: string) =>
        findKnowledge(
          (fn) => scoped(auth, fn),
          { cipher: cfg.cipher, embed: client.embed },
          body.workspaceId,
          q,
        );
      const shop = shopOf(auth, body.workspaceId);
      const record = async (u: CallUsage) => {
        usage.promptTokens += u.promptTokens;
        usage.completionTokens += u.completionTokens;
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            workspaceId: body.workspaceId,
            agentId: prepared.agentId,
            connectionId: agent.connectionId,
            source: 'test',
            model: prepared.model,
            ...u,
          }),
        );
      };
      const photo = shop ? productPhotos({ look: shop }) : null;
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
          io: withLinks(toolIo(body.workspaceId, links, setup.settings), links),
          knowledge: async (q) => ({ content: await knowledge(q), ok: true }),
          ...(shop && photo ? { products: productSearch(shop), photo: photo.send } : {}),
          mcp: testMcp.exec,
        }),
        onCall: record,
        retryDelayMs: 0,
        testing: true,
        ...(agent.checkReplies
          ? { check: checkOf(prepared.checkTokens, prepared.mcp, knowledge, record, shop, photo) }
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
      const role = a.roleIn(body.workspaceId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      if (body.transcript.some((l) => !l.text.trim() || l.text.length > 4000)) {
        throw new InboxError(400, 'invalid_messages');
      }
      let call: Awaited<ReturnType<typeof prepareSimAi>>;
      try {
        call = await scoped(auth, (tx) => prepareSimAi(tx, a, cfg, body));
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
      if (!(await withinRate(redis, `ai:test:${body.workspaceId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `ai:test:slots:${body.workspaceId}`,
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
                workspaceId: body.workspaceId,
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
      const io = withLinks(toolIo(body.workspaceId, call.links, call.settings), call.links, urls);
      const testMcp = createTestMcp({
        entries: call.mcp,
        cipher: c.mcpCipher,
        read: (fn) => scoped(auth, fn),
        ...(c.mcpOpen ? { open: c.mcpOpen } : {}),
      });
      const knowledge = (q: string) =>
        findKnowledge(
          (fn) => scoped(auth, fn),
          { cipher: cfg.cipher, embed: client.embed },
          body.workspaceId,
          q,
        );
      const shop = shopOf(auth, body.workspaceId);
      const record = async (u: CallUsage) => {
        usage.promptTokens += u.promptTokens;
        usage.completionTokens += u.completionTokens;
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            workspaceId: body.workspaceId,
            agentId: call.aiAgentId,
            connectionId: call.connectionId,
            source: 'test',
            model: call.model,
            ...u,
          }),
        );
      };
      const photo = shop ? productPhotos({ look: shop }) : null;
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
          ...(shop && photo ? { products: productSearch(shop), photo: photo.send } : {}),
          mcp: testMcp.exec,
        }),
        onCall: record,
        retryDelayMs: 0,
        testing: true,
        ...(call.checkTokensLeft !== undefined
          ? { check: checkOf(call.checkTokensLeft, call.mcp, knowledge, record, shop, photo) }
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
      const { workspaceId } = parse(z.object({ workspaceId: z.string().uuid() }), req.query);
      return scoped(auth, (tx) => listSkills(tx, actorOf(auth), workspaceId));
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
  shop: ShopLook | undefined,
  photo: { drop: () => void } | null,
): NonNullable<BotTurnInput['check']> => ({
  tokensLeft,
  readOnlyMcp: new Set(mcp.filter((e) => e.readOnly).map((e) => e.modelName)),
  knowledge,
  onCall,
  ...(shop ? { shop } : {}),
  ...(photo ? { dropPhotos: photo.drop } : {}),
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
