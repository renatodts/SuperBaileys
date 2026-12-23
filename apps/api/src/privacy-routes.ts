import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  claimPersonData,
  closeRequest,
  companyPrivacy,
  eraseContact,
  InboxError,
  LEGAL_BASES,
  listRequests,
  type PersonKeys,
  PRIVACY_LAWS,
  personDataDone,
  personMessages,
  planPersonData,
  previewErasure,
  previewRetention,
  REQUEST_KINDS,
  REQUEST_OUTCOMES,
  RETENTION_MONTHS,
  registerRequest,
  savePrivacy,
  saveRetention,
} from '@superbaileys/db';
import { hintPrivacy, removeSends } from '@superbaileys/shared';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';
import type { MediaDeps } from './media-routes.js';
import { personEntries, s3Files } from './person-zip.js';
import { zipOf } from './zip.js';

// Erasing a person, their copy and what people ask (93-privacy S1, S4, S5, AD-113). Rules live in
// `@superbaileys/db`: erasure.ts, person-data.ts and privacy-requests.ts. Logs hold ids and counts only.

export interface PrivacyRouteContext extends CrmRouteContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  personKeys: PersonKeys;
  /** Where the files of a copy are; without it they are listed as missing. */
  media?: MediaDeps | undefined;
  log: FastifyBaseLogger;
}

/** Who the dialog named: it is refused when they changed meanwhile. */
const eraseBody = z.object({ name: z.string().nullable(), phone: z.string().nullable() }).strict();

const COPIES_PER_MINUTE = 5;
/** How long the address of a copy works after it is asked for. */
const TICKET_S = 60;
const ticketKey = (ticket: string) => `privacy:copy:${ticket}`;

const detailsBody = z
  .object({
    law: z.enum(PRIVACY_LAWS),
    controller: z.string().max(400),
    contactEmail: z.string().max(400),
    basis: z.enum(LEGAL_BASES).nullable(),
  })
  .strict();
const requestBody = z
  .object({
    contactId: z.string().uuid(),
    kind: z.enum(REQUEST_KINDS),
    // a year typed halfway is a day long ago
    receivedOn: z.iso.date().refine((v) => v >= '2000-01-01'),
  })
  .strict();
const monthsBody = z.literal([...RETENTION_MONTHS]);
const closeBody = z.object({ outcome: z.enum(REQUEST_OUTCOMES) }).strict();
const pageQuery = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new InboxError(400, 'invalid_request');
  return r.data;
}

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
      const seen = parse(eraseBody, req.body);
      const done = await scoped(auth, (tx) =>
        eraseContact(tx, auth.actor, id, { personKeys: c.personKeys, seen }),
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

  // Two steps: the POST has the CSRF check and the log, and the browser then downloads from an address that
  // works once, without holding the file in memory.
  app.post(
    '/contacts/:id/copy',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const minute = Math.floor(Date.now() / 60_000);
      const k = `privacy:copies:${auth.actor.id}:${minute}`;
      const n = await c.redis.incr(k);
      if (n === 1) await c.redis.expire(k, 70);
      if (n > COPIES_PER_MINUTE) throw new InboxError(429, 'copy_rate_limited');
      await scoped(auth, (tx) => claimPersonData(tx, auth.actor, id));
      const ticket = randomUUID();
      await c.redis.set(ticketKey(ticket), `${auth.actor.id}:${id}`, 'EX', TICKET_S);
      return { ticket };
    }),
  );

  app.get(
    '/contacts/:id/copy',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const { ticket } = parse(z.object({ ticket: z.string().uuid() }), req.query);
      if ((await c.redis.getdel(ticketKey(ticket))) !== `${auth.actor.id}:${id}`)
        throw new InboxError(404, 'not_found');
      const plan = await scoped(auth, (tx) => planPersonData(tx, auth.actor, id));
      const entries = personEntries(
        plan,
        (at) => scoped(auth, (tx) => personMessages(tx, plan, at)),
        c.media ? s3Files(c.media) : null,
      );
      const body = async function* () {
        try {
          yield* zipOf(entries);
        } catch (err) {
          c.log.warn(
            { contactId: id, error: err instanceof Error ? err.name : 'unknown' },
            'the copy of a contact stopped',
          );
          throw err;
        }
        // whole: what was asked is done (criterion 20). The contact may be gone meanwhile
        await scoped(auth, (tx) => personDataDone(tx, auth.actor, id)).catch((err: unknown) => {
          if (err instanceof InboxError && err.status === 404) return;
          c.log.warn(
            { contactId: id, error: err instanceof Error ? err.name : 'unknown' },
            'registering the copy of a contact failed',
          );
        });
        c.log.info({ contactId: id, messages: plan.messageIds.length }, 'contact copied');
      };
      return reply
        .type('application/zip')
        .header('content-disposition', `attachment; filename="contact-${id.slice(0, 8)}.zip"`)
        .header('cache-control', 'no-store')
        .send(Readable.from(body(), { objectMode: false }));
    }),
  );

  app.get(
    '/companies/:id/privacy',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => companyPrivacy(tx, auth.actor, idParam(req))),
    ),
  );
  app.put(
    '/companies/:id/privacy',
    authed(async (req, _reply, auth) => {
      const body = parse(detailsBody, req.body);
      return scoped(auth, (tx) => savePrivacy(tx, auth.actor, idParam(req), body));
    }),
  );
  // S6: what a time would delete is asked before it is chosen
  app.get(
    '/companies/:id/retention/preview',
    authed(async (req, _reply, auth) => {
      const { months } = parse(z.object({ months: z.coerce.number().pipe(monthsBody) }), req.query);
      return scoped(auth, (tx) => previewRetention(tx, auth.actor, idParam(req), months));
    }),
  );
  app.put(
    '/companies/:id/retention',
    authed(async (req, _reply, auth) => {
      const { months } = parse(z.object({ months: monthsBody.nullable() }).strict(), req.body);
      return scoped(auth, (tx) => saveRetention(tx, auth.actor, idParam(req), months));
    }),
  );
  app.get(
    '/companies/:id/privacy/requests',
    authed(async (req, _reply, auth) => {
      const { page } = parse(pageQuery, req.query);
      return scoped(auth, (tx) => listRequests(tx, auth.actor, idParam(req), page));
    }),
  );
  app.post(
    '/companies/:id/privacy/requests',
    authed(async (req, reply, auth) => {
      const body = parse(requestBody, req.body);
      const r = await scoped(auth, (tx) => registerRequest(tx, auth.actor, idParam(req), body));
      return reply.code(201).send(r);
    }),
  );
  app.post(
    '/privacy-requests/:id/close',
    authed(async (req, _reply, auth) => {
      const { outcome } = parse(closeBody, req.body);
      await scoped(auth, (tx) => closeRequest(tx, auth.actor, idParam(req), outcome));
      return { ok: true };
    }),
  );
}
