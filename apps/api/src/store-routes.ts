import {
  type AuthCipher,
  createStore,
  type DealChanged,
  dealStore,
  getStore,
  InboxError,
  prepareDealItems,
  recordStoreCheck,
  type StoreToRead,
  setDealItems,
  storeToTest,
  turnStoreOff,
  turnStoreOn,
  updateStore,
} from '@superbaileys/db';
import { readStore, type StoreMode, type StoreRead } from '@superbaileys/store';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import type { CrmRouteContext } from './crm-routes.js';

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
      return scoped(auth, async (tx) => ({
        store: await getStore(tx, actorOf(auth), companyId),
      }));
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
      return view;
    }),
  );

  app.post(
    '/stores/:id/test',
    authed(async (req, _reply, auth) => {
      const a = actorOf(auth);
      const store = await scoped(auth, (tx) => storeToTest(tx, a, cipher, idParam(req)));
      const r = await read(store, 'test', STORE_TESTS_PER_MINUTE);
      const check = r.ok ? { ok: true as const, name: r.info.name } : r;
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
        const view = await scoped(auth, (tx) => turnStoreOn(tx, a, store, r.info.name));
        await storeChanged(a.agencyId, store.companyId);
        return view;
      }
      const view = await scoped(auth, (tx) => turnStoreOff(tx, a, store.id));
      await storeChanged(a.agencyId, store.companyId);
      return view;
    }),
  );

  // ---------------------------------------------------------------- products of a deal (13-21)

  app.get(
    '/deals/:id/store-products',
    authed(async (req, _reply, auth) => {
      const store = await scoped(auth, (tx) => dealStore(tx, auth.actor, cipher, idParam(req)));
      const r = need(await read(store, 'read', STORE_READS_PER_MINUTE));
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
      return { id };
    }),
  );
}
