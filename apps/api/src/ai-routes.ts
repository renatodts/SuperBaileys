import { type AiClient, AiError, PRESETS } from '@superbaileys/ai';
import { readAiAnswer } from '@superbaileys/bot-engine';
import {
  type AiActor,
  type AiConfig,
  assertWithinBudget,
  checkAgentDraft,
  checkTranscript,
  createAiAgent,
  createConnection,
  deleteAiAgent,
  deleteConnection,
  duplicateAiAgent,
  getAiAgent,
  InboxError,
  listAiAgents,
  listConnections,
  MODELS_SHOWN,
  prepareSimAi,
  recordUsage,
  simulateAiChoice,
  type Tx,
  updateAiAgent,
  updateConnection,
  usageReport,
  useConnection,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { simulateBody } from './bot-routes.js';
import type { Auth } from './session.js';

// AI connections, AI agents and "Testar" (13-ai-agents, AD-034). Rules live in `@superbaileys/db`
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
}

/** Test calls per company per minute (criterion 23) and in flight per company (criterion 35). */
export const TEST_PER_MINUTE = 20;
export const TEST_IN_FLIGHT = 3;
/** "Testar" of connections per agency per minute. */
export const CONNECTION_TESTS_PER_MINUTE = 20;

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
  })
  .strict();
const connectionPatch = z
  .object({
    name: z.string().max(1000).optional(),
    baseUrl: z.string().max(2000).optional(),
    apiKey: z.string().max(5000).nullable().optional(),
    defaultModel: z.string().max(1000).nullable().optional(),
    monthlyTokensPerCompany: z.number().optional(),
  })
  .strict();
const usageQuery = z.object({ month: z.string().max(7).optional() });
const listQuery = z.object({ companyId: uuid.optional() });
const newAgent = z.object({ companyId: uuid, name: z.string().max(1000) }).strict();
const agentPatch = z
  .object({
    name: z.string().max(1000).optional(),
    connectionId: uuid.optional(),
    model: z.string().max(1000).optional(),
    instructions: z.string().max(100_000).optional(),
    temperature: z.number().nullable().optional(),
    maxTokens: z.number().optional(),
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
async function withinRate(redis: Redis, key: string, limit: number): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60_000);
  const k = `${key}:${minute}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 70);
  return n <= limit;
}

/** Holds one of the company's in-flight slots; null when all are taken (criterion 35). */
async function takeSlot(
  redis: Redis,
  key: string,
  limit: number,
): Promise<(() => Promise<void>) | null> {
  const n = await redis.incr(key);
  await redis.expire(key, 90);
  if (n > limit) {
    await redis.decr(key);
    return null;
  }
  return async () => {
    await redis.decr(key).catch(() => undefined);
  };
}

const aiFailure = (err: unknown) => {
  if (err instanceof AiError) return err.toJSON();
  throw err;
};

export function registerAiRoutes(app: FastifyInstance, c: AiRouteContext): void {
  const { authed, scoped, idParam, redis, cfg, client } = c;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  // ---------------------------------------------------------------- connections (S1)

  // The form's preset list (criterion 2): one source for labels and base URLs.
  app.get(
    '/ai-presets',
    authed(async () => PRESETS.map((p) => ({ id: p.id, label: p.label, baseUrl: p.baseUrl }))),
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

  // "Testar" a connection (criterion 7): the list of models, or a one-token chat.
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
        const models = await client.listModels(used.conn);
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
        const models = await client.listModels(used.conn);
        return { ok: true, models: models.slice(0, 500) };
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

  // Registered before `/ai-agents/:id`: "Testar" (S3) with the draft as it is on screen.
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
      };
      try {
        prepared = await scoped(auth, async (tx) => {
          const draft = await checkAgentDraft(tx, a, body.agent);
          const used = await useConnection(tx, a, cfg, draft.connectionId, {
            masterOnly: false,
            companyIds: companyIdsOf(auth),
          });
          await assertWithinBudget(tx, body.companyId, draft.connectionId, used.budget);
          let agentId: string | null = null;
          if (body.agentId) {
            const saved = await getAiAgent(tx, a, body.agentId).catch(() => null);
            if (saved && saved.companyId === body.companyId) agentId = saved.id;
          }
          return { used, agentId, model: draft.model };
        });
      } catch (err) {
        return aiFailure(err);
      }
      if (!(await withinRate(redis, `ai:test:${body.companyId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(redis, `ai:test:busy:${body.companyId}`, TEST_IN_FLIGHT);
      if (!release) throw new InboxError(429, 'test_busy');
      const started = Date.now();
      const { agent } = body;
      const messages = [
        ...(agent.instructions.trim()
          ? [{ role: 'system' as const, content: agent.instructions }]
          : []),
        ...body.messages,
      ];
      let result: Awaited<ReturnType<AiClient['chat']>> | null = null;
      let failure: AiError | null = null;
      try {
        result = await client.chat(prepared.used.conn, {
          model: prepared.model,
          messages,
          ...(agent.temperature !== null ? { temperature: agent.temperature } : {}),
          maxTokens: agent.maxTokens,
        });
      } catch (err) {
        if (!(err instanceof AiError)) {
          await release();
          throw err;
        }
        failure = err;
      }
      const durationMs = Date.now() - started;
      try {
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            agencyId: a.agencyId,
            companyId: body.companyId,
            agentId: prepared.agentId,
            connectionId: agent.connectionId,
            source: 'test',
            model: prepared.model,
            promptTokens: result?.promptTokens ?? 0,
            completionTokens: result?.completionTokens ?? 0,
            durationMs,
            outcome: failure ? failure.code : 'ok',
          }),
        );
      } finally {
        await release();
      }
      if (failure || !result) return (failure as AiError).toJSON();
      return {
        ok: true,
        reply: result.text,
        finishReason: result.finishReason,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        durationMs,
      };
    }),
  );

  // The flow "Testar" at an AI step (14-ai-step criteria 32, 33): the real model, the draft
  // flow, the saved AI agent; the same counters and budget as the agent "Testar".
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
      // "Máximo de respostas da IA" reached: "Sem decisão" without a model call (review 4)
      if ('exhausted' in call) {
        const sim = await scoped(auth, (tx) =>
          simulateAiChoice(tx, auth.actor, body, { kind: 'no_decision' }, call.aiAgentName),
        );
        const ai = { agentName: call.aiAgentName, promptTokens: 0, completionTokens: 0 };
        return { ok: true, ...sim, ai: { ...ai, durationMs: 0 } };
      }
      if (!(await withinRate(redis, `ai:test:${body.companyId}`, TEST_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      const release = await takeSlot(redis, `ai:test:busy:${body.companyId}`, TEST_IN_FLIGHT);
      if (!release) throw new InboxError(429, 'test_busy');
      const started = Date.now();
      let result: Awaited<ReturnType<AiClient['chat']>> | null = null;
      let failure: AiError | null = null;
      try {
        result = await client.chat(call.conn, {
          model: call.model,
          messages: call.messages,
          ...(call.temperature !== undefined ? { temperature: call.temperature } : {}),
          maxTokens: call.maxTokens,
          tools: call.tools,
        });
      } catch (err) {
        if (!(err instanceof AiError)) {
          await release();
          throw err;
        }
        failure = err;
      }
      const durationMs = Date.now() - started;
      try {
        await scoped(auth, (tx) =>
          recordUsage(tx, {
            agencyId: a.agencyId,
            companyId: body.companyId,
            agentId: call.aiAgentId,
            connectionId: call.connectionId,
            source: 'test',
            model: call.model,
            promptTokens: result?.promptTokens ?? 0,
            completionTokens: result?.completionTokens ?? 0,
            durationMs,
            outcome: failure ? failure.code : 'ok',
          }),
        );
      } finally {
        await release();
      }
      if (failure || !result) return (failure as AiError).toJSON();
      const choice = readAiAnswer(call.step, result);
      if (!choice) return { ok: false, code: 'empty_answer' };
      const sim = await scoped(auth, (tx) =>
        simulateAiChoice(tx, auth.actor, body, choice, call.aiAgentName),
      );
      return {
        ok: true,
        ...sim,
        ai: {
          agentName: call.aiAgentName,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
          durationMs,
        },
      };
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
}
