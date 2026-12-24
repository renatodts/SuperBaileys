import {
  askTeam,
  contactSales,
  type DealChanged,
  InboxError,
  linkOrder,
  listOrders,
  noteReceived,
  noteStoreRefusal,
  noteStranger,
  type OrderChanged,
  type PersonKeys,
  readOrder,
  receiveOrder,
  SALE_STATES,
  storeForCall,
  storeToReceive,
  type Tx,
  withTenant,
  workspaceSales,
} from '@superbaileys/db';
import {
  isTeamChanged,
  readOrderEvent,
  readRequest,
  type StoreRequest,
  verifyMessage,
} from '@superbaileys/store';
import { sql } from 'drizzle-orm';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withinRate } from './ai-routes.js';
import { learnPanel } from './store-panel.js';
import {
  lossRequested,
  refusalMessage,
  saleRequested,
  sendRequested,
  writeRequested,
} from './store-requests.js';
import type { StoreRouteContext } from './store-routes.js';

// Orders of the workspace's store (71-store-orders, AD-090): the public address the store calls, and what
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
  z.object({ workspaceId: uuid, unlinked: z.enum(['0', '1']).optional(), page }).strict(),
]);
const pageQuery = z.object({ page }).strict();
const salesQuery = z
  .object({
    workspaceId: uuid,
    state: z.enum([...SALE_STATES, 'none']).optional(),
    mine: z.enum(['0', '1']).optional(),
    q: z.string().max(100).optional(),
    contact: uuid.optional(),
    page,
  })
  .strict();
const linkBody = z.object({ contactId: uuid }).strict();

/** Every way the contacts could not be waited for; the store asks again. */
const BUSY = ['55P03', '40P01', '40001', '23505'];
const databaseCode = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code ?? '';
};

type Refusal = {
  status: number;
  code: string;
  field?: string;
  /** For the words of the refusal; never kept. */
  product?: string;
  note?: boolean;
  /** The order, when it is known which one it is. */
  number?: number;
  version?: number;
  /** What the store's panel asked for, when it was that and not an order. */
  asked?: StoreRequest['type'] | 'team.changed' | undefined;
};

export function registerOrderRoutes(
  app: FastifyInstance,
  c: StoreRouteContext & {
    db: Parameters<typeof storeForCall>[0];
    log: Pick<FastifyBaseLogger, 'warn'>;
    /** Tests only: how long an answer waits for WhatsApp. */
    answerByMs?: number | undefined;
    /** Knows who was erased (93-privacy, AD-113). */
    personKeys?: PersonKeys | undefined;
  },
): void {
  const { authed, scoped, idParam } = c;
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };
  const changed = async (ch: OrderChanged, before?: string | null) => {
    const { workspaceId, contactId, dealId, created } = ch;
    if (created && contactId) {
      await c.publish({ workspaceId, kind: 'contact', contactId });
    }
    const of = { workspaceId, kind: 'order' as const, ...(dealId ? { dealId } : {}) };
    await c.publish({ ...of, ...(contactId ? { contactId } : {}) });
    if (before && before !== contactId) await c.publish({ ...of, contactId: before });
  };

  /** The store page and its events listen to this. */
  const eventsChanged = (t: { workspaceId: string }) =>
    c.publish({ ...t, kind: 'deal' }).catch(() => undefined);

  app.get(
    '/store-orders',
    authed(async (req, _reply, auth) => {
      const { page: n, ...q } = parse(listQuery, req.query);
      const scope = 'workspaceId' in q ? { ...q, unlinked: q.unlinked === '1' } : q;
      return scoped(auth, (tx) => listOrders(tx, auth.actor, scope, n));
    }),
  );

  // what a contact bought: the deals that ended and the orders in one list (88-chat-sales-panel)
  app.get(
    '/contacts/:id/sales',
    authed(async (req, _reply, auth) => {
      const { page } = parse(pageQuery, req.query);
      const id = idParam(req);
      return scoped(auth, (tx) => contactSales(tx, auth.actor, id, page));
    }),
  );

  app.get(
    '/store-orders/:id',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      return scoped(auth, (tx) => readOrder(tx, auth.actor, id));
    }),
  );

  // what a workspace sold: the deals that ended and the orders in one list (92-sales-tabs)
  app.get(
    '/sales',
    authed(async (req, _reply, auth) => {
      const { workspaceId, page: n, mine, state, q, contact } = parse(salesQuery, req.query);
      const filters = {
        ...(state ? { state } : {}),
        ...(q ? { q } : {}),
        ...(contact ? { contact } : {}),
        ...(mine === '1' ? { ownerId: auth.session.user.id } : {}),
      };
      return scoped(auth, (tx) => workspaceSales(tx, auth.actor, workspaceId, filters, n));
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
        const arrivedAt = Date.now();
        const { id } = req.params as { id: string };
        const tenant = await storeForCall(c.db, id);
        if (!tenant) return reply.code(404).send({ error: 'not_found' });
        const inTenant = <T>(fn: (tx: Tx) => Promise<T>) =>
          withTenant(c.db, { workspaceIds: [tenant.workspaceId] }, fn);
        const of = { ...tenant, storeId: id.toLowerCase() };
        // the id of a message with a good signature; before that anybody may be writing
        let message: string | null = null;
        const refuse = async (r: Refusal) => {
          c.log.warn({ storeId: id, code: r.code }, 'store message not accepted');
          if (r.note !== false) await inTenant((tx) => noteStoreRefusal(tx, id, r.code));
          if (r.status !== 429) {
            const { code, field, number, version, asked: type } = r;
            // these are wrong in themselves: repeating them changes nothing (73-store-check criterion 11)
            const result = [400, 413, 422].includes(r.status) ? 'refused' : 'failed';
            await inTenant((tx) =>
              message === null
                ? noteStranger(tx, of, 'message.refused', code)
                : noteReceived(tx, of, message, { type, result, code, field, number, version }),
            );
            // strangers move no screen: anybody can call this address
            if (message !== null) await eventsChanged(tenant);
          }
          const said = r.status === 422 ? { message: refusalMessage(r.code, r.product) } : {};
          return reply
            .code(r.status)
            .send({ error: r.code, ...said, ...(r.field ? { field: r.field } : {}) });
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
        await learnPanel(c, req, { ...of, panelHeard: store.panelHeard }, 'message');
        const json = parseJson(body);
        const team = isTeamChanged(json) ? ('team.changed' as const) : undefined;
        if (!store.active) return refuse({ status: 503, code: 'store_off', asked: team });
        const asked = readRequest(json);
        if (!asked.ok) {
          const { type, field } = asked;
          return refuse({ status: 422, code: 'invalid', field, note: false, asked: type });
        }
        if (asked.request) {
          const { request } = asked;
          const ask = {
            redis: c.redis,
            queuePrefix: c.queuePrefix,
            test: c.mode === 'test',
            inTenant,
            store,
            ...tenant,
            arrivedAt,
            answerByMs: c.answerByMs,
            onError: (code: string) => c.log.warn({ storeId: id, code }, 'store request'),
          };
          /** What refused it: nothing was written. Anything else is a failure of ours. */
          const refusalOf = (err: unknown) => {
            const of = { note: false, asked: request.type };
            if (err instanceof InboxError) {
              // what changed under our feet: the next try finds it as it is
              if (err.status !== 422 && err.status !== 503) {
                return refuse({ status: 503, code: 'busy', ...of });
              }
              const { field, product } = (err.detail ?? {}) as { field?: string; product?: string };
              return refuse({
                status: err.status,
                code: err.code,
                ...of,
                ...(field ? { field } : {}),
                ...(product ? { product } : {}),
              });
            }
            if (BUSY.includes(databaseCode(err))) {
              return refuse({ status: 503, code: 'busy', ...of });
            }
            throw err;
          };
          const seen = message;
          /** From here on it is done: whatever fails, the store hears that (78-store-messages criterion 1). */
          const keepEvent = (known: boolean, recordId: string, version?: number) =>
            inTenant(async (tx) => {
              await tx.execute(sql`select set_config('lock_timeout', '500ms', true)`);
              const result = known ? ('known' as const) : ('done' as const);
              await noteReceived(tx, of, seen, { type: request.type, result, recordId, version });
            }).catch(() => ask.onError('event_not_kept'));
          const sold = async (r: { changed: DealChanged | null; createdContact?: boolean }) => {
            if (!r.changed) return;
            c.hint();
            const { contactId } = r.changed;
            if (r.createdContact && contactId) {
              await c.publish({ ...tenant, kind: 'contact', contactId });
            }
            await c.publish({ ...r.changed, kind: 'deal' });
          };

          if (request.type === 'sale.requested') {
            const { mode, simHosts, timeoutMs } = c;
            const client = { mode, simHosts, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
            let r: Awaited<ReturnType<typeof saleRequested>>;
            try {
              r = await saleRequested(ask, { cipher: c.cipher, client }, request);
            } catch (err) {
              return refusalOf(err);
            }
            if (r.kind === 'refused') {
              // our version went above the store's: it hears of it now
              c.hint();
              return refuse({ status: 422, code: r.code, note: false, asked: request.type });
            }
            await Promise.all([soon(sold(r)), keepEvent(r.known, r.dealId, r.sale.version)]);
            await soon(eventsChanged(tenant));
            return { sale: r.sale };
          }
          if (request.type === 'sale.loss_requested') {
            let r: Awaited<ReturnType<typeof lossRequested>>;
            try {
              r = await lossRequested(ask, request);
            } catch (err) {
              return refusalOf(err);
            }
            await Promise.all([soon(sold(r)), keepEvent(r.known, r.dealId)]);
            await soon(eventsChanged(tenant));
            return { applied: true };
          }
          let r: Awaited<ReturnType<typeof writeRequested>>;
          try {
            r = await writeRequested(ask, request);
          } catch (err) {
            return refusalOf(err);
          }
          const { message: made } = r;
          const screens = async () => {
            if (r.known || !made.changed) return;
            const { workspaceId } = tenant;
            await c.publish({ ...made.changed, kind: 'message' });
            await c.publish({ ...made.changed, kind: 'conversation' });
            if (r.createdContact && made.contactId) {
              await c.publish({ workspaceId, kind: 'contact', contactId: made.contactId });
            }
          };
          const told = soon(screens());
          const { status, error } = await sendRequested(ask, made, r.send);
          await keepEvent(r.known, made.id);
          await Promise.all([told, soon(eventsChanged(tenant))]);
          return {
            status,
            ...(error ? { error } : {}),
            conversationUrl: made.conversationUrl,
          };
        }
        if (team) {
          const seen = message;
          let first: boolean;
          try {
            first = await inTenant(async (tx) => {
              await tx.execute(sql`select set_config('lock_timeout', '2s', true)`);
              const asked = await askTeam(tx, of.storeId);
              await noteReceived(tx, of, seen, { type: team, result: 'done' });
              return asked;
            });
          } catch (err) {
            if (!BUSY.includes(databaseCode(err))) throw err;
            return refuse({ status: 503, code: 'busy', note: false, asked: team });
          }
          // without it the next sweep, within a minute, reads the team
          if (first) c.hintCheck();
          await soon(eventsChanged(tenant));
          return { applied: true };
        }
        const event = readOrderEvent(json, c.simHosts);
        if (!event.ok) return refuse({ status: 400, code: 'invalid_order', field: event.field });
        const { order } = event;
        if (!order) return { applied: false };
        const which = { number: order.number, version: order.version };
        if (order.test !== (c.mode === 'test')) {
          return refuse({ status: 400, code: 'wrong_environment', ...which });
        }
        let ch: OrderChanged | null;
        try {
          ch = await inTenant((tx) => receiveOrder(tx, store, order, { personKeys: c.personKeys }));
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

/** A screen that is not told only shows it later: an answer never waits for it, nor fails. */
const soon = (told: Promise<unknown>) =>
  Promise.race([told.catch(() => undefined), new Promise((r) => setTimeout(r, 1000))]);

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}
