import {
  type AuditActor,
  createGlobalSkill,
  type Db,
  deleteGlobalSkill,
  getGlobalSkill,
  InboxError,
  listGlobalSkills,
  type Tx,
  updateGlobalSkill,
  withSystem,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Auth } from './session.js';

// Admin › IA (18-ai-tools S3, S4, criteria 25, 28-36): the instance's default tools, web search
// and global skills. Only the super-admin, re-checked on every request; writes go through the
// owner pool because the runtime role may only read these tables (door 1).

export interface AiAdminContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  idParam: (req: FastifyRequest) => string;
  ownerDb: Db;
  redis: Redis;
}

const skillBody = z
  .object({
    name: z.string().max(1000),
    when: z.string().max(5000),
    content: z.string().max(100_000),
  })
  .strict();
const skillPatch = skillBody.partial().strict();

export function registerAiAdminRoutes(app: FastifyInstance, c: AiAdminContext): void {
  const { authed, idParam, ownerDb } = c;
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
