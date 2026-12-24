import {
  createDepartment,
  deleteDepartment,
  departmentAssignees,
  getConversation,
  InboxError,
  listDepartments,
  moveToDepartment,
  updateDepartment,
} from '@superbaileys/db';
import { markPanelOnline } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Departments of the inbox (58-inbox-queues). Rules live in `@superbaileys/db`; these parse and scope
// (AD-018), and keep in Redis who is using the panel.

export interface DepartmentRouteContext extends CrmRouteContext {
  redis: Redis;
}

const uuid = z.string().uuid();
const departmentPatch = z
  .object({
    name: z.string().max(200),
    autoAssign: z.boolean(),
    maxOpen: z.number(),
    memberIds: z.array(uuid).max(1000),
    // the department's bot (75-queue-bot): null for none
    botAgentId: uuid.nullable(),
  })
  .partial()
  .strict();
const departmentBody = departmentPatch
  .required()
  .extend({ workspaceId: uuid, botAgentId: uuid.nullable().optional() })
  .strict();

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, code: string): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new InboxError(400, code);
  return parsed.data;
}

export function registerDepartmentRoutes(app: FastifyInstance, c: DepartmentRouteContext): void {
  const { authed, scoped, idParam } = c;

  /** Of one workspace, or of every workspace the person sees (the inbox asks without one). */
  app.get(
    '/departments',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(
        z.object({ workspaceId: uuid.optional() }),
        req.query,
        'invalid_request',
      );
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listDepartments(tx, auth.actor, workspaceId));
    }),
  );

  app.get(
    '/departments/assignees',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(z.object({ workspaceId: uuid }), req.query, 'invalid_request');
      return scoped(auth, (tx) => departmentAssignees(tx, auth.actor, workspaceId));
    }),
  );

  app.post(
    '/departments',
    authed(async (req, reply, auth) => {
      const body = parse(departmentBody, req.body, 'invalid_department');
      return reply
        .code(201)
        .send(await scoped(auth, (tx) => createDepartment(tx, auth.actor, body)));
    }),
  );

  app.patch(
    '/departments/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(departmentPatch, req.body, 'invalid_department');
      const r = await scoped(auth, (tx) => updateDepartment(tx, auth.actor, id, body));
      for (const e of r.conversations) await c.publish({ ...e, kind: 'message' });
      return r.department;
    }),
  );

  app.delete(
    '/departments/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const ended = await scoped(auth, (tx) => deleteDepartment(tx, auth.actor, id));
      for (const e of ended) await c.publish({ ...e, kind: 'message' });
      return reply.code(204).send();
    }),
  );

  app.post(
    '/conversations/:id/department',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = z.object({ departmentId: uuid }).strict().safeParse(req.body);
      if (!body.success) throw new InboxError(422, 'invalid_department');
      const changed = await scoped(auth, (tx) =>
        moveToDepartment(tx, id, auth.actor, body.data.departmentId),
      );
      await c.publish({ ...changed, kind: 'conversation' });
      return scoped(auth, (tx) => getConversation(tx, id, auth.actor));
    }),
  );

  // The panel is visible and in use (criterion 10); the browser sends it every 25 s.
  app.post(
    '/me/presence',
    authed(async (_req, reply, auth) => {
      const workspaces = auth.access.workspaces.map((x) => x.id);
      await markPanelOnline(c.redis, workspaces, auth.actor.id);
      return reply.code(204).send();
    }),
  );
}
