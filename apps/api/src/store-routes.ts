import {
  allowSending,
  checkStatus,
  contactsOfStore,
  createStore,
  type DealChanged,
  dealStore,
  endSending,
  getStore,
  InboxError,
  linkStorePerson,
  ordersStatus,
  prepareDealItems,
  recordStoreCheck,
  requestOrdersCheck,
  retryStoreSales,
  type StoreToRead,
  setDealItems,
  setDealTerms,
  startSending,
  storePeople,
  storeQueue,
  storeToStart,
  storeToTest,
  type Tx,
  turnStoreOff,
  turnStoreOn,
  updateStore,
  updateStoreMessageRules,
  updateStoreRules,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import type { CrmRouteContext } from './crm-routes.js';
import { registerSaleRoutes } from './sale-routes.js';
import { registerStoreEventRoutes } from './store-event-routes.js';
import {
  readStoreTeam,
  STORE_TESTS_PER_MINUTE,
  type StoreReadContext,
  storeCatalog,
  storeReader,
  storeSnapshot,
} from './store-read.js';

// The workspace's online store and its products on a deal (69-store-products, AD-088). Rules live in
// `@superbaileys/db`; the store is read here, outside any transaction, and nothing it answers is
// logged: a failed read is a code.

export interface StoreRouteContext
  extends Pick<CrmRouteContext, 'authed' | 'scoped' | 'idParam' | 'publish'>,
    StoreReadContext {
  /** Won deals wait in the database: this asks the worker to look now (70-store-sale-link). */
  hint: () => void;
  /** The same for the check of the orders (73-store-check). */
  hintCheck: () => void;
  queuePrefix?: string | undefined;
}

const uuid = z.string().uuid();
const secret = z.string().max(2000).optional();
const storeBody = z
  .object({
    baseUrl: z.string().max(2000),
    secrets: z
      .object({ sendSecret: secret, receiveSecret: secret, readKey: secret, feedKey: secret })
      .strict()
      .optional(),
  })
  .strict();
const newStore = storeBody.extend({ workspaceId: uuid }).strict();
const storePatch = storeBody.partial({ baseUrl: true }).strict();
const listQuery = z.object({ workspaceId: uuid });
const activeBody = z.object({ active: z.boolean() }).strict();
const variantId = z.string().min(1).max(200);
const quantity = z.number().int().min(1).max(1_000_000);
const cents = z.number().int().min(0).max(99_999_999_999);
export const pickedItems = z
  .array(z.object({ variantId, quantity, seenPriceCents: cents.optional() }).strict())
  .max(1000);
const rulesBody = z
  .object({
    agentDiscountPercent: z.number(),
    agentsMarkReceived: z.boolean(),
    emailField: z.string().max(40).nullable(),
  })
  .partial()
  .strict();
const messagesBody = z
  .object({
    defaultNumberId: uuid.nullable(),
    testNumbers: z.array(z.string().max(40)).max(200),
    tellMessages: z.boolean(),
  })
  .partial()
  .strict();
const personBody = z
  .object({ personId: z.string().min(1).max(100), userId: uuid.nullable() })
  .strict();
const sendingBody = z.object({ sending: z.boolean() }).strict();
export const terms = z
  .object({
    discountCents: cents,
    shippingCents: cents.nullable(),
    receivedCents: cents.nullable(),
  })
  .strict();
const termsBody = z.object({ base: terms, terms }).strict();
const itemsBody = z
  .object({
    base: z.array(z.object({ variantId, quantity, priceCents: cents }).strict()).max(1000),
    items: pickedItems,
    refresh: z.boolean().optional(),
    terms: termsBody.optional(),
  })
  .strict();

export function registerStoreRoutes(app: FastifyInstance, c: StoreRouteContext): void {
  const { authed, scoped, idParam, cipher, redis } = c;
  const o = { cipher, simHosts: c.simHosts };
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const read = storeReader(c);

  /** Deal pages show or hide the products section (criterion 12). */
  const storeChanged = (workspaceId: string) => c.publish({ workspaceId, kind: 'deal' });
  const dealChanged = (ch: DealChanged | null) =>
    ch
      ? c.publish({
          workspaceId: ch.workspaceId,
          kind: 'deal',
          ...(ch.dealId ? { dealId: ch.dealId } : {}),
          ...(ch.contactId ? { contactId: ch.contactId } : {}),
        })
      : Promise.resolve();

  /** Who the store's people are here, as its list says now (121-store-people criterion 10). */
  const teamOf = async (store: StoreToRead, run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>) => {
    const { read: ok, changed } = await readStoreTeam(c, store, run);
    if (changed) await storeChanged(store.workspaceId);
    return ok;
  };

  // ---------------------------------------------------------------- the connection (criteria 2-10)

  app.get(
    '/stores',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(listQuery, req.query);
      return scoped(auth, async (tx) => {
        const store = await getStore(tx, actorOf(auth), workspaceId);
        return {
          store,
          mode: c.mode,
          queue: store && (await storeQueue(tx, store.id)),
          contacts: store && (await contactsOfStore(tx, store.id)),
          orders: store && (await ordersStatus(tx, actorOf(auth), workspaceId)),
          check: store && (await checkStatus(tx, store.id)),
        };
      });
    }),
  );

  app.post(
    '/stores',
    authed(async (req, reply, auth) => {
      const { workspaceId, ...input } = parse(newStore, req.body);
      const view = await scoped(auth, (tx) =>
        createStore(tx, actorOf(auth), o, workspaceId, input),
      );
      return reply.code(201).send(view);
    }),
  );

  app.patch(
    '/stores/:id',
    authed(async (req, _reply, auth) => {
      const input = parse(storePatch, req.body);
      const id = idParam(req);
      const a = actorOf(auth);
      const { view, workspaceId } = await scoped(auth, async (tx) => ({
        view: await updateStore(tx, a, o, id, input),
        workspaceId: (await storeToTest(tx, a, cipher, id)).workspaceId,
      }));
      await storeChanged(workspaceId);
      c.hint();
      c.hintCheck();
      return view;
    }),
  );

  app.post(
    '/stores/:id/test',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const store = await scoped(auth, (tx) => storeToTest(tx, a, cipher, idParam(req)));
      const r = await read(store, 'test', STORE_TESTS_PER_MINUTE);
      const check = r.ok ? { ok: true as const, name: r.info.name, limits: r.info.limits } : r;
      const view = await scoped(auth, (tx) => recordStoreCheck(tx, a, store, check));
      if (r.ok) await teamOf(store, (fn) => scoped(auth, fn));
      return r.ok
        ? { ok: true, name: r.info.name, test: r.info.test, products: r.products.length, view }
        : { ok: false, code: r.code, view };
    }),
  );

  app.post(
    '/stores/:id/active',
    authed(async (req, _reply, auth) => {
      const { active } = parse(activeBody, req.body);
      const a = actorOf(auth);
      const store = await scoped(auth, (tx) => storeToTest(tx, a, cipher, idParam(req)));
      if (active) {
        const r = await read(store, 'test', STORE_TESTS_PER_MINUTE);
        if (!r.ok) {
          await scoped(auth, (tx) => recordStoreCheck(tx, a, store, r));
          throw new InboxError(409, 'store_check_failed', { code: r.code });
        }
        const view = await scoped(auth, (tx) =>
          turnStoreOn(tx, a, store, r.info.name, r.info.limits),
        );
        // turning on is another revision
        const on = await scoped(auth, (tx) => storeToTest(tx, a, cipher, store.id)).catch(
          () => null,
        );
        if (on) await readStoreTeam(c, on, (fn) => scoped(auth, fn));
        await storeChanged(store.workspaceId);
        c.hint();
        c.hintCheck();
        return view;
      }
      const view = await scoped(auth, (tx) => turnStoreOff(tx, a, store.id));
      await storeChanged(store.workspaceId);
      return view;
    }),
  );

  // ---------------------------------------------------------------- its people (121-store-people)

  app.get(
    '/store-people',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(listQuery, req.query);
      return scoped(auth, (tx) => storePeople(tx, actorOf(auth), workspaceId));
    }),
  );

  app.put(
    '/stores/:id/people',
    authed(async (req, _reply, auth) => {
      const input = parse(personBody, req.body);
      const r = await scoped(auth, (tx) => linkStorePerson(tx, actorOf(auth), idParam(req), input));
      await storeChanged(r.workspaceId);
      return { sales: r.sales };
    }),
  );

  app.post(
    '/stores/:id/people/read',
    authed(async (req, _reply, auth) => {
      const store = await scoped(auth, (tx) =>
        storeToTest(tx, actorOf(auth), cipher, idParam(req)),
      );
      if (!(await withinRate(redis, `store:team:${store.workspaceId}`, STORE_TESTS_PER_MINUTE))) {
        throw new InboxError(429, 'store_rate_limited');
      }
      return { read: await teamOf(store, (fn) => scoped(auth, fn)) };
    }),
  );

  // ---------------------------------------------------------------- won deals (70-store-sale-link S1)

  app.patch(
    '/stores/:id/sales',
    authed(async (req, _reply, auth) => {
      const input = parse(rulesBody, req.body);
      const a = actorOf(auth);
      const id = idParam(req);
      const { view, workspaceId } = await scoped(auth, async (tx) => ({
        view: await updateStoreRules(tx, a, id, input),
        workspaceId: (await storeToTest(tx, a, cipher, id)).workspaceId,
      }));
      await storeChanged(workspaceId);
      return view;
    }),
  );

  // what the store's panel may ask (78-store-messages)
  app.patch(
    '/stores/:id/messages',
    authed(async (req, _reply, auth) => {
      const input = parse(messagesBody, req.body);
      const a = actorOf(auth);
      const id = idParam(req);
      const { view, workspaceId } = await scoped(auth, async (tx) => ({
        view: await updateStoreMessageRules(tx, a, cipher, id, input),
        workspaceId: (await storeToTest(tx, a, cipher, id)).workspaceId,
      }));
      await storeChanged(workspaceId);
      return view;
    }),
  );

  app.post(
    '/stores/:id/sending',
    authed(async (req, _reply, auth) => {
      const { sending } = parse(sendingBody, req.body);
      const a = actorOf(auth);
      const id = idParam(req);
      if (!sending) {
        const { view, workspaceId } = await scoped(auth, async (tx) => ({
          view: await endSending(tx, a, id),
          workspaceId: (await storeToTest(tx, a, cipher, id)).workspaceId,
        }));
        await storeChanged(workspaceId);
        return view;
      }
      const kept = await scoped(auth, async (tx) => ({
        view: await allowSending(tx, a, id),
        workspaceId: (await storeToTest(tx, a, cipher, id)).workspaceId,
      }));
      if (kept.view) {
        await storeChanged(kept.workspaceId);
        return kept.view;
      }
      const store = await scoped(auth, (tx) => storeToStart(tx, a, cipher, id));
      const r = await read(store, 'test', STORE_TESTS_PER_MINUTE);
      if (!r.ok) {
        await scoped(auth, (tx) => recordStoreCheck(tx, a, store, r));
        throw new InboxError(409, 'store_check_failed', { code: r.code });
      }
      const view = await scoped(auth, (tx) => startSending(tx, a, store, r.info));
      await storeChanged(store.workspaceId);
      c.hint();
      return view;
    }),
  );

  app.post(
    '/stores/:id/retry',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const s = await scoped(auth, (tx) => retryStoreSales(tx, a, idParam(req)));
      await storeChanged(s.workspaceId);
      c.hint();
      return { id: s.storeId };
    }),
  );

  // "Check now" of the orders (73-store-check criterion 8)
  app.post(
    '/stores/:id/check',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const id = idParam(req);
      const { workspaceId } = await scoped(auth, (tx) => storeToTest(tx, a, cipher, id));
      if (!(await withinRate(redis, `store:check:${workspaceId}`, STORE_TESTS_PER_MINUTE))) {
        throw new InboxError(429, 'store_rate_limited');
      }
      await scoped(auth, (tx) => requestOrdersCheck(tx, a, id));
      await storeChanged(workspaceId);
      c.hintCheck();
      return { id };
    }),
  );

  // ---------------------------------------------------------------- products of a deal (13-21)

  app.get(
    '/deals/:id/store-products',
    authed(async (req, _reply, auth) => {
      const store = await scoped(auth, (tx) => dealStore(tx, auth.actor, cipher, idParam(req)));
      return storeCatalog(c, store, (fn) => scoped(auth, fn));
    }),
  );

  app.put(
    '/deals/:id/items',
    authed(async (req, _reply, auth) => {
      const input = parse(itemsBody, req.body);
      const id = idParam(req);
      const store = await scoped(auth, (tx) => prepareDealItems(tx, auth.actor, cipher, id, input));
      const snap = store && (await storeSnapshot(c, store));
      const ch = await scoped(auth, (tx) => setDealItems(tx, auth.actor, id, input, snap));
      await dealChanged(ch);
      if (ch) c.hint();
      return { id };
    }),
  );

  app.put(
    '/deals/:id/terms',
    authed(async (req, _reply, auth) => {
      const input = parse(termsBody, req.body);
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => setDealTerms(tx, auth.actor, id, input));
      await dealChanged(ch);
      if (ch) c.hint();
      return { id };
    }),
  );

  registerSaleRoutes(app, { ...c, dealChanged });
  registerStoreEventRoutes(app, c);
}
