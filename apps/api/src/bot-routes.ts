import {
  type AgentChanged,
  assertFlowTags,
  botReport,
  createAgent,
  deleteAgent,
  getAgent,
  InboxError,
  listAgents,
  setNumberBot,
  simulate,
  updateAgent,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';
import { assertWorkerReads } from './flow-guard.js';

// Bot agent routes (11-bot, AD-032). Rules live in `@superbaileys/db` bot-agents.ts and the flow
// contract in `@superbaileys/bot-engine`; these only parse, scope (AD-018) and publish after the
// commit: `number` when links change, `message` for each conversation whose run ended.

const uuid = z.string().uuid();
const listQuery = z.object({ workspaceId: uuid.optional() });
const newAgent = z.object({ workspaceId: uuid, name: z.string().max(1000) }).strict();
const entry = z
  .object({
    mode: z.enum(['always', 'off_hours', 'after_minutes']),
    minutes: z.number().int().nullable().optional(),
    timezone: z.string().max(64).optional(),
    hours: z.record(z.string().max(2), z.array(z.string().max(20)).max(4)).optional(),
  })
  .strict();
const agentPatch = z
  .object({
    name: z.string().max(1000).optional(),
    // the flow's own rules are `checkFlow`'s, answered as 422 invalid_flow with problems
    flow: z.unknown().optional(),
    entry: entry.optional(),
    maxMessages: z.number().int().optional(),
    // range and whole number are `updateAgent`'s: 422 invalid_reentry
    reentryHours: z.number().optional(),
    // bounds and whole number are `updateAgent`'s: 422 invalid_daily_messages (134-continuous-bot)
    continuous: z.object({ on: z.boolean(), dailyMessages: z.number() }).strict().optional(),
    // bounds and whole numbers are `updateAgent`'s: 422 invalid_reply_delay (43-bot-typing)
    simulate: z
      .object({ on: z.boolean(), minSeconds: z.number(), maxSeconds: z.number() })
      .strict()
      .optional(),
    handoffKeywords: z.array(z.string().max(200)).max(50).optional(),
    active: z.boolean().optional(),
    // the shape and bounds are `checkLayout`'s (49-flow-canvas criterion 13)
    layout: z.unknown().optional(),
  })
  .strict();
// 33-bot-fixes-reports criteria 14-17: `from` + `to`, or `days` (default 7) ending today
const reportQuery = z
  .object({
    workspaceId: uuid,
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
    days: z.coerce.number().int().optional(),
    by: z.enum(['start', 'end']).optional(),
  })
  .strict();
const numberBotBody = z.object({ agentId: uuid.nullable() }).strict();
export const simState = z
  .object({
    run: z.object({
      stepId: z.string().max(40).nullable(),
      vars: z.record(z.string().max(40), z.string().max(500)),
      answers: z
        .array(z.object({ question: z.string().max(5000), answer: z.string().max(5000) }))
        .max(200),
      retries: z.number().int().min(0).max(10),
      // 16-ai-step door 2
      flowId: uuid.optional(),
      bridges: z.number().int().min(0).max(10).optional(),
      ai: z
        .object({
          turns: z.number().int().min(0).max(100),
          chain: z.number().int().min(0).max(100),
        })
        .strict()
        .optional(),
      // 117-flow-loops criterion 1
      loop: z
        .object({
          seen: z.array(z.string().max(100)).max(200),
          said: z.array(z.string().max(100)).max(200),
        })
        .strict()
        .optional(),
      // 18-ai-tools criteria 17a, 26a
      aiActions: z.array(z.string().max(300)).max(20).optional(),
      aiUrls: z.array(z.string().max(2000)).max(50).optional(),
      // 51-http-integrations criterion 17
      httpCalls: z.number().int().min(0).max(100).optional(),
      // 57-flow-deal-step criterion 7
      dealFills: z.number().int().min(0).max(100).optional(),
      // 74-flow-queue-step criterion 11
      departmentId: uuid.optional(),
      // criterion 14: which variables the summary leaves out
      httpVars: z.array(z.string().max(40)).max(500).optional(),
      // 116-flow-test-trace criterion 8
      secretVars: z.array(z.string().max(40)).max(500).optional(),
    }),
    name: z.string().max(120).nullable(),
    fields: z.record(
      z.string().max(40),
      z.union([z.string().max(500), z.number(), z.array(z.string().max(60)).max(50)]),
    ),
    tagIds: z.array(uuid).max(100),
    messagesSent: z.number().int().min(0).max(1000),
    ended: z.boolean(),
  })
  .strict();
export const simulateBody = z
  .object({
    workspaceId: uuid,
    flow: z.unknown(),
    state: simState.optional(),
    text: z.string().max(4096).optional(),
    maxMessages: z.number().int().min(1).max(100).optional(),
    handoffKeywords: z.array(z.string().max(200)).max(50).optional(),
  })
  .strict();

const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function registerBotRoutes(
  app: FastifyInstance,
  c: CrmRouteContext & { redis: Redis },
): void {
  const { authed, scoped, idParam } = c;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const publish = async (ch: AgentChanged) => {
    for (const conv of ch.conversations) await c.publish({ ...conv, kind: 'message' });
    if (ch.numbers) await c.publish({ workspaceId: ch.workspaceId, kind: 'number' });
  };

  app.get(
    '/bot-agents',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      // Default: the caller's first workspace by name (criterion 1).
      const workspaceId = q.workspaceId ?? auth.access.workspaces[0]?.id;
      if (!workspaceId) throw new InboxError(404, 'not_found');
      return scoped(auth, (tx) => listAgents(tx, auth.actor, workspaceId));
    }),
  );

  app.post(
    '/bot-agents',
    authed(async (req, reply, auth) => {
      const body = parse(newAgent, req.body);
      const created = await scoped(auth, (tx) => createAgent(tx, auth.actor, body));
      return reply.code(201).send(created);
    }),
  );

  app.get(
    '/bot-reports',
    authed(async (req, _reply, auth) => {
      const q = parse(reportQuery, req.query);
      if ((q.from === undefined) !== (q.to === undefined)) {
        throw new InboxError(400, 'invalid_request');
      }
      const period =
        q.from !== undefined && q.to !== undefined
          ? { from: q.from, to: q.to }
          : { days: q.days ?? 7 };
      return scoped(auth, (tx) =>
        botReport(tx, auth.actor, {
          workspaceId: q.workspaceId,
          ...period,
          ...(q.by ? { by: q.by } : {}),
        }),
      );
    }),
  );

  // Registered before `/bot-agents/:id` routes: "Test" (criteria 33, 34) writes nothing.
  app.post(
    '/bot-agents/simulate',
    authed(async (req, _reply, auth) => {
      const body = parse(simulateBody, req.body);
      return scoped(auth, (tx) => simulate(tx, auth.actor, defined(body)));
    }),
  );

  app.get(
    '/bot-agents/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getAgent(tx, auth.actor, idParam(req))),
    ),
  );

  app.patch(
    '/bot-agents/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(agentPatch, req.body);
      const patch = defined({
        ...body,
        entry: body.entry ? defined(body.entry) : undefined,
      });
      const changed = await scoped(auth, async (tx) => {
        if (patch.flow !== undefined) await assertFlowTags(tx, id, patch.flow);
        const out = await updateAgent(tx, auth.actor, id, patch);
        if (patch.flow !== undefined) await assertWorkerReads(tx, c.redis, [id]);
        return out;
      });
      await publish(changed);
      return { id };
    }),
  );

  app.delete(
    '/bot-agents/:id',
    authed(async (req, reply, auth) => {
      const changed = await scoped(auth, (tx) => deleteAgent(tx, auth.actor, idParam(req)));
      await publish(changed);
      return reply.code(204).send();
    }),
  );

  // 54-number-bot (AD-069): the one flow that answers on a number
  app.put(
    '/numbers/:id/bot',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const { agentId } = parse(numberBotBody, req.body);
      await publish(await scoped(auth, (tx) => setNumberBot(tx, auth.actor, id, agentId)));
      return reply.code(204).send();
    }),
  );
}
