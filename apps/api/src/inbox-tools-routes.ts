import {
  createQuickReply,
  deleteQuickReply,
  InboxError,
  listQuickReplies,
  openedByOwner,
  typingTarget,
  updateQuickReply,
  viewerNames,
  viewingTarget,
} from '@superbaileys/db';
import { enqueuePresence, enqueuePresenceWatch } from '@superbaileys/shared';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Quick replies, who is viewing and the customer typing (57-inbox-replies). Rules live in
// `@superbaileys/db`; these parse, scope (AD-018) and keep the short-lived viewer set in Redis.

export interface InboxToolsContext extends CrmRouteContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  log: FastifyBaseLogger;
}

/** A viewer is gone this long after the last heartbeat, sent every 20 s. */
export const VIEWING_TTL_MS = 45_000;
const viewingKey = (conversationId: string) => `inbox:viewing:${conversationId}`;

const uuid = z.string().uuid();
const replyBody = z
  .object({ workspaceId: uuid, shortcut: z.string().max(200), text: z.string().max(20_000) })
  .strict();
const replyPatch = replyBody.omit({ workspaceId: true }).partial().strict();
/** One browser tab, so closing one of two tabs of a person does not make them leave. */
const tabBody = z.object({ tab: uuid }).strict();
const typingBody = z.object({ state: z.enum(['composing', 'paused']) }).strict();
/** One "typing…" per person and conversation this often at most; the browser renews every 8 s. */
export const TYPING_EVERY_MS = 4_000;
const typingKey = (conversationId: string, userId: string) =>
  `inbox:typing:${conversationId}:${userId}`;

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) throw new InboxError(400, 'invalid_request');
  return parsed.data;
}

export function registerInboxToolsRoutes(app: FastifyInstance, c: InboxToolsContext): void {
  const { authed, scoped, idParam, redis } = c;

  // ------------------------------------------------------------------ quick replies (S1)

  app.get(
    '/quick-replies',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(z.object({ workspaceId: uuid }), req.query);
      return scoped(auth, (tx) => listQuickReplies(tx, auth.actor, workspaceId));
    }),
  );

  app.post(
    '/quick-replies',
    authed(async (req, reply, auth) => {
      const body = parse(replyBody, req.body);
      const row = await scoped(auth, (tx) => createQuickReply(tx, auth.actor, body));
      return reply.code(201).send(row);
    }),
  );

  app.patch(
    '/quick-replies/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(replyPatch, req.body);
      return scoped(auth, (tx) => updateQuickReply(tx, auth.actor, id, body));
    }),
  );

  app.delete(
    '/quick-replies/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      await scoped(auth, (tx) => deleteQuickReply(tx, auth.actor, id));
      return reply.code(204).send();
    }),
  );

  // ------------------------------------------------------------------ viewing and typing (S3, S4)

  /** People whose tabs are alive in the set, without `except`. */
  const viewersOf = async (id: string, now: number, except: string) => {
    const members = await redis.zrangebyscore(viewingKey(id), `(${now}`, '+inf');
    return [...new Set(members.map((m) => m.split(':')[0] as string))].filter((u) => u !== except);
  };

  app.post(
    '/conversations/:id/viewing',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const { tab } = parse(tabBody, req.body);
      const target = await scoped(auth, async (tx) => {
        const t = await viewingTarget(tx, id, auth.actor);
        // given by round-robin and now on its owner's screen (58-inbox-queues criterion 20)
        await openedByOwner(tx, id, auth.actor.id);
        return t;
      });
      const now = Date.now();
      const key = viewingKey(id);
      const me = auth.actor.id;
      const before = await redis.zrangebyscore(key, `(${now}`, '+inf');
      await redis
        .multi()
        .zremrangebyscore(key, '-inf', now)
        .zadd(key, now + VIEWING_TTL_MS, `${me}:${tab}`)
        .pexpire(key, VIEWING_TTL_MS)
        .exec();
      const others = await viewersOf(id, now, me);
      const { watch, ...tenant } = target;
      // Only an arrival somebody else can see is news (criterion 18).
      if (others.length > 0 && !before.some((m) => m.startsWith(`${me}:`))) {
        await c.publish({ ...tenant, conversationId: id, kind: 'viewing' });
      }
      if (watch) {
        await enqueuePresenceWatch(
          redis,
          { ...tenant, numberId: watch.numberId, conversationId: id, jids: watch.jids },
          { prefix: c.queuePrefix },
        ).catch((err: Error) =>
          c.log.warn({ err: { message: err.message } }, 'queueing a typing watch failed'),
        );
      }
      return { viewers: await scoped(auth, (tx) => viewerNames(tx, others)) };
    }),
  );

  app.delete(
    '/conversations/:id/viewing',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const { tab } = parse(tabBody, req.query);
      const { watch: _, ...tenant } = await scoped(auth, (tx) => viewingTarget(tx, id, auth.actor));
      const me = auth.actor.id;
      const removed = await redis.zrem(viewingKey(id), `${me}:${tab}`);
      if (removed > 0) {
        const now = Date.now();
        const left = await redis.zrangebyscore(viewingKey(id), `(${now}`, '+inf');
        const gone = !left.some((m) => m.startsWith(`${me}:`));
        if (gone && left.length > 0) {
          await c.publish({ ...tenant, conversationId: id, kind: 'viewing' });
        }
      }
      return reply.code(204).send();
    }),
  );

  // ------------------------------------------------------------------ the attendant typing (AD-078)

  /**
   * The attendant types in the message box: the customer sees "typing…" (`composing`), gone with
   * `paused`. `{sent}` says whether it went out, so the box can show it; a renewal inside
   * `TYPING_EVERY_MS` counts as sent and queues nothing.
   */
  app.post(
    '/conversations/:id/typing',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const { state } = parse(typingBody, req.body);
      const target = await scoped(auth, (tx) => typingTarget(tx, id, auth.actor, state));
      if (!target) return { sent: false };
      const key = typingKey(id, auth.actor.id);
      if (state === 'composing') {
        const fresh = await redis.set(key, '1', 'PX', TYPING_EVERY_MS, 'NX');
        if (!fresh) return { sent: true };
      } else {
        await redis.del(key);
      }
      try {
        await enqueuePresence(redis, { ...target, state }, { prefix: c.queuePrefix });
      } catch (err) {
        c.log.warn({ err: { message: (err as Error).message } }, 'queueing typing failed');
        await redis.del(key);
        return { sent: false };
      }
      return { sent: state === 'composing' };
    }),
  );
}
