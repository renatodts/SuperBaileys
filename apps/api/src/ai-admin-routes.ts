import { type AiClient, SEARCH_CODE_TEXT, searchWeb, type WebOptions } from '@superbaileys/ai';
import { currentToolIds, takeInstanceSearch } from '@superbaileys/bot-engine';
import {
  type AiConfig,
  type AuditActor,
  type AuthCipher,
  adminAiView,
  createGlobalSkill,
  type Db,
  deleteGlobalSkill,
  getGlobalSkill,
  InboxError,
  listGlobalSkills,
  readAiSettings,
  searchConfigOf,
  type Tx,
  updateAiSettings,
  updateGlobalSkill,
  withSystem,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { registerAiConnectionRoutes } from './ai-connection-routes.js';
import type { Auth } from './session.js';

// Platform › AI (18-ai-tools S3, S4, criteria 25, 28-36): the instance's default tools, web search
// and global skills. Only the super-admin, re-checked on every request; writes go through the
// owner pool because the runtime role may only read these tables (door 1).

export interface AiAdminContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  ownerDb: Db;
  redis: Redis;
  settingsCipher: AuthCipher;
  web: WebOptions;
  cfg: AiConfig;
  client: AiClient;
}

/** "Test search" calls per super-admin per minute (plan Surface). */
export const SEARCH_TESTS_PER_MINUTE = 10;

const settingsPatch = z
  .object({
    disabledTools: z.array(z.string().max(40)).max(20).transform(currentToolIds).optional(),
    crmTools: z.array(z.string().max(40)).max(20).transform(currentToolIds).optional(),
    search: z
      .object({
        provider: z.enum(['none', 'tavily', 'searxng']),
        url: z.string().max(1000).optional(),
        key: z.string().max(2000).optional(),
        dailyPerWorkspace: z.number().int().optional(),
        monthlyInstance: z.number().int().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const skillBody = z
  .object({
    name: z.string().max(1000),
    when: z.string().max(5000),
    content: z.string().max(100_000),
  })
  .strict();
const skillPatch = skillBody.partial().strict();

export function registerAiAdminRoutes(app: FastifyInstance, c: AiAdminContext): void {
  const { authed, idParam, ownerDb, redis } = c;
  const superAdmin = <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, actor: AuditActor) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      return fn(req, reply, { id: auth.session.user.id, name: auth.session.user.name });
    });
  const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(ownerDb, fn);
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  registerAiConnectionRoutes(app, {
    superAdmin,
    authed: c.authed,
    scoped: c.scoped,
    idParam,
    ownerDb,
    redis,
    cfg: c.cfg,
    client: c.client,
  });

  // ---------------------------------------------------------------- settings (28-33, 36, 42)

  const view = (tx: Tx) =>
    readAiSettings(tx).then(async (s) => ({
      ...adminAiView(s),
      skills: await listGlobalSkills(tx),
    }));

  app.get(
    '/admin/ai',
    superAdmin(async () => sys(view)),
  );

  app.patch(
    '/admin/ai',
    superAdmin(async (req, _reply, actor) => {
      const body = parse(settingsPatch, req.body);
      return sys(async (tx) => {
        await updateAiSettings(tx, actor, c.settingsCipher, c.web.privateHosts, body);
        return view(tx);
      });
    }),
  );

  // "Test search" (criterion 33): the stored provider, a code and its text, never the key
  app.post(
    '/admin/ai/search-test',
    superAdmin(async (req, _reply, actor) => {
      const { query } = parse(z.object({ query: z.string().min(1).max(300) }).strict(), req.body);
      const minute = Math.floor(Date.now() / 60_000);
      const k = `ai:search-test:${actor.id}:${minute}`;
      const n = await redis.incr(k);
      if (n === 1) await redis.expire(k, 70);
      if (n > SEARCH_TESTS_PER_MINUTE) throw new InboxError(429, 'test_rate_limited');
      const settings = await sys((tx) => readAiSettings(tx));
      const config = searchConfigOf(settings, c.settingsCipher);
      if (!config) return { ok: false, code: 'no_provider', text: 'Nenhum provedor configurado.' };
      // a test spends the provider's credits too: it counts in the month (review 5)
      if (!(await takeInstanceSearch(redis, settings.searchMonthlyInstance, new Date()))) {
        return {
          ok: false,
          code: 'search_monthly_limit',
          text: 'Limite de buscas do mês atingido.',
        };
      }
      const r = await searchWeb(config, query.trim(), c.web);
      if (!r.ok) return { ok: false, code: r.code, text: SEARCH_CODE_TEXT[r.code] };
      return { ok: true, results: r.results.map((h) => ({ title: h.title, url: h.url })) };
    }),
  );

  // ---------------------------------------------------------------- global skills (25, 28)

  app.get(
    '/admin/ai/skills',
    superAdmin(async () => sys((tx) => listGlobalSkills(tx))),
  );

  app.post(
    '/admin/ai/skills',
    superAdmin(async (req, reply, actor) => {
      const body = parse(skillBody, req.body);
      const created = await sys((tx) => createGlobalSkill(tx, actor, body));
      return reply.code(201).send(created);
    }),
  );

  app.get(
    '/admin/ai/skills/:id',
    superAdmin(async (req) => sys((tx) => getGlobalSkill(tx, idParam(req)))),
  );

  app.patch(
    '/admin/ai/skills/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = idParam(req);
      const body = parse(skillPatch, req.body);
      const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
      return sys((tx) => updateGlobalSkill(tx, actor, id, patch));
    }),
  );

  app.delete(
    '/admin/ai/skills/:id',
    superAdmin(async (req, reply, actor) => {
      await sys((tx) => deleteGlobalSkill(tx, actor, idParam(req)));
      return reply.code(204).send();
    }),
  );
}
