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

// The brand and the domain of a workspace (80-company-brand, AD-100).

export const PANEL_BASE = '/account/workspaces/:id';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Authed = <T>(
  fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;

/**
 * A route of a panel: refuses who may not edit it (403) or a workspace that is not there (404) before
 * the handler looks up a domain or stores a file.
 */
export const panelManaging =
  (db: Db, authed: Authed) =>
  <T>(
    fn: (
      req: FastifyRequest,
      reply: FastifyReply,
      m: Manager,
      workspaceId: string,
      auth: Auth,
    ) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m) throw new InboxError(403, 'forbidden');
      const workspaceId = (req.params as { id?: string }).id ?? '';
      if (!UUID.test(workspaceId)) throw new InboxError(404, 'not_found');
      await withTenant(db, manageCtx(m), (tx) => panelRecord(tx, m, workspaceId));
      return fn(req, reply, m, workspaceId, auth);
    });
