import { createHash, timingSafeEqual } from 'node:crypto';
import {
  hearPanel,
  InboxError,
  noteStranger,
  readChanges,
  storeForCall,
  storeToFeed,
  withTenant,
} from '@superbaileys/db';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { withinRate } from './ai-routes.js';
import { calledOrigin } from './session.js';
import type { StoreRouteContext } from './store-routes.js';

// What changed in contacts and sales, read by the company's store (72-store-contacts S4, AD-092). A
// public address: the key is checked before anything of the company is read, and only the store's id and
// a code are logged.

/** Readings a minute of one store (criterion 16). */
export const FEED_READS_PER_MINUTE = 60;

/** Takes the same time whatever is given. */
const sameKey = (given: string, key: string) => {
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(given), hash(key));
};
const bearer = (header: string | undefined) => /^Bearer +(\S+) *$/i.exec(header ?? '')?.[1] ?? '';

export function registerFeedRoutes(
  app: FastifyInstance,
  c: Pick<StoreRouteContext, 'redis' | 'cipher'> & {
    db: Parameters<typeof storeForCall>[0];
    log: Pick<FastifyBaseLogger, 'warn'>;
  },
): void {
  app.get('/stores/:id/changes', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = req.params as { id: string };
    const tenant = await storeForCall(c.db, id);
    if (!tenant) return reply.code(404).send({ error: 'not_found' });
    const refuse = (status: number, code: string) => {
      c.log.warn({ storeId: id, code }, 'store reading not accepted');
      return reply.code(status).send({ error: code });
    };
    if (!(await withinRate(c.redis, `store:feed:${id.toLowerCase()}`, FEED_READS_PER_MINUTE))) {
      return refuse(429, 'rate_limited');
    }
    const ctx = { agencyId: tenant.agencyId, companyIds: [tenant.companyId] };
    const store = await withTenant(c.db, ctx, (tx) => storeToFeed(tx, c.cipher, id));
    // a reader that did not prove to be the store is counted for the page of events (73-store-check)
    const stranger = async (code: string) => {
      const of = { ...tenant, storeId: id.toLowerCase() };
      await withTenant(c.db, ctx, (tx) => noteStranger(tx, of, 'changes.refused', code));
      return refuse(401, code);
    };
    if (!store?.feedKey) return stranger('no_key');
    if (!sameKey(bearer(req.headers.authorization), store.feedKey)) return stranger('bad_key');
    if (store.panelHeard === null) {
      const origin = await calledOrigin(c.db, req, tenant.agencyId);
      if (origin) await withTenant(c.db, ctx, (tx) => hearPanel(tx, id, origin, 'reading'));
    }
    if (!store.active) return refuse(503, 'store_off');
    const { after } = req.query as { after?: unknown };
    if (after !== undefined && typeof after !== 'string') return refuse(400, 'invalid_after');
    try {
      return await readChanges(c.db, ctx, id, after);
    } catch (err) {
      if (err instanceof InboxError) return refuse(err.status, err.code);
      throw err;
    }
  });
}
