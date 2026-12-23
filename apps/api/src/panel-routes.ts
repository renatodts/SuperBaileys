import {
  type Db,
  InboxError,
  type Manager,
  manageCtx,
  managerOf,
  type PanelCompany,
  panelRecord,
  withTenant,
} from '@superbaileys/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './session.js';

// Brand and domain have the same routes for the agency and for each company (80-company-brand,
// AD-100): the address says whose they are.

export const PANEL_BASES = ['/account', '/account/companies/:id'] as const;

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
      companyId: PanelCompany,
      auth: Auth,
    ) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m) throw new InboxError(403, 'forbidden');
      const id = (req.params as { id?: string } | undefined)?.id;
      if (id !== undefined && !UUID.test(id)) throw new InboxError(404, 'not_found');
      const companyId = id ?? null;
      await withTenant(db, manageCtx(m), (tx) => panelRecord(tx, m, companyId));
      return fn(req, reply, m, companyId, auth);
    });
