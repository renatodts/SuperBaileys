import {
  type Db,
  InboxError,
  type Manager,
  manageCtx,
  managerOf,
  panelRecord,
  withTenant,
} from '@superbaileys/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './session.js';

// The brand and the domain of a company (80-company-brand, AD-100).

export const PANEL_BASE = '/account/companies/:id';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Authed = <T>(
  fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;

/**
 * A route of a panel: refuses who may not edit it (403) or a company that is not there (404) before
 * the handler looks up a domain or stores a file.
 */
export const panelManaging =
  (db: Db, authed: Authed) =>
  <T>(
    fn: (
      req: FastifyRequest,
      reply: FastifyReply,
      m: Manager,
      companyId: string,
      auth: Auth,
    ) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m) throw new InboxError(403, 'forbidden');
      const companyId = (req.params as { id?: string }).id ?? '';
      if (!UUID.test(companyId)) throw new InboxError(404, 'not_found');
      await withTenant(db, manageCtx(m), (tx) => panelRecord(tx, m, companyId));
      return fn(req, reply, m, companyId, auth);
    });
