import {
  companyAssignees,
  createDeal,
  createStage,
  type DealChanged,
  dealActivity,
  deleteDeal,
  deleteStage,
  getBoard,
  getDeal,
  InboxError,
  listDeals,
  listStages,
  updateDeal,
  updateStage,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';

// Sales funnel routes (09-sales, AD-029). Rules live in `@superbaileys/db` deals.ts; these only
// parse, scope (AD-018) and publish realtime kind `deal` after the commit (door 2).

const uuid = z.string().uuid();
const status = z.enum(['open', 'won', 'lost']);
const cents = z.number().int().min(0).max(99_999_999_999);

const filters = {
  status: status.optional(),
  mine: z.enum(['0', '1']).optional(),
  q: z.string().max(100).optional(),
  contact: uuid.optional(),
};
const boardQuery = z.object({ companyId: uuid.optional(), ...filters });
const dealsQuery = z
  .object({
    stageId: uuid.optional(),
    contactId: uuid.optional(),
    page: z.coerce.number().int().min(1).max(100_000).optional(),
    ...filters,
  })
  .refine((q) => !!q.stageId !== !!q.contactId);
const newDeal = z
  .object({
    contactId: uuid,
    title: z.string().max(1000),
    conversationId: uuid.nullable().optional(),
    valueCents: cents.nullable().optional(),
    ownerUserId: uuid.nullable().optional(),
    stageId: uuid.optional(),
  })
  .strict();
const dealPatch = z
  .object({
    title: z.string().max(1000).optional(),
    valueCents: cents.nullable().optional(),
    ownerUserId: uuid.nullable().optional(),
    conversationId: uuid.nullable().optional(),
    stageId: uuid.optional(),
    status: status.optional(),
    lostReason: z.string().max(1000).nullable().optional(),
    // 48-screen-layout criteria 26-31 (AD-064): the deal it lands after, null = first
    after: uuid.nullable().optional(),
  })
  .strict();
const newStage = z.object({ pipelineId: uuid, name: z.string().max(1000) }).strict();
const stagePatch = z
  .object({
    name: z.string().max(1000).optional(),
    move: z.enum(['left', 'right']).optional(),
    // 41-base-components criterion 6 (AD-057): the stage it lands after, null = first
    after: uuid.nullable().optional(),
  })
  .strict();
const activityQuery = z.object({ before: uuid.optional() });

/** Drops undefined keys, so `exactOptionalPropertyTypes` holds and absent means "unchanged". */
const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function registerSalesRoutes(app: FastifyInstance, c: CrmRouteContext): void {
  const { authed, scoped, idParam } = c;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const changed = (ch: DealChanged | null) =>
    ch
      ? c.publish({
          agencyId: ch.agencyId,
          companyId: ch.companyId,
          kind: 'deal',
          ...(ch.dealId ? { dealId: ch.dealId } : {}),
          ...(ch.contactId ? { contactId: ch.contactId } : {}),
        })
      : Promise.resolve();

  // the stages alone, for the flow editor (57-flow-deal-step criterion 2)
  app.get(
    '/companies/:id/stages',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => listStages(tx, auth.actor, idParam(req))),
    ),
  );

  app.get(
    '/board',
    authed(async (req, _reply, auth) => {
      const q = parse(boardQuery, req.query);
      // Default: the caller's first company by name (criterion 6).
      const companyId = q.companyId ?? auth.access.companies[0]?.id;
      if (!companyId) throw new InboxError(404, 'not_found');
      return scoped(auth, (tx) =>
        getBoard(
          tx,
          auth.actor,
          companyId,
          defined({
            status: q.status,
            ownerId: q.mine === '1' ? auth.session.user.id : undefined,
            q: q.q,
            contact: q.contact,
          }),
        ),
      );
    }),
  );

  app.get(
    '/deals',
    authed(async (req, _reply, auth) => {
      const q = parse(dealsQuery, req.query);
      return scoped(auth, (tx) =>
        listDeals(
          tx,
          auth.actor,
          defined({
            stageId: q.stageId,
            contactId: q.contactId,
            page: q.page,
            status: q.status,
            ownerId: q.mine === '1' ? auth.session.user.id : undefined,
            q: q.q,
            contact: q.contact,
          }),
        ),
      );
    }),
  );

  app.post(
    '/deals',
    authed(async (req, reply, auth) => {
      const body = parse(newDeal, req.body);
      const ch = await scoped(auth, (tx) => createDeal(tx, auth.actor, defined(body)));
      await changed(ch);
      return reply.code(201).send({ id: ch.dealId });
    }),
  );

  app.get(
    '/deals/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => getDeal(tx, auth.actor, idParam(req))),
    ),
  );

  app.patch(
    '/deals/:id',
    authed(async (req, _reply, auth) => {
      const body = parse(dealPatch, req.body);
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => updateDeal(tx, auth.actor, id, defined(body)));
      await changed(ch);
      return { id };
    }),
  );

  app.delete(
    '/deals/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => deleteDeal(tx, auth.actor, id));
      await changed(ch);
      return reply.code(204).send();
    }),
  );

  app.get(
    '/deals/:id/activity',
    authed(async (req, _reply, auth) => {
      const q = parse(activityQuery, req.query);
      return scoped(auth, (tx) => dealActivity(tx, auth.actor, idParam(req), q.before));
    }),
  );

  app.get(
    '/companies/:id/assignees',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => companyAssignees(tx, auth.actor, idParam(req))),
    ),
  );

  app.post(
    '/stages',
    authed(async (req, reply, auth) => {
      const body = parse(newStage, req.body);
      const ch = await scoped(auth, (tx) => createStage(tx, auth.actor, body));
      await changed(ch);
      return reply.code(201).send({ id: ch.stageId });
    }),
  );

  app.patch(
    '/stages/:id',
    authed(async (req, _reply, auth) => {
      const body = parse(stagePatch, req.body);
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => updateStage(tx, auth.actor, id, defined(body)));
      await changed(ch);
      return { id };
    }),
  );

  app.delete(
    '/stages/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => deleteStage(tx, auth.actor, id));
      await changed(ch);
      return reply.code(204).send();
    }),
  );
}
