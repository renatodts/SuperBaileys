import { type Db, hearPanel, pinHolds, pinnedPanel, withTenant } from '@superbaileys/db';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { isHttps, requestHost } from './session.js';

/**
 * Keeps where the workspace's store reached this panel, for the addresses it is given
 * (77-store-conversation-link criterion 3): only over https, and never a domain of another
 * workspace (80-company-brand). What the store came for goes on whatever happens here.
 */
export async function learnPanel(
  c: { db: Db; log: Pick<FastifyBaseLogger, 'warn'> },
  req: FastifyRequest,
  s: { storeId: string; workspaceId: string; panelHeard: string | null },
  by: 'message' | 'reading',
): Promise<void> {
  const host = requestHost(req);
  const origin = `https://${host}`;
  if (!isHttps(req) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || origin === s.panelHeard) return;
  if (by === 'reading' && s.panelHeard !== null) return;
  try {
    const pin = await pinnedPanel(c.db, host);
    if (!(await pinHolds(c.db, pin, s.workspaceId))) return;
    const ctx = { workspaceIds: [s.workspaceId] };
    await withTenant(c.db, ctx, (tx) => hearPanel(tx, s.storeId, origin, by));
  } catch {
    c.log.warn({ storeId: s.storeId, code: 'panel_not_learned' }, 'store address not kept');
  }
}
