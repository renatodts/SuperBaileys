import {
  type AuthCipher,
  createWebhook,
  type Db,
  deleteWebhook,
  findWebhook,
  InboxError,
  listWebhooks,
  noteRefusal,
  receiveWebhook,
  rotateWebhook,
  updateWebhook,
  type WebhookRefusal,
  webhookSecret,
} from '@superbaileys/db';
import { enqueueBotHook } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Webhooks (51-http-integrations S3): the admin's routes, and the public receiver another system
// calls without a session. Nothing here logs the address, a header or the body (criterion 34).

export interface HookRouteContext extends Pick<CrmRouteContext, 'authed' | 'scoped' | 'idParam'> {
  db: Db;
  redis: Redis;
  queuePrefix?: string | undefined;
  /** HKDF info `bot_webhooks/v1` (door 3). */
  cipher: AuthCipher;
}

/** Requests a minute per webhook (criterion 24). */
export const HOOKS_PER_MINUTE = 60;
/** Read a little past the limit, so an oversized request is listed for the admin. */
const READ_MAX = 1024 * 1024;

const STATUS: Record<WebhookRefusal, number> = {
  too_large: 413,
  invalid_signature: 401,
  invalid_json: 400,
  invalid_phone: 422,
  rate_limited: 429,
};

const path = z.string().max(400);
const fields = z
  .object({
    name: z.string().max(1000),
    numberId: z.string().uuid(),
    phonePath: path,
    namePath: path.nullable(),
    vars: z.array(z.object({ path, name: z.string().max(100) }).strict()).max(50),
    allowNew: z.boolean(),
    active: z.boolean(),
    signing: z
      .object({ header: z.string().max(200), secret: z.string().max(1000).optional() })
      .strict()
      .nullable(),
  })
  .partial()
  .strict();
const newWebhook = fields.required({ name: true, numberId: true });

export function registerHookRoutes(app: FastifyInstance, c: HookRouteContext): void {
  const { authed, scoped, idParam, cipher, db, redis } = c;
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  app.get(
    '/bot-agents/:id/webhooks',
    authed(async (req, _reply, auth) => ({
      items: await scoped(auth, (tx) => listWebhooks(tx, auth.actor, idParam(req))),
    })),
  );

  app.post(
    '/bot-agents/:id/webhooks',
    authed(async (req, reply, auth) => {
      const input = parse(newWebhook, req.body);
      const item = await scoped(auth, (tx) =>
        createWebhook(tx, auth.actor, cipher, idParam(req), input),
      );
      return reply.code(201).header('cache-control', 'no-store').send(item);
    }),
  );

  app.patch(
    '/bot-webhooks/:id',
    authed(async (req, _reply, auth) => {
      const patch = parse(fields, req.body);
      return scoped(auth, (tx) => updateWebhook(tx, auth.actor, cipher, idParam(req), patch));
    }),
  );

  app.get(
    '/bot-webhooks/:id/address',
    authed(async (req, reply, auth) => {
      const address = await scoped(auth, (tx) =>
        webhookSecret(tx, auth.actor, cipher, idParam(req)),
      );
      return reply.header('cache-control', 'no-store').send(address);
    }),
  );

  app.post(
    '/bot-webhooks/:id/rotate',
    authed(async (req, reply, auth) => {
      const item = await scoped(auth, (tx) => rotateWebhook(tx, auth.actor, cipher, idParam(req)));
      return reply.header('cache-control', 'no-store').send(item);
    }),
  );

  app.delete(
    '/bot-webhooks/:id',
    authed(async (req, _reply, auth) => {
      await scoped(auth, (tx) => deleteWebhook(tx, auth.actor, idParam(req)));
      return { ok: true };
    }),
  );

  // The public receiver: its own scope, so the raw-body parser reaches no other route.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    // the body is read as JSON whatever the sender calls it, also with a malformed type
    scope.addHook('onRequest', async (req) => {
      req.headers['content-type'] = 'application/octet-stream';
    });
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: READ_MAX },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      '/hooks/:id/:secret',
      { bodyLimit: READ_MAX, config: { csrf: false } },
      async (req, reply) => {
        const { id, secret } = req.params as { id: string; secret: string };
        const refuse = (code: WebhookRefusal) => reply.code(STATUS[code]).send({ error: code });
        const tenant = await findWebhook(db, id, secret);
        if (!tenant) return reply.code(404).send({ error: 'not_found' });
        const minute = `bot-hooks:minute:${id.toLowerCase()}:${Math.floor(Date.now() / 60_000)}`;
        const n = await redis.incr(minute);
        if (n === 1) await redis.expire(minute, 120);
        if (n > HOOKS_PER_MINUTE) {
          // once a minute is enough to tell the admin
          if (n === HOOKS_PER_MINUTE + 1) await noteRefusal(db, tenant, id, 'rate_limited');
          return refuse('rate_limited');
        }
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const r = await receiveWebhook(db, cipher, tenant, id, {
          secret,
          body,
          header: (name) => {
            const v = req.headers[name.toLowerCase()];
            return Array.isArray(v) ? v[0] : v;
          },
        });
        if (!r.ok) return refuse(r.code);
        // a failure here answers 500: the sender repeats, and the repeat queues the same call
        if (r.queue) {
          await enqueueBotHook(redis, { ...tenant, callId: r.id }, { prefix: c.queuePrefix });
        }
        return reply.code(202).send({ ok: true, id: r.id });
      },
    );
  });
}
