import { randomBytes } from 'node:crypto';
import {
  claimDomain,
  type Db,
  type DomainTarget,
  type DomainView,
  domainView,
  getPanelDomain,
  InboxError,
  type Manager,
  manageCtx,
  normalizeDomain,
  readDomainSetup,
  recordClaimDns,
  recordClaimHttps,
  recordLiveHttps,
  removeDomain,
  setDomainByHand,
  settleWaitingDomain,
  type Tx,
  tlsAllowed,
  txtName,
  waitingDomains,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { takeSlot } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { DomainNet } from './domain-net.js';
import { PANEL_BASE, panelManaging } from './panel-routes.js';
import { type Auth, requestHost } from './session.js';

// The own domain of a workspace (52-agency-domains, AD-067; 80-company-brand, AD-100). Rules live in
// `@superbaileys/db` workspace-domains.ts; here are the lookups, which never run inside a transaction.

export interface DomainRouteContext {
  db: Db;
  ownerDb: Db;
  redis: Redis;
  /** `CUSTOM_DOMAIN_TARGET`; '' = nobody can register domains (criterion 2). */
  targetHost: string;
  net: DomainNet;
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
}

const CHECK_EVERY_MS = 10_000;
/** Longer than a check can take, in case its process dies. */
const CHECK_MAX_MS = 90_000;
const TARGET_TTL_MS = 60_000;

export function registerDomainRoutes(app: FastifyInstance, c: DomainRouteContext): void {
  const { db, ownerDb, redis, net, targetHost } = c;

  const own = panelManaging(db, c.authed);
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);
  /** With registration off, the operator alone sets domains, by hand (AD-100). */
  const mayChange = (operator: boolean) => {
    if (!targetHost && !operator) throw new InboxError(409, 'domains_disabled');
  };

  const managing = <T>(
    fn: (
      req: FastifyRequest,
      m: Manager,
      workspaceId: string,
      /** A super-admin who also manages this workspace. */
      operator: boolean,
    ) => Promise<T>,
  ) =>
    own((req, _reply, m, workspaceId, auth) => fn(req, m, workspaceId, auth.session.isSuperAdmin));

  let cached: { at: number; addresses: string[] } | null = null;
  async function target(): Promise<DomainTarget | null> {
    if (!targetHost) return null;
    if (!cached || Date.now() - cached.at > TARGET_TTL_MS) {
      const addresses = await net.addressesOf(targetHost);
      if (addresses.length > 0) cached = { at: Date.now(), addresses };
    }
    return { host: targetHost, addresses: cached?.addresses ?? [] };
  }
  async function view(
    m: Manager,
    workspaceId: string,
    operator: boolean,
  ): Promise<DomainView & { byHand: boolean }> {
    const t = await target();
    const row = await as(m, (tx) => getPanelDomain(tx, m, workspaceId));
    return { ...domainView(row, t), byHand: !targetHost && operator };
  }

  async function check(m: Manager, workspaceId: string): Promise<void> {
    const row = await as(m, (tx) => getPanelDomain(tx, m, workspaceId));
    const claim = targetHost ? readDomainSetup(row.domainSetup).claim : undefined;
    const mine = (b: { workspaceId: string | null }) => b.workspaceId === workspaceId;
    const checkClaim = async () => {
      if (!claim || claim.domain === row.domain) return;
      const [t, found] = await Promise.all([
        target(),
        net.lookup(claim.domain, txtName(claim.domain)),
      ]);
      // without the target's own addresses nothing can be compared
      const lookup =
        found && t && t.addresses.length > 0 ? { ...found, target: t.addresses } : null;
      // committed before the probe, because the edge asks for permission during the handshake
      const verified = await as(m, (tx) => recordClaimDns(tx, m, workspaceId, claim, lookup));
      if (!verified || !lookup) return;
      const https = await net.probe(
        claim.domain,
        (b) => b.workspaceId === null || mine(b),
        lookup.addresses,
      );
      await as(m, (tx) => recordClaimHttps(tx, m, workspaceId, claim, https));
    };
    const checkLive = async () => {
      const live = row.domain;
      if (!live) return;
      const https = await net.probe(live, mine);
      await as(m, (tx) => recordLiveHttps(tx, m, workspaceId, live, https));
    };
    await Promise.all([checkClaim(), checkLive()]);
  }

  app.get(
    `${PANEL_BASE}/domain`,
    managing(async (_req, m, workspaceId, operator) => view(m, workspaceId, operator)),
  );

  app.put(
    `${PANEL_BASE}/domain`,
    managing(async (req, m, workspaceId, operator) => {
      mayChange(operator);
      const b = z.object({ domain: z.string().max(300) }).safeParse(req.body ?? {});
      if (!b.success) throw new InboxError(400, 'invalid_request');
      const domain = normalizeDomain(b.data.domain);
      if (!targetHost) {
        await as(m, (tx) => setDomainByHand(tx, m, workspaceId, domain, requestHost(req)));
        return view(m, workspaceId, operator);
      }
      const zone = await net.zoneOf(domain);
      await as(m, (tx) =>
        claimDomain(tx, m, workspaceId, {
          domain,
          token: randomBytes(16).toString('hex'),
          zone,
          requestHost: requestHost(req),
          targetHost,
        }),
      );
      return view(m, workspaceId, operator);
    }),
  );

  app.delete(
    `${PANEL_BASE}/domain/:domain`,
    managing(async (req, m, workspaceId, operator) => {
      mayChange(operator);
      const domain = String((req.params as { domain?: string }).domain ?? '');
      await as(m, (tx) => removeDomain(tx, m, workspaceId, domain, requestHost(req)));
      return view(m, workspaceId, operator);
    }),
  );

  app.post(
    `${PANEL_BASE}/domain/check`,
    managing(async (_req, m, workspaceId, operator) => {
      const key = `domain:check:${workspaceId}`;
      if (await takeSlot(redis, `${key}:pace`, 1, CHECK_EVERY_MS)) {
        const release = await takeSlot(redis, `${key}:run`, 1, CHECK_MAX_MS);
        if (release) await check(m, workspaceId).finally(release);
      }
      return view(m, workspaceId, operator);
    }),
  );

  // The domains that organizations had, until somebody says whose they are (118-workspaces-only 10).
  const superAdmin = <T>(fn: (req: FastifyRequest, auth: Auth) => Promise<T>) =>
    c.authed(async (req, _reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      return fn(req, auth);
    });
  app.get(
    '/admin/domains/waiting',
    superAdmin(async () => withSystem(ownerDb, waitingDomains)),
  );
  app.post(
    '/admin/domains/waiting',
    superAdmin(async (req, auth) => {
      const b = z
        .object({ domain: z.string().max(300), workspaceId: z.string().uuid().nullable() })
        .strict()
        .safeParse(req.body ?? {});
      if (!b.success) throw new InboxError(400, 'invalid_request');
      const { id, name } = auth.session.user;
      return withSystem(ownerDb, async (tx) => {
        await settleWaitingDomain(tx, { id, name }, b.data, requestHost(req));
        return waitingDomains(tx);
      });
    }),
  );

  // The TLS edge asks before it issues or renews (criterion 11). Only on the internal network:
  // the web proxy refuses `/api/internal/*` (criterion 12).
  app.get('/internal/tls-allowed', async (req, reply) => {
    const domain = (req.query as { domain?: unknown }).domain;
    const ok = typeof domain === 'string' && (await tlsAllowed(db, domain));
    return reply.code(ok ? 200 : 403).send();
  });
}
