import {
  type ContactChanged,
  contactActivity,
  getContact,
  InboxError,
  listContacts,
  type Tx,
  updateContact,
} from '@superbaileys/db';
import type { RealtimeEvent } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Auth } from './session.js';

// CRM routes (08-crm). Rules live in `@superbaileys/db` contacts.ts; these only parse, scope
// (AD-018) and publish realtime after the commit (door 3).

export interface CrmRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  publish: (e: RealtimeEvent) => Promise<unknown>;
}

const uuid = z.string().uuid();

const listQuery = z.object({
  companyId: uuid.optional(),
  q: z.string().max(100).optional(),
  tagId: uuid.optional(),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
});

const patchBody = z
  .object({
    name: z.string().max(1000).nullable().optional(),
  })
  .strict();

export function registerCrmRoutes(app: FastifyInstance, c: CrmRouteContext): void {
  const { authed, scoped, idParam } = c;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const changedContact = (ch: ContactChanged | null) =>
    ch
      ? c.publish({
          agencyId: ch.agencyId,
          companyId: ch.companyId,
          kind: 'contact',
          contactId: ch.contactId,
        })
      : Promise.resolve();

  app.get(
    '/contacts',
    authed(async (req, _reply, auth) => {
      const q = parse(listQuery, req.query);
      if (!auth.access.ctx) return { items: [], total: 0, page: 1, pageSize: 50 };
      return scoped(auth, (tx) =>
        listContacts(tx, {
          ...(q.companyId ? { companyId: q.companyId } : {}),
          ...(q.q ? { q: q.q } : {}),
          ...(q.tagId ? { tagId: q.tagId } : {}),
          ...(q.page ? { page: q.page } : {}),
        }),
      );
    }),
  );

  app.get(
    '/contacts/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getContact(tx, idParam(req), auth.actor)),
    ),
  );

  app.patch(
    '/contacts/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(patchBody, req.body);
      const changed = await scoped(auth, (tx) =>
        updateContact(tx, id, auth.actor, {
          ...(body.name !== undefined ? { name: body.name } : {}),
        }),
      );
      await changedContact(changed);
      return scoped(auth, (tx) => getContact(tx, id, auth.actor));
    }),
  );

  app.get(
    '/contacts/:id/activity',
    authed(async (req, _reply, auth) => {
      const before = (req.query as { before?: string }).before;
      if (before !== undefined && !uuid.safeParse(before).success) {
        throw new InboxError(400, 'invalid_request');
      }
      return scoped(auth, (tx) => contactActivity(tx, idParam(req), auth.actor, before));
    }),
  );
}
