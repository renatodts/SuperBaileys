import {
  applySaleAnswer,
  type DealChanged,
  dealSale,
  InboxError,
  renewSale,
  retrySale,
  saleToRefresh,
  sendSaleLink,
  stopWaiting,
} from '@superbaileys/db';
import { enqueueSend } from '@superbaileys/shared';
import { readSale } from '@superbaileys/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { withinRate } from './ai-routes.js';
import type { StoreRouteContext } from './store-routes.js';

// A won deal in the company's store (70-store-sale-link S4). Rules live in `@superbaileys/db`. The
// answer of `GET /deals/:id/sale` is the only one that carries the purchase link: it is never logged,
// published nor put in an error.

/** Reads of sales a minute, for the whole company. */
export const SALE_READS_PER_MINUTE = 60;
export const SALE_RETRIES_PER_MINUTE = 20;

/** The conversation on screen, when the sale is shown beside one (87-chat-sales-panel criterion 13). */
const beside = z.object({ conversationId: z.string().uuid().optional() });
const sendBody = beside.extend({ clientMessageId: z.string().uuid() }).strict();

function besideOf(value: unknown): string | undefined {
  const r = beside.safeParse(value ?? {});
  if (!r.success) throw new InboxError(400, 'invalid_request');
  return r.data.conversationId;
}

export function registerSaleRoutes(
  app: FastifyInstance,
  c: StoreRouteContext & { dealChanged: (ch: DealChanged | null) => Promise<unknown> },
): void {
  const { authed, scoped, idParam, cipher, redis } = c;
  const limit = async (use: string, companyId: string, perMinute: number) => {
    if (!(await withinRate(redis, `store:${use}:${companyId}`, perMinute))) {
      throw new InboxError(429, 'store_rate_limited');
    }
  };

  app.get(
    '/deals/:id/sale',
    authed(async (req, _reply, auth) =>
      scoped(auth, async (tx) => ({
        sale: await dealSale(tx, auth.actor, cipher, idParam(req), besideOf(req.query)),
      })),
    ),
  );

  app.post(
    '/deals/:id/sale/refresh',
    authed(async (req, _reply, auth) => {
      const dealId = idParam(req);
      const conversationId = besideOf(req.body);
      const store = await scoped(auth, (tx) => saleToRefresh(tx, auth.actor, cipher, dealId));
      if (store) {
        await limit('sale', store.companyId, SALE_READS_PER_MINUTE);
        const { baseUrl, readKey } = store;
        if (readKey === null) {
          throw new InboxError(503, 'store_unavailable', { code: 'key_unreadable' });
        }
        const askedAt = new Date();
        const r = await readSale({ baseUrl, readKey }, dealId, {
          mode: c.mode,
          simHosts: c.simHosts,
          ...(c.timeoutMs !== undefined ? { timeoutMs: c.timeoutMs } : {}),
        });
        if (!r.ok) throw new InboxError(503, 'store_unavailable', { code: r.code });
        await scoped(auth, (tx) =>
          applySaleAnswer(tx, cipher, { dealId, sent: null, sale: r.sale, askedAt }),
        );
      }
      const sale = await scoped(auth, (tx) =>
        dealSale(tx, auth.actor, cipher, dealId, conversationId),
      );
      // the store had a newer version: ours goes above it and out again
      if (store && sale?.status === 'sending') c.hint();
      return { sale };
    }),
  );

  app.post(
    '/deals/:id/sale/renew',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const ch = await scoped(auth, (tx) => renewSale(tx, auth.actor, id));
      await c.dealChanged(ch);
      c.hint();
      return { id };
    }),
  );

  app.post(
    '/deals/:id/sale/retry',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      await scoped(auth, (tx) => stopWaiting(tx, auth.actor, id));
      const ch = await scoped(auth, async (tx) => {
        const done = await retrySale(tx, auth.actor, id);
        await limit('retry', done.companyId, SALE_RETRIES_PER_MINUTE);
        return done;
      });
      await c.dealChanged(ch);
      c.hint();
      return { id };
    }),
  );

  app.post(
    '/deals/:id/sale/send',
    authed(async (req, reply, auth) => {
      const body = sendBody.safeParse(req.body);
      if (!body.success) throw new InboxError(400, 'invalid_request');
      const id = idParam(req);
      const { clientMessageId, conversationId } = body.data;
      const r = await scoped(auth, (tx) =>
        sendSaleLink(tx, auth.actor, cipher, id, clientMessageId, conversationId),
      );
      // after the commit: a crash here leaves the message pending, and the same request queues it
      if (r.send) {
        const { numberId, agencyId, companyId, to, text } = r.send;
        await enqueueSend(
          redis,
          { numberId, agencyId, companyId, to, text, clientMessageId },
          c.queuePrefix ? { prefix: c.queuePrefix } : {},
        );
      }
      await c.publish({ ...r.changed, kind: 'message' });
      await c.dealChanged({
        agencyId: r.changed.agencyId,
        companyId: r.changed.companyId,
        dealId: id,
      });
      return reply.code(202).send({ conversationId: r.conversationId, messageId: r.messageId });
    }),
  );
}
