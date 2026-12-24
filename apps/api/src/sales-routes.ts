import {
  createDeal,
  createField,
  createPipeline,
  createStage,
  type DealChanged,
  dealActivity,
  dealForm,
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
  prepareDeal,
  sendsSales,
  termsPower,
  updateDeal,
  updateField,
  updatePipeline,
  updateStage,
  workspaceAssignees,
  workspaceStoreToRead,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type CrmRouteContext, fieldBody, fieldPatch, workspaceQuery } from './crm-routes.js';
import type { Auth } from './session.js';
import { type StoreReadContext, storeCatalog, storePhotos, storeSnapshot } from './store-read.js';
import { pickedItems, terms } from './store-routes.js';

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
const boardQuery = z.object({
  workspaceId: uuid.optional(),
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
const fieldValues = z.record(
  z.string().max(40),
  z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
);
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
    // 84-new-deal-form criteria 3 to 7
    requestId: uuid.optional(),
    fields: fieldValues.optional(),
    items: pickedItems.optional(),
    terms: terms.optional(),
    won: z.boolean().optional(),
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
    // the status on the person's screen (111-deal-actions criterion 7)
    from: status.optional(),
    lostReason: z.string().max(1000).nullable().optional(),
    // 48-screen-layout criteria 26-31 (AD-064): the deal it lands after, null = first
    after: uuid.nullable().optional(),
    // 63-sales-pipelines criteria 9, 13
    expectedCloseOn: day.optional(),
    fields: fieldValues.optional(),
  })
  .strict();
const newPipeline = z.object({ workspaceId: uuid, name: z.string().max(1000) }).strict();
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
// a deal's field may show in the form of a new deal (84-new-deal-form criterion 14)
const showOnCreate = z.boolean().optional();
const dealFieldBody = fieldBody.extend({ showOnCreate });
const dealFieldPatch = fieldPatch.extend({ showOnCreate });
const activityQuery = z.object({ before: uuid.optional() });

/** Drops undefined keys, so `exactOptionalPropertyTypes` holds and absent means "unchanged". */
const defined = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

export function registerSalesRoutes(
  app: FastifyInstance,
  // `hint`: a won, reopened or deleted deal may be news for its store (70-store-sale-link)
  // `store`: how to read it for a new deal; absent when the installation has no stores
  c: CrmRouteContext & { hint?: () => void; store?: StoreReadContext | undefined },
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
          workspaceId: ch.workspaceId,
          kind: 'deal',
          ...(ch.dealId ? { dealId: ch.dealId } : {}),
          ...(ch.contactId ? { contactId: ch.contactId } : {}),
        })
      : Promise.resolve();

  /** After the commit; the sweep of the worker finds it anyway. */
  const tellStore = async (auth: Auth, ch: DealChanged | null) => {
    if (c.hint && ch && (await scoped(auth, (tx) => sendsSales(tx, ch.workspaceId)))) c.hint();
  };

  // the default funnel's stages, read by the panel of the previous release (57-flow-deal-step 2)
  app.get(
    '/workspaces/:id/stages',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => listStages(tx, auth.actor, idParam(req))),
    ),
  );

  app.get(
    '/board',
    authed(async (req, _reply, auth) => {
      const q = parse(boardQuery, req.query);
      // Default: the caller's first workspace by name (criterion 6).
      const workspaceId = q.workspaceId ?? auth.access.workspaces[0]?.id;
      if (!workspaceId) throw new InboxError(404, 'not_found');
      return scoped(auth, (tx) =>
        getBoard(
          tx,
          auth.actor,
          workspaceId,
          defined({
            status: q.status,
            ownerId: q.mine === '1' ? auth.session.user.id : undefined,
            q: q.q,
            contact: q.contact,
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
          }),
        ),
      );
    }),
  );

  app.post(
    '/deals',
    authed(async (req, reply, auth) => {
      const body = parse(newDeal, req.body);
      const input = defined(body);
      const { store } = c;
      if (body.items?.length && !store) throw new InboxError(409, 'store_off');
      const toRead =
        store && (await scoped(auth, (tx) => prepareDeal(tx, auth.actor, store.cipher, input)));
      const snap = store && toRead ? await storeSnapshot(store, toRead) : null;
      const ch = await scoped(auth, (tx) => createDeal(tx, auth.actor, input, snap));
      await changed(ch);
      if (body.won) await tellStore(auth, ch);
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

  // what the form of a new deal shows (84-new-deal-form criteria 1, 2)
  app.get(
    '/workspaces/:id/deal-form',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => dealForm(tx, auth.actor, idParam(req))),
    ),
  );

  app.get(
    '/workspaces/:id/store-products',
    authed(async (req, _reply, auth) => {
      const { store } = c;
      if (!store) throw new InboxError(409, 'store_off');
      const toRead = await scoped(auth, (tx) =>
        workspaceStoreToRead(tx, auth.actor, store.cipher, idParam(req)),
      );
      const catalog = await storeCatalog(store, toRead, (fn) => scoped(auth, fn));
      // after the read, which may have changed the store's limit
      const can = await scoped(auth, (tx) => termsPower(tx, auth.actor, toRead.workspaceId));
      return { ...catalog, can };
    }),
  );

  // photos never fail a page: without a store that answers there are none (120-product-photos)
  app.get(
    '/workspaces/:id/product-photos',
    authed(async (req, _reply, auth) => {
      const { store } = c;
      if (!store) return { photos: [] };
      const toRead = await scoped(auth, (tx) =>
        workspaceStoreToRead(tx, auth.actor, store.cipher, idParam(req)),
      ).catch((err) => {
        if (err instanceof InboxError && err.code === 'store_off') return null;
        throw err;
      });
      return { photos: toRead ? await storePhotos(store, toRead) : [] };
    }),
  );

  app.get(
    '/workspaces/:id/assignees',
    authed(async (req, _reply, auth) =>
      scoped(auth, (tx) => workspaceAssignees(tx, auth.actor, idParam(req))),
    ),
  );

  // ---------------------------------------------------------------- funnels (63-sales-pipelines S1)

  app.get(
    '/workspaces/:id/pipelines',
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
      const q = parse(workspaceQuery, req.query);
      if (!auth.access.ctx) return [];
      return scoped(auth, (tx) => listFields(tx, q.workspaceId, 'deal'));
    }),
  );

  app.post(
    '/deal-fields',
    authed(async (req, reply, auth) => {
      const body = parse(dealFieldBody, req.body);
      const field = await scoped(auth, (tx) => createField(tx, auth.actor, defined(body), 'deal'));
      await changed({
        workspaceId: field.workspaceId,
      });
      return reply.code(201).send(field);
    }),
  );

  app.patch(
    '/deal-fields/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(dealFieldPatch, req.body);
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
