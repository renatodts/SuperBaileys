import { type AiClient, AiError } from '@superbaileys/ai';
import {
  type AiConfig,
  type AuditActor,
  allowConnection,
  createConnection,
  type Db,
  deleteConnection,
  InboxError,
  MODELS_SHOWN,
  platformConnection,
  platformConnections,
  type Tx,
  updateConnection,
  usageReport,
  withSystem,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { aiFailure, defined, describeModels, withinRate } from './ai-routes.js';

// Platform › AI connections (118-workspaces-only S1, criteria 6-8): the providers with their keys,
// which workspaces may use each, and what they spent. Only the super-admin, through the owner pool.

export interface AiConnectionContext {
  superAdmin: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, actor: AuditActor) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  idParam: (req: FastifyRequest) => string;
  ownerDb: Db;
  redis: Redis;
  cfg: AiConfig;
  client: AiClient;
}

/** "Test" of connections per super-admin per minute. */
export const CONNECTION_TESTS_PER_MINUTE = 20;

const presetId = z.string().max(40);
const connectionBody = z
  .object({
    name: z.string().max(1000),
    preset: presetId,
    baseUrl: z.string().max(2000).optional(),
    apiKey: z.string().max(5000).nullable().optional(),
    defaultModel: z.string().max(1000).nullable().optional(),
    monthlyTokensPerWorkspace: z.number().optional(),
    monthlyAudioMinutesPerWorkspace: z.number().optional(),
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
    monthlyTokensPerWorkspace: z.number().optional(),
    monthlyAudioMinutesPerWorkspace: z.number().optional(),
    // the rule of the list answers for its size and names (76-ai-vision criterion 2)
    imageModels: z.array(z.string().max(1000)).max(1000).optional(),
  })
  .strict();
const usageQuery = z.object({ month: z.string().max(7).optional() });
const uuid = z.string().uuid();
const allowBody = z.object({ allowed: z.boolean() }).strict();

export function registerAiConnectionRoutes(app: FastifyInstance, c: AiConnectionContext): void {
  const { superAdmin, idParam, ownerDb, redis, cfg, client } = c;
  const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(ownerDb, fn);
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  app.get(
    '/admin/ai/connections',
    superAdmin(async () => sys((tx) => platformConnections(tx, cfg))),
  );

  app.post(
    '/admin/ai/connections',
    superAdmin(async (req, reply, actor) => {
      const body = parse(connectionBody, req.body);
      return reply.code(201).send(await sys((tx) => createConnection(tx, actor, cfg, body)));
    }),
  );

  app.patch(
    '/admin/ai/connections/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      const body = defined(parse(connectionPatch, req.body));
      const { item, keyDropped } = await sys((tx) => updateConnection(tx, actor, cfg, id, body));
      return { ...item, keyDropped };
    }),
  );

  app.delete(
    '/admin/ai/connections/:id',
    superAdmin(async (req, reply, actor) => {
      await sys((tx) => deleteConnection(tx, actor, idParam(req)));
      return reply.code(204).send();
    }),
  );

  app.put(
    '/admin/ai/connections/:id/workspaces/:workspaceId',
    superAdmin(async (req, reply, actor) => {
      const workspace = uuid.safeParse((req.params as { workspaceId?: string }).workspaceId);
      if (!workspace.success) throw new InboxError(404, 'not_found');
      const { allowed } = parse(allowBody, req.body);
      await sys((tx) => allowConnection(tx, actor, idParam(req), workspace.data, allowed));
      return reply.code(204).send();
    }),
  );

  // "Test" a connection (criterion 7): the list of models, or a one-token chat.
  app.post(
    '/admin/ai/connections/:id/test',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      let used: Awaited<ReturnType<typeof platformConnection>>;
      try {
        used = await sys((tx) => platformConnection(tx, cfg, id));
      } catch (err) {
        return aiFailure(err);
      }
      if (!(await withinRate(redis, `ai:conntest:${actor.id}`, CONNECTION_TESTS_PER_MINUTE))) {
        throw new InboxError(429, 'test_rate_limited');
      }
      try {
        const { models } = await describeModels(client, ownerDb, id, used.conn);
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

  app.get(
    '/admin/ai/usage',
    superAdmin(async (req) => {
      const { month } = parse(usageQuery, req.query);
      return sys((tx) => usageReport(tx, month));
    }),
  );
}
