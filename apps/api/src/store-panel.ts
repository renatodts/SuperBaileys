import { type Db, hearPanel, pinnedPanel, withTenant } from '@superbaileys/db';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { isHttps, requestHost } from './session.js';

/**
 * Keeps where the company's store reached this panel, for the addresses it is given
 * (77-store-conversation-link criterion 3): only over https, and never a domain of another agency
 * or company (80-company-brand). What the store came for goes on whatever happens here.
 */
export async function learnPanel(
  c: { db: Db; log: Pick<FastifyBaseLogger, 'warn'> },
  req: FastifyRequest,
  s: { storeId: string; agencyId: string; companyId: string; panelHeard: string | null },
  by: 'message' | 'reading',
): Promise<void> {
  const host = requestHost(req);
  const origin = `https://${host}`;
  if (!isHttps(req) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || origin === s.panelHeard) return;
  if (by === 'reading' && s.panelHeard !== null) return;
  try {
    const pin = await pinnedPanel(c.db, host);
    if (pin && (pin.agencyId !== s.agencyId || (pin.companyId && pin.companyId !== s.companyId)))
      return;
    const ctx = { agencyId: s.agencyId, companyIds: [s.companyId] };
    await withTenant(c.db, ctx, (tx) => hearPanel(tx, s.storeId, origin, by));
  } catch {
    c.log.warn({ storeId: s.storeId, code: 'panel_not_learned' }, 'store address not kept');
  }
}
