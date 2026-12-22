import {
  type AuthCipher,
  checkStatus,
  contactsOfStore,
  createStore,
  type DealChanged,
  dealStore,
  endSending,
  getStore,
  InboxError,
  ordersStatus,
  prepareDealItems,
  recordStoreCheck,
  requestOrdersCheck,
  retryStoreSales,
  type StoreToRead,
  saveStoreLimits,
  setDealItems,
  setDealTerms,
  startSending,
  storeQueue,
  storeToStart,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStore,
  updateStoreMessageRules,
  updateStoreRules,
} from '@superbaileys/db';
import { readStore, type StoreMode, type StoreRead } from '@superbaileys/store';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import type { CrmRouteContext } from './crm-routes.js';
import { registerSaleRoutes } from './sale-routes.js';
import { registerStoreEventRoutes } from './store-event-routes.js';

// The company's online store and its products on a deal (69-store-products, AD-088). Rules live in
// `@superbaileys/db`; the store is read here, outside any transaction, and nothing it answers is
// logged: a failed read is a code.

export interface StoreRouteContext
  extends Pick<CrmRouteContext, 'authed' | 'scoped' | 'idParam' | 'publish'> {
  redis: Redis;
  /** HKDF info `stores/v1`. */
  cipher: AuthCipher;
  /** `STORE_MODE` and `STORE_SIM_HOSTS`. */
  mode: StoreMode;
  simHosts: readonly string[];
  /** Tests only: a shorter wait for the store. */
  timeoutMs?: number | undefined;
  /** Won deals wait in the database: this asks the worker to look now (70-store-sale-link). */
  hint: () => void;
  /** The same for the check of the orders (73-store-check). */
  hintCheck: () => void;
  queuePrefix?: string | undefined;
}

/** Reads of a company's store a minute, one count for each use (criteria 8, 21). */
export const STORE_TESTS_PER_MINUTE = 20;
export const STORE_READS_PER_MINUTE = 60;
export const STORE_SAVES_PER_MINUTE = 60;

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
const newStore = storeBody.extend({ companyId: uuid }).strict();
const storePatch = storeBody.partial({ baseUrl: true }).strict();
const listQuery = z.object({ companyId: uuid });
const activeBody = z.object({ active: z.boolean() }).strict();
const variantId = z.string().min(1).max(200);
const quantity = z.number().int().min(1).max(1_000_000);
const cents = z.number().int().min(0).max(99_999_999_999);
const itemsBody = z
  .object({
    base: z.array(z.object({ variantId, quantity, priceCents: cents }).strict()).max(1000),
    items: z
      .array(z.object({ variantId, quantity, seenPriceCents: cents.optional() }).strict())
      .max(1000),
    refresh: z.boolean().optional(),
  })
  .strict();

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
const sendingBody = z.object({ sending: z.boolean() }).strict();
const terms = z
  .object({
    discountCents: cents,
    shippingCents: cents.nullable(),
    receivedCents: cents.nullable(),
  })
  .strict();
const termsBody = z.object({ base: terms, terms }).strict();

type Read = StoreRead | { ok: false; code: 'key_unreadable' };

export function registerStoreRoutes(app: FastifyInstance, c: StoreRouteContext): void {
  const { authed, scoped, idParam, cipher, redis } = c;
  const o = { cipher, simHosts: c.simHosts };
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const read = async (s: StoreToRead, use: string, limit: number): Promise<Read> => {
    if (!(await withinRate(redis, `store:${use}:${s.companyId}`, limit))) {
      throw new InboxError(429, 'store_rate_limited');
    }
    if (s.readKey === null) return { ok: false, code: 'key_unreadable' };
    return readStore(
      { baseUrl: s.baseUrl, readKey: s.readKey },
      {
        mode: c.mode,
        simHosts: c.simHosts,
        ...(c.timeoutMs !== undefined ? { timeoutMs: c.timeoutMs } : {}),
      },
    );
  };
  const need = (r: Read) => {
    if (!r.ok) throw new InboxError(503, 'store_unavailable', { code: r.code });
    return r;
  };

  /** Deal pages show or hide the products section (criterion 12). */
  const storeChanged = (agencyId: string, companyId: string) =>
    c.publish({ agencyId, companyId, kind: 'deal' });
  const dealChanged = (ch: DealChanged | null) =>
    ch
      ? c.publish({
          agencyId: ch.agencyId,
          companyId: ch.companyId,
          kind: 'deal',
          ...(ch.dealId ? { dealId: ch.dealId } : {}),
          ...(ch.contactId ? { contactId: ch.contactId } : {}),
        })
      : Promise.resolve();

  // ---------------------------------------------------------------- the connection (criteria 2-10)

  app.get(
    '/stores',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(listQuery, req.query);
      return scoped(auth, async (tx) => {
        const store = await getStore(tx, actorOf(auth), companyId);
        return {
          store,
          mode: c.mode,
          queue: store && (await storeQueue(tx, store.id)),
          contacts: store && (await contactsOfStore(tx, store.id)),
          orders: store && (await ordersStatus(tx, actorOf(auth), companyId)),
          check: store && (await checkStatus(tx, store.id)),
        };
      });
    }),
  );

  app.post(
    '/stores',
    authed(async (req, reply, auth) => {
      const { companyId, ...input } = parse(newStore, req.body);
      const view = await scoped(auth, (tx) => createStore(tx, actorOf(auth), o, companyId, input));
      return reply.code(201).send(view);
    }),
  );

  app.patch(
    '/stores/:id',
    authed(async (req, _reply, auth) => {
      const input = parse(storePatch, req.body);
      const id = idParam(req);
      const a = actorOf(auth);
      const { view, companyId } = await scoped(auth, async (tx) => ({
        view: await updateStore(tx, a, o, id, input),
        companyId: (await storeToTest(tx, a, cipher, id)).companyId,
      }));
      await storeChanged(a.agencyId, companyId);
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
        await storeChanged(a.agencyId, store.companyId);
        c.hintCheck();
        return view;
      }
      const view = await scoped(auth, (tx) => turnStoreOff(tx, a, store.id));
      await storeChanged(a.agencyId, store.companyId);
      return view;
    }),
  );

  // ---------------------------------------------------------------- won deals (70-store-sale-link S1)

  app.patch(
    '/stores/:id/sales',
    authed(async (req, _reply, auth) => {
      const input = parse(rulesBody, req.body);
      const a = actorOf(auth);
      const id = idParam(req);
      const { view, companyId } = await scoped(auth, async (tx) => ({
        view: await updateStoreRules(tx, a, id, input),
        companyId: (await storeToTest(tx, a, cipher, id)).companyId,
      }));
      await storeChanged(a.agencyId, companyId);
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
      const { view, companyId } = await scoped(auth, async (tx) => ({
        view: await updateStoreMessageRules(tx, a, cipher, id, input),
        companyId: (await storeToTest(tx, a, cipher, id)).companyId,
      }));
      await storeChanged(a.agencyId, companyId);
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
        const { view, companyId } = await scoped(auth, async (tx) => ({
          view: await endSending(tx, a, id),
          companyId: (await storeToTest(tx, a, cipher, id)).companyId,
        }));
        await storeChanged(a.agencyId, companyId);
        return view;
      }
      const store = await scoped(auth, (tx) => storeToStart(tx, a, cipher, id));
      const r = await read(store, 'test', STORE_TESTS_PER_MINUTE);
      if (!r.ok) {
        await scoped(auth, (tx) => recordStoreCheck(tx, a, store, r));
        throw new InboxError(409, 'store_check_failed', { code: r.code });
      }
      const view = await scoped(auth, (tx) => startSending(tx, a, store, r.info));
      await storeChanged(a.agencyId, store.companyId);
      c.hint();
      return view;
    }),
  );

  app.post(
    '/stores/:id/retry',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const s = await scoped(auth, (tx) => retryStoreSales(tx, a, idParam(req)));
      await storeChanged(a.agencyId, s.companyId);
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
      const { companyId } = await scoped(auth, (tx) => storeToTest(tx, a, cipher, id));
      if (!(await withinRate(redis, `store:check:${companyId}`, STORE_TESTS_PER_MINUTE))) {
        throw new InboxError(429, 'store_rate_limited');
      }
      await scoped(auth, (tx) => requestOrdersCheck(tx, a, id));
      await storeChanged(a.agencyId, companyId);
      c.hintCheck();
      return { id };
    }),
  );

  // ---------------------------------------------------------------- products of a deal (13-21)

  app.get(
    '/deals/:id/store-products',
    authed(async (req, _reply, auth) => {
      const store = await scoped(auth, (tx) => dealStore(tx, auth.actor, cipher, idParam(req)));
      const r = need(await read(store, 'read', STORE_READS_PER_MINUTE));
      // the discount an admin may give follows the store's limit (70-store-sale-link criterion 5)
      await scoped(auth, (tx) => saveStoreLimits(tx, store, r.info));
      return {
        store: { name: r.info.name },
        limits: r.info.limits,
        products: r.products,
        readAt: new Date().toISOString(),
      };
    }),
  );

  app.put(
    '/deals/:id/items',
    authed(async (req, _reply, auth) => {
      const input = parse(itemsBody, req.body);
      const id = idParam(req);
      const store = await scoped(auth, (tx) => prepareDealItems(tx, auth.actor, cipher, id, input));
      const r = store && need(await read(store, 'save', STORE_SAVES_PER_MINUTE));
      const snap = r && { store, limits: r.info.limits, products: r.products };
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
