import {
  hearPanel,
  InboxError,
  linkOrder,
  listOrders,
  noteReceived,
  noteStoreRefusal,
  noteStranger,
  type OrderChanged,
  receiveOrder,
  storeForCall,
  storeToReceive,
  type Tx,
  withTenant,
} from '@superbaileys/db';
import { readOrderEvent, verifyMessage } from '@superbaileys/store';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withinRate } from './ai-routes.js';
import { calledOrigin } from './session.js';
import type { StoreRouteContext } from './store-routes.js';

// Orders of the company's store (71-store-orders, AD-090): the public address the store calls, and what
// the panel reads. Rules live in `@superbaileys/db`. A message, a header or a name is never logged.

/** Messages a minute of one store (criterion 2). */
export const ORDER_EVENTS_PER_MINUTE = 300;
export const ORDER_BODY_MAX = 64 * 1024;
/** Read a little past the limit, so an oversized message is known on the store page. */
const READ_MAX = 1024 * 1024;

const uuid = z.string().uuid();
const page = z.coerce.number().int().min(1).max(100_000).optional();
const listQuery = z.union([
  z.object({ contactId: uuid, page }).strict(),
  z.object({ dealId: uuid, page }).strict(),
  z.object({ companyId: uuid, unlinked: z.enum(['0', '1']).optional(), page }).strict(),
]);
const linkBody = z.object({ contactId: uuid }).strict();

/** Every way the contacts could not be waited for; the store asks again. */
const BUSY = ['55P03', '40P01', '40001'];
const databaseCode = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code ?? '';
};

type Refusal = {
  status: number;
  code: string;
  field?: string;
  note?: boolean;
  /** The order, when it is known which one it is. */
  number?: number;
  version?: number;
};

export function registerOrderRoutes(
  app: FastifyInstance,
  c: StoreRouteContext & {
    db: Parameters<typeof storeForCall>[0];
    log: Pick<FastifyBaseLogger, 'warn'>;
  },
): void {
  const { authed, scoped, idParam } = c;
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };
  const changed = async (ch: OrderChanged, before?: string | null) => {
    const { agencyId, companyId, contactId, dealId, created } = ch;
    if (created && contactId) {
      await c.publish({ agencyId, companyId, kind: 'contact', contactId });
    }
    const of = { agencyId, companyId, kind: 'order' as const, ...(dealId ? { dealId } : {}) };
    await c.publish({ ...of, ...(contactId ? { contactId } : {}) });
    if (before && before !== contactId) await c.publish({ ...of, contactId: before });
  };

  /** The store page and its events listen to this. */
  const eventsChanged = (t: { agencyId: string; companyId: string }) =>
    c.publish({ ...t, kind: 'deal' }).catch(() => undefined);

  app.get(
    '/store-orders',
    authed(async (req, _reply, auth) => {
      const { page: n, ...q } = parse(listQuery, req.query);
      const scope = 'companyId' in q ? { ...q, unlinked: q.unlinked === '1' } : q;
      return scoped(auth, (tx) => listOrders(tx, auth.actor, scope, n));
    }),
  );

  app.put(
    '/store-orders/:id/contact',
    authed(async (req, _reply, auth) => {
      const { contactId } = parse(linkBody, req.body);
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => linkOrder(tx, auth.actor, id, contactId));
      await changed(ch, ch.before);
      return { id };
    }),
  );

  // The public receiver: its own scope, so the raw-body parser reaches no other route.
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    // the signature is over the exact bytes, whatever the sender calls them
    scope.addHook('onRequest', async (req) => {
      req.headers['content-type'] = 'application/octet-stream';
    });
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: READ_MAX },
      (_req, body, done) => done(null, body),
    );
    scope.post(
      '/stores/:id/events',
      { bodyLimit: READ_MAX, config: { csrf: false } },
      async (req, reply) => {
        const { id } = req.params as { id: string };
        const tenant = await storeForCall(c.db, id);
        if (!tenant) return reply.code(404).send({ error: 'not_found' });
        const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
          withTenant(c.db, { agencyId: tenant.agencyId, companyIds: [tenant.companyId] }, fn);
        const of = { ...tenant, storeId: id.toLowerCase() };
        // the id of a message with a good signature; before that anybody may be writing
        let message: string | null = null;
        const refuse = async (r: Refusal) => {
          c.log.warn({ storeId: id, code: r.code }, 'store message not accepted');
          if (r.note !== false) await inTenant((tx) => noteStoreRefusal(tx, id, r.code));
          if (r.status !== 429) {
            const { code, field, number, version } = r;
            // these two are wrong in themselves: repeating them changes nothing (73-store-check criterion 11)
            const result = r.status === 400 || r.status === 413 ? 'refused' : 'failed';
            await inTenant((tx) =>
              message === null
                ? noteStranger(tx, of, 'message.refused', code)
                : noteReceived(tx, of, message, { result, code, field, number, version }),
            );
            // strangers move no screen: anybody can call this address
            if (message !== null) await eventsChanged(tenant);
          }
          return reply
            .code(r.status)
            .send({ error: r.code, ...(r.field ? { field: r.field } : {}) });
        };
        const rate = `store:events:${id.toLowerCase()}`;
        if (!(await withinRate(c.redis, rate, ORDER_EVENTS_PER_MINUTE))) {
          return refuse({ status: 429, code: 'rate_limited', note: false });
        }
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (body.length > ORDER_BODY_MAX) return refuse({ status: 413, code: 'too_large' });
        const store = await inTenant((tx) => storeToReceive(tx, c.cipher, id));
        const header = (name: string) => {
          const v = req.headers[name];
          return (Array.isArray(v) ? v[0] : v) ?? '';
        };
        if (!store?.receiveSecret) return refuse({ status: 401, code: 'no_secret' });
        const signed = verifyMessage(
          store.receiveSecret,
          {
            id: header('webhook-id'),
            timestamp: header('webhook-timestamp'),
            signature: header('webhook-signature'),
          },
          body,
          Date.now(),
        );
        if (!signed) return refuse({ status: 401, code: 'bad_signature' });
        message = header('webhook-id');
        const origin = await calledOrigin(c.db, req, tenant.agencyId);
        if (origin && origin !== store.panelHeard) {
          await inTenant((tx) => hearPanel(tx, id, origin, 'message'));
        }
        if (!store.active) return refuse({ status: 503, code: 'store_off' });
        const event = readOrderEvent(parseJson(body), c.simHosts);
        if (!event.ok) return refuse({ status: 400, code: 'invalid_order', field: event.field });
        const { order } = event;
        if (!order) return { applied: false };
        const which = { number: order.number, version: order.version };
        if (order.test !== (c.mode === 'test')) {
          return refuse({ status: 400, code: 'wrong_environment', ...which });
        }
        let ch: OrderChanged | null;
        try {
          ch = await inTenant((tx) => receiveOrder(tx, store, order));
        } catch (err) {
          if (err instanceof InboxError) {
            return refuse({ status: err.status, code: err.code, note: false, ...which });
          }
          if (BUSY.includes(databaseCode(err))) {
            return refuse({ status: 503, code: 'busy', note: false, ...which });
          }
          throw err;
        }
        // apart, so it waits for nobody who holds the store; one that fails makes the store repeat
        const seen = message;
        await inTenant((tx) =>
          noteReceived(tx, of, seen, { result: ch ? 'done' : 'known', ...which }),
        );
        // stored: a lost event only delays what the screen shows
        if (ch) await changed(ch).catch(() => undefined);
        return { applied: ch !== null };
      },
    );
  });
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}
