import { eraseContact, InboxError, type PersonKeys, previewErasure } from '@superbaileys/db';
import { hintPrivacy, removeSends } from '@superbaileys/shared';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Erasing a person (93-privacy S1, AD-113). Rules live in `@superbaileys/db` erasure.ts. Logs hold ids and
// counts only.

export interface PrivacyRouteContext extends CrmRouteContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  personKeys: PersonKeys;
  log: FastifyBaseLogger;
}

/** Who the dialog named: it is refused when they changed meanwhile. */
const eraseBody = z.object({ name: z.string().nullable(), phone: z.string().nullable() }).strict();

export function registerPrivacyRoutes(app: FastifyInstance, c: PrivacyRouteContext): void {
  const { authed, scoped, idParam } = c;

  app.get(
    '/contacts/:id/erasure',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => previewErasure(tx, auth.actor, idParam(req))),
    ),
  );

  app.post(
    '/contacts/:id/erasure',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const seen = eraseBody.safeParse(req.body);
      if (!seen.success) throw new InboxError(400, 'invalid_request');
      const done = await scoped(auth, (tx) =>
        eraseContact(tx, auth.actor, id, { personKeys: c.personKeys, seen: seen.data }),
      );
      const { agencyId, companyId, counts } = done;
      c.log.info({ contactId: id, companyId, ...counts }, 'contact erased');
      // it is erased whatever happens from here: a job left finds no message, and the sweep comes anyway
      const queues = { prefix: c.queuePrefix };
      await removeSends(c.redis, done.sends, queues).catch((err: unknown) =>
        c.log.warn(
          { contactId: id, error: err instanceof Error ? err.name : 'unknown' },
          'removing the sends of an erased contact failed',
        ),
      );
      await hintPrivacy(c.redis, queues).catch(() => undefined);
      const of = { agencyId, companyId };
      const events = [
        ...done.conversations.map((v) => ({ ...v, kind: 'conversation' as const })),
        { ...of, kind: 'contact' as const, contactId: id },
        ...(counts.deals ? [{ ...of, kind: 'deal' as const, contactId: id }] : []),
        ...(counts.orders ? [{ ...of, kind: 'order' as const, contactId: id }] : []),
      ];
      for (const e of events) await c.publish(e).catch(() => undefined);
      return { counts };
    }),
  );
}
