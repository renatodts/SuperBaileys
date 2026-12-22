import { InboxError, listStoreEvents, retryStoreEvent } from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import type { StoreRouteContext } from './store-routes.js';

// The page of events of a company's store (73-store-check S3, AD-093). Rules live in
// `@superbaileys/db`.

export const EVENT_RETRIES_PER_MINUTE = 60;

const listQuery = z
  .object({
    companyId: z.string().uuid(),
    failed: z.enum(['0', '1']).optional(),
    cursor: z.string().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();

export function registerStoreEventRoutes(app: FastifyInstance, c: StoreRouteContext): void {
  const { authed, scoped, idParam } = c;

  app.get(
    '/store-events',
    authed(async (req, _reply, auth) => {
      const parsed = listQuery.safeParse(req.query ?? {});
      if (!parsed.success) throw new InboxError(400, 'invalid_request');
      const { companyId, failed, cursor, limit } = parsed.data;
      return scoped(auth, (tx) =>
        listStoreEvents(tx, actorOf(auth), companyId, { failed: failed === '1', cursor, limit }),
      );
    }),
  );

  app.post(
    '/store-events/:id/retry',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const id = idParam(req);
      if (!(await withinRate(c.redis, `store:events:retry:${a.id}`, EVENT_RETRIES_PER_MINUTE))) {
        throw new InboxError(429, 'store_rate_limited');
      }
      const r = await scoped(auth, (tx) => retryStoreEvent(tx, a, id));
      await c.publish({ agencyId: r.agencyId, companyId: r.companyId, kind: 'deal' });
      if (r.check) c.hintCheck();
      else c.hint();
      return { id };
    }),
  );
}
