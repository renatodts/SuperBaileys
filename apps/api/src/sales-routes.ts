import {
  companyAssignees,
  createDeal,
  createField,
  createPipeline,
  createStage,
  type DealChanged,
  dealActivity,
  deleteDeal,
  deleteField,
  deletePipeline,
  deleteStage,
  getBoard,
  getDeal,
  InboxError,
  listDeals,
  listFields,
  listPipelines,
  listStages,
  pipelineUsage,
  sendsSales,
  updateDeal,
  updateField,
  updatePipeline,
  updateStage,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type CrmRouteContext, companyQuery, fieldBody, fieldPatch } from './crm-routes.js';
import type { Auth } from './session.js';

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
  /** Won deals of the store (71-store-orders criterion 23). */
  payment: z.enum(['unpaid', 'canceled']).optional(),
};
const boardQuery = z.object({
  companyId: uuid.optional(),
  pipelineId: uuid.optional(),
  ...filters,
});
const day = z.string().max(10).nullable();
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
    // 63-sales-pipelines criteria 8, 9
    pipelineId: uuid.optional(),
    expectedCloseOn: day.optional(),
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
    // 63-sales-pipelines criteria 9, 13
    expectedCloseOn: day.optional(),
    fields: z
      .record(
        z.string().max(40),
        z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
      )
      .optional(),
  })
  .strict();
const newPipeline = z.object({ companyId: uuid, name: z.string().max(1000) }).strict();
const pipelinePatch = z
  .object({
    name: z.string().max(1000).optional(),
    after: uuid.nullable().optional(),
    isDefault: z.literal(true).optional(),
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

export function registerSalesRoutes(
  app: FastifyInstance,
  // `hint`: a won, reopened or deleted deal may be news for its store (70-store-sale-link)
  c: CrmRouteContext & { hint?: () => void },
): void {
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

  // the default funnel's stages, read by the panel of the previous release (57-flow-deal-step 2)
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
            payment: q.payment,
          }),
          q.pipelineId,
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
            payment: q.payment,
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

  /** After the commit; the sweep of the worker finds it anyway. */
  const tellStore = async (auth: Auth, ch: DealChanged | null) => {
    if (c.hint && ch && (await scoped(auth, (tx) => sendsSales(tx, ch.companyId)))) c.hint();
  };

  app.patch(
    '/deals/:id',
    authed(async (req, _reply, auth) => {
      const body = parse(dealPatch, req.body);
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => updateDeal(tx, auth.actor, id, defined(body)));
      await changed(ch);
      if (body.status) await tellStore(auth, ch);
      return { id };
    }),
  );

  app.delete(
    '/deals/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => deleteDeal(tx, auth.actor, id));
      await changed(ch);
      await tellStore(auth, ch);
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

  // ---------------------------------------------------------------- funnels (63-sales-pipelines S1)

  app.get(
    '/companies/:id/pipelines',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => listPipelines(tx, auth.actor, idParam(req))),
    ),
  );

  app.get(
    '/pipelines/:id/usage',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => pipelineUsage(tx, auth.actor, idParam(req))),
    ),
  );

  app.post(
    '/pipelines',
    authed(async (req, reply, auth) => {
      const body = parse(newPipeline, req.body);
      const ch = await scoped(auth, (tx) => createPipeline(tx, auth.actor, body));
      await changed(ch);
      return reply.code(201).send({ id: ch.pipelineId });
    }),
  );

  app.patch(
    '/pipelines/:id',
    authed(async (req, _reply, auth) => {
      const body = parse(pipelinePatch, req.body);
      const id = idParam(req);
      await changed(await scoped(auth, (tx) => updatePipeline(tx, auth.actor, id, defined(body))));
      return { id };
    }),
  );

  app.delete(
    '/pipelines/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      await changed(await scoped(auth, (tx) => deletePipeline(tx, auth.actor, id)));
      return reply.code(204).send();
    }),
  );

  // ---------------------------------------------------------------- deal fields (S3)

  app.get(
    '/deal-fields',
    authed(async (req, _reply, auth) => {
      const q = parse(companyQuery, req.query);
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listFields(tx, q.companyId, 'deal'));
    }),
  );

  app.post(
    '/deal-fields',
    authed(async (req, reply, auth) => {
      const body = parse(fieldBody, req.body);
      const field = await scoped(auth, (tx) => createField(tx, auth.actor, body, 'deal'));
      await changed({ agencyId: auth.access.ctx?.agencyId ?? '', companyId: field.companyId });
      return reply.code(201).send(field);
    }),
  );

  app.patch(
    '/deal-fields/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(fieldPatch, req.body);
      await changed(
        await scoped(auth, (tx) => updateField(tx, id, auth.actor, defined(body), 'deal')),
      );
      return { id };
    }),
  );

  app.delete(
    '/deal-fields/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      await changed(await scoped(auth, (tx) => deleteField(tx, id, auth.actor, 'deal')));
      return reply.code(204).send();
    }),
  );

  // ---------------------------------------------------------------- stages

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
