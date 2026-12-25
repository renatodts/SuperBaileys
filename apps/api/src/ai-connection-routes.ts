import { type AiClient, AiError } from '@superbaileys/ai';
import {
  type AiConfig,
  type AuditActor,
  allowConnection,
  createConnection,
  createWorkspaceConnection,
  type Db,
  deleteConnection,
  deleteWorkspaceConnection,
  InboxError,
  MODELS_SHOWN,
  platformConnection,
  platformConnections,
  type Tx,
  type UsableConnection,
  updateConnection,
  updateWorkspaceConnection,
  usageReport,
  withSystem,
  workspaceConnection,
  workspaceConnections,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  actorOf,
  aiFailure,
  defined,
  describeModels,
  listModels,
  withinRate,
} from './ai-routes.js';
import type { Auth } from './session.js';

// AI connections: the providers with their keys and what they spent. The platform's (118-workspaces-only S1), with
// which workspaces may use each, are the super-admin's, through the owner pool; a workspace's own (AD-151) are
// its admins', through row level security.

export interface AiConnectionContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  superAdmin: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, actor: AuditActor) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  idParam: (req: FastifyRequest) => string;
  ownerDb: Db;
  redis: Redis;
  cfg: AiConfig;
  client: AiClient;
}

/** "Test" of connections per person per minute. */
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
  const { superAdmin, authed, scoped, idParam, ownerDb, redis, cfg, client } = c;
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

  /** "Test" a connection (criterion 7): the list of models, or a one-token chat. */
  async function test(userId: string, id: string, open: () => Promise<UsableConnection>) {
    let used: UsableConnection;
    try {
      used = await open();
    } catch (err) {
      return aiFailure(err);
    }
    if (!(await withinRate(redis, `ai:conntest:${userId}`, CONNECTION_TESTS_PER_MINUTE))) {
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
      if (!(err instanceof AiError) || err.code !== 'ai_models_unavailable') return aiFailure(err);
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
  }

  // The models the platform's form offers: a super-admin is often in no workspace (133-model-picker 9).
  app.get(
    '/admin/ai/connections/:id/models',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      try {
        const used = await sys((tx) => platformConnection(tx, cfg, id));
        return await listModels(c, actor.id as string, id, used.conn);
      } catch (err) {
        return aiFailure(err);
      }
    }),
  );

  app.post(
    '/admin/ai/connections/:id/test',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      return test(actor.id as string, id, () => sys((tx) => platformConnection(tx, cfg, id)));
    }),
  );

  app.get(
    '/admin/ai/usage',
    superAdmin(async (req) => {
      const { month } = parse(usageQuery, req.query);
      return sys((tx) => usageReport(tx, month));
    }),
  );

  // ------------------------------------------------- a workspace's own (131-workspace-ai-connections)

  const connectionParam = (req: FastifyRequest) => {
    const id = uuid.safeParse((req.params as { connectionId?: string }).connectionId);
    if (!id.success) throw new InboxError(404, 'not_found');
    return id.data;
  };

  app.get(
    '/workspaces/:id/ai-connections',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      return scoped(auth, async (tx) => ({
        ...(await workspaceConnections(tx, actorOf(auth), cfg, id)),
        usage: await usageReport(tx, undefined, id),
      }));
    }),
  );

  app.post(
    '/workspaces/:id/ai-connections',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const body = parse(connectionBody, req.body);
      const item = await scoped(auth, (tx) =>
        createWorkspaceConnection(tx, actorOf(auth), cfg, id, body),
      );
      return reply.code(201).send(item);
    }),
  );

  app.patch(
    '/workspaces/:id/ai-connections/:connectionId',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const connection = connectionParam(req);
      const body = defined(parse(connectionPatch, req.body));
      const { item, keyDropped } = await scoped(auth, (tx) =>
        updateWorkspaceConnection(tx, actorOf(auth), cfg, id, connection, body),
      );
      return { ...item, keyDropped };
    }),
  );

  app.delete(
    '/workspaces/:id/ai-connections/:connectionId',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const connection = connectionParam(req);
      await scoped(auth, (tx) => deleteWorkspaceConnection(tx, actorOf(auth), id, connection));
      return reply.code(204).send();
    }),
  );

  app.post(
    '/workspaces/:id/ai-connections/:connectionId/test',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const connection = connectionParam(req);
      const a = actorOf(auth);
      return test(a.id, connection, () =>
        scoped(auth, (tx) => workspaceConnection(tx, a, cfg, id, connection)),
      );
    }),
  );
}
