import {
  createQueue,
  deleteQueue,
  getConversation,
  InboxError,
  listQueues,
  moveToQueue,
  queueAssignees,
  updateQueue,
} from '@superbaileys/db';
import { markPanelOnline } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Queues of the inbox (58-inbox-queues). Rules live in `@superbaileys/db`; these parse and scope
// (AD-018), and keep in Redis who is using the panel.

export interface QueueRouteContext extends CrmRouteContext {
  redis: Redis;
}

const uuid = z.string().uuid();
const queuePatch = z
  .object({
    name: z.string().max(200),
    autoAssign: z.boolean(),
    maxOpen: z.number(),
    memberIds: z.array(uuid).max(1000),
    // the queue's bot (75-queue-bot): null for none
    botAgentId: uuid.nullable(),
  })
  .partial()
  .strict();
const queueBody = queuePatch
  .required()
  .extend({ companyId: uuid, botAgentId: uuid.nullable().optional() })
  .strict();

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown, code: string): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new InboxError(400, code);
  return parsed.data;
}

export function registerQueueRoutes(app: FastifyInstance, c: QueueRouteContext): void {
  const { authed, scoped, idParam } = c;

  /** Of one company, or of every company the person sees (the inbox asks without one). */
  app.get(
    '/queues',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(
        z.object({ companyId: uuid.optional() }),
        req.query,
        'invalid_request',
      );
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listQueues(tx, auth.actor, companyId));
    }),
  );

  app.get(
    '/queues/assignees',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(z.object({ companyId: uuid }), req.query, 'invalid_request');
      return scoped(auth, (tx) => queueAssignees(tx, auth.actor, companyId));
    }),
  );

  app.post(
    '/queues',
    authed(async (req, reply, auth) => {
      const body = parse(queueBody, req.body, 'invalid_queue');
      return reply.code(201).send(await scoped(auth, (tx) => createQueue(tx, auth.actor, body)));
    }),
  );

  app.patch(
    '/queues/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(queuePatch, req.body, 'invalid_queue');
      const r = await scoped(auth, (tx) => updateQueue(tx, auth.actor, id, body));
      for (const e of r.conversations) await c.publish({ ...e, kind: 'message' });
      return r.queue;
    }),
  );

  app.delete(
    '/queues/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const ended = await scoped(auth, (tx) => deleteQueue(tx, auth.actor, id));
      for (const e of ended) await c.publish({ ...e, kind: 'message' });
      return reply.code(204).send();
    }),
  );

  app.post(
    '/conversations/:id/queue',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = z.object({ queueId: uuid }).strict().safeParse(req.body);
      if (!body.success) throw new InboxError(422, 'invalid_queue');
      const changed = await scoped(auth, (tx) =>
        moveToQueue(tx, id, auth.actor, body.data.queueId),
      );
      await c.publish({ ...changed, kind: 'conversation' });
      return scoped(auth, (tx) => getConversation(tx, id, auth.actor));
    }),
  );

  // The panel is visible and in use (criterion 10); the browser sends it every 25 s.
  app.post(
    '/me/presence',
    authed(async (_req, reply, auth) => {
      const agencies = new Set(auth.access.companies.map((x) => x.agencyId));
      for (const id of agencies) await markPanelOnline(c.redis, id, auth.actor.id);
      return reply.code(204).send();
    }),
  );
}
