import { discoverTools, McpError, type McpTarget, type McpTool } from '@superbaileys/ai';
import { currentToolIds } from '@superbaileys/bot-engine';
import {
  type AuditActor,
  type AuthCipher,
  createGlobalMcp,
  createMcpServer,
  type Db,
  type DiscoveryOutcome,
  deleteGlobalMcp,
  deleteMcpServer,
  getGlobalMcp,
  getHidden,
  getHiddenTools,
  getMcpServer,
  globalDiscoveryTarget,
  InboxError,
  listGlobalMcp,
  listMcpServers,
  type McpDiscoveryTarget,
  type McpKind,
  saveDiscovery,
  setHidden,
  type Tx,
  updateGlobalMcp,
  updateMcpServer,
  withSystem,
  workspaceDiscoveryTarget,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import type { Auth } from './session.js';

// MCP servers (35-mcp-servers S1, S3): a workspace's servers on Bots › MCPs, the instance's global
// servers in Platform › AI, and what a workspace hides. Discovery runs outside any transaction (the
// server may take 15 s), then its result is stored only if the row did not change meanwhile.

/** What discovery calls; tests swap it for a local server behind no guard. */
export type McpDiscover = (target: McpTarget) => Promise<McpTool[]>;

export interface McpRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  redis: Redis;
  /** HKDF info `mcp_servers/v1` (door 2). */
  cipher: AuthCipher;
  /** `AI_PRIVATE_HOSTS`: refused for workspace servers, allowed for global ones (criteria 3, 24). */
  privateHosts: readonly string[];
  /** Platform › AI's global servers need the owner pool; absent = no admin routes. */
  ownerDb?: Db;
  discover?: McpDiscover;
}

/** "Discover tools" per workspace (or per super-admin) per minute (plan Surface). */
export const DISCOVER_PER_MINUTE = 10;
/** The status stored when the headers cannot be decrypted (the instance key changed). */
export const KEY_UNREADABLE = 'mcp_key_unreadable';

const header = z
  .object({ name: z.string().max(200), value: z.string().max(4000).optional() })
  .strict();
const serverBody = z
  .object({
    name: z.string().max(1000),
    url: z.string().max(2000),
    headers: z.array(header).max(20).default([]),
  })
  .strict();
const workspaceBody = serverBody.extend({ workspaceId: z.string().uuid() }).strict();
const serverPatch = z
  .object({
    name: z.string().max(1000).optional(),
    url: z.string().max(2000).optional(),
    headers: z.array(header).max(20).optional(),
  })
  .strict();
const globalBody = serverBody.extend({ dailyPerWorkspace: z.number().int().optional() }).strict();
const globalPatch = serverPatch.extend({ dailyPerWorkspace: z.number().int().optional() }).strict();
const hiddenBody = z
  .object({
    mcp: z.array(z.string().max(64)).max(200),
    skills: z.array(z.string().max(64)).max(200),
    tools: z.array(z.string().max(40)).max(20).transform(currentToolIds),
  })
  .strict();
const listQuery = z.object({ workspaceId: z.string().uuid() });

const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function registerMcpRoutes(app: FastifyInstance, c: McpRouteContext): void {
  const { authed, scoped, idParam, redis, cipher, ownerDb } = c;
  const rules = { privateHosts: c.privateHosts };
  const discover: McpDiscover = c.discover ?? ((target) => discoverTools(target));
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  /** Calls the server and turns any failure into the stored code (criterion 8). */
  const outcomeOf = async (
    kind: McpKind,
    t: McpDiscoveryTarget | { unreadable: true },
  ): Promise<DiscoveryOutcome> => {
    if ('unreadable' in t) return { code: KEY_UNREADABLE };
    try {
      const tools = await discover({
        url: t.url,
        headers: t.headers,
        privateHosts: kind === 'global' ? c.privateHosts : [],
      });
      return { tools };
    } catch (err) {
      if (err instanceof McpError) return { code: err.statusCode };
      throw err;
    }
  };

  // ---------------------------------------------------------------- workspace servers (S1)

  const discoverWorkspace = async (auth: Auth, id: string) => {
    const target = await scoped(auth, (tx) =>
      workspaceDiscoveryTarget(tx, actorOf(auth), cipher, id),
    );
    const outcome = await outcomeOf('workspace', target);
    const version = 'unreadable' in target ? null : target.version;
    await scoped(auth, (tx) => saveDiscovery(tx, 'workspace', id, version, outcome));
    return scoped(auth, (tx) => getMcpServer(tx, actorOf(auth), id));
  };

  app.get(
    '/mcp-servers',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      return scoped(auth, (tx) => listMcpServers(tx, actorOf(auth), q.workspaceId));
    }),
  );

  app.post(
    '/mcp-servers',
    authed(async (req, reply, auth) => {
      const body = parse(workspaceBody, req.body);
      const created = await scoped(auth, (tx) =>
        createMcpServer(tx, actorOf(auth), cipher, rules, body),
      );
      // Criterion 2: discovery at once; the save stands whatever the server answers.
      const item = await discoverWorkspace(auth, created.id);
      return reply.code(201).send(item);
    }),
  );

  app.get(
    '/mcp-servers/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getMcpServer(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.patch(
    '/mcp-servers/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = defined(parse(serverPatch, req.body));
      const { item, headersDropped, rediscover } = await scoped(auth, (tx) =>
        updateMcpServer(tx, actorOf(auth), cipher, rules, id, body),
      );
      // Criterion 10: a changed URL or header runs a discovery.
      return { ...(rediscover ? await discoverWorkspace(auth, id) : item), headersDropped };
    }),
  );

  app.delete(
    '/mcp-servers/:id',
    authed(async (req, reply, auth) => {
      await scoped(auth, (tx) => deleteMcpServer(tx, actorOf(auth), idParam(req)));
      return reply.code(204).send();
    }),
  );

  app.post(
    '/mcp-servers/:id/discover',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      // Access first (404/403 before 429), then the per-workspace rate.
      const server = await scoped(auth, (tx) => getMcpServer(tx, actorOf(auth), id));
      const workspaceId = await scoped(auth, (tx) =>
        workspaceDiscoveryTarget(tx, actorOf(auth), cipher, id).then((t) =>
          'unreadable' in t ? null : t.workspaceId,
        ),
      );
      const rateKey = `ai:mcpdiscover:${workspaceId ?? server.id}`;
      if (!(await withinRate(redis, rateKey, DISCOVER_PER_MINUTE))) {
        throw new InboxError(429, 'discover_rate_limited');
      }
      return discoverWorkspace(auth, id);
    }),
  );

  // ---------------------------------------------------------------- hidden global items (S3)

  app.get(
    '/workspaces/:id/ai-hidden',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getHidden(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.get(
    '/workspaces/:id/ai-hidden/tools',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getHiddenTools(tx, actorOf(auth), idParam(req))),
    ),
  );

  app.put(
    '/workspaces/:id/ai-hidden',
    authed(async (req, _reply, auth) => {
      const body = parse(hiddenBody, req.body);
      return scoped(auth, (tx) => setHidden(tx, actorOf(auth), idParam(req), body));
    }),
  );

  // ---------------------------------------------------------------- global servers (S3)

  if (!ownerDb) return;
  const superAdmin = <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, actor: AuditActor) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      return fn(req, reply, { id: auth.session.user.id, name: auth.session.user.name });
    });
  const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(ownerDb, fn);

  const discoverGlobal = async (id: string) => {
    const target = await sys((tx) => globalDiscoveryTarget(tx, cipher, id));
    const outcome = await outcomeOf('global', target);
    const version = 'unreadable' in target ? null : target.version;
    await sys((tx) => saveDiscovery(tx, 'global', id, version, outcome));
    return sys((tx) => getGlobalMcp(tx, id));
  };

  app.get(
    '/admin/ai/mcp',
    superAdmin(async () => ({ items: await sys((tx) => listGlobalMcp(tx)) })),
  );

  app.post(
    '/admin/ai/mcp',
    superAdmin(async (req, reply, actor) => {
      const body = parse(globalBody, req.body);
      const created = await sys((tx) => createGlobalMcp(tx, actor, cipher, rules, body));
      return reply.code(201).send(await discoverGlobal(created.id));
    }),
  );

  app.patch(
    '/admin/ai/mcp/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      const body = defined(parse(globalPatch, req.body));
      const { item, headersDropped, rediscover } = await sys((tx) =>
        updateGlobalMcp(tx, actor, cipher, rules, id, body),
      );
      return { ...(rediscover ? await discoverGlobal(id) : item), headersDropped };
    }),
  );

  app.delete(
    '/admin/ai/mcp/:id',
    superAdmin(async (req, reply, actor) => {
      await sys((tx) => deleteGlobalMcp(tx, actor, idParam(req)));
      return reply.code(204).send();
    }),
  );

  app.post(
    '/admin/ai/mcp/:id/discover',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      await sys((tx) => getGlobalMcp(tx, id));
      if (!(await withinRate(redis, `ai:mcpdiscover:admin:${actor.id}`, DISCOVER_PER_MINUTE))) {
        throw new InboxError(429, 'discover_rate_limited');
      }
      return discoverGlobal(id);
    }),
  );
}
