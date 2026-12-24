import {
  type Db,
  InboxError,
  SEARCH_MAX,
  SEARCH_PAGE,
  searchContacts,
  searchConversations,
  searchMessages,
  stillFound,
  type Tx,
  withTenant,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';
import type { Auth } from './session.js';

// The search of the inbox (125-inbox-search, AD-146); rules in `packages/db/src/search.ts`. These only
// read, but by POST: an address ends in the access log of a proxy, and what is typed is content (AD-006).

const base = z.object({
  q: z.string().trim().min(2).max(SEARCH_MAX),
  workspaceId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(SEARCH_PAGE).default(SEARCH_PAGE),
});
const paged = base.extend({ cursor: z.string().max(200).optional() }).strict();
const again = z
  .object({ q: base.shape.q, ids: z.array(z.string().uuid()).min(1).max(200) })
  .strict();
const byOffset = base.extend({ offset: z.number().int().min(0).max(100_000).optional() }).strict();

export function registerSearchRoutes(
  app: FastifyInstance,
  { authed, db }: Pick<CrmRouteContext, 'authed'> & { db: Db },
): void {
  const parse = <S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };
  /** The workspace picked is the scope itself: a busy one never fills the page of another (20). */
  const inScope = <T>(
    auth: Auth,
    workspaceId: string | undefined,
    find: (tx: Tx) => Promise<T>,
  ): Promise<T> => {
    const seen = auth.access.ctx?.workspaceIds ?? [];
    if (workspaceId && !seen.includes(workspaceId)) throw new InboxError(404, 'not_found');
    return withTenant(db, { workspaceIds: workspaceId ? [workspaceId] : seen }, find);
  };

  app.post(
    '/search/conversations',
    authed(async (req, _reply, auth) => {
      const { q, limit, cursor, workspaceId } = parse(paged, req.body);
      return inScope(auth, workspaceId, (tx) =>
        searchConversations(tx, { q, limit, ...(cursor ? { cursor } : {}) }),
      );
    }),
  );

  app.post(
    '/search/contacts',
    authed(async (req, _reply, auth) => {
      const { q, limit, offset = 0, workspaceId } = parse(byOffset, req.body);
      return inScope(auth, workspaceId, (tx) => searchContacts(tx, { q, limit, offset }));
    }),
  );

  app.post(
    '/search/messages',
    authed(async (req, _reply, auth) => {
      const { q, limit, cursor, workspaceId } = parse(paged, req.body);
      return inScope(auth, workspaceId, (tx) =>
        searchMessages(tx, { q, limit, ...(cursor ? { cursor } : {}) }),
      );
    }),
  );

  // the messages on screen after a change: which ones the words still find, as they are now
  app.post(
    '/search/messages/again',
    authed(async (req, _reply, auth) => {
      const input = parse(again, req.body);
      return inScope(auth, undefined, async (tx) => ({ items: await stillFound(tx, input) }));
    }),
  );
}
