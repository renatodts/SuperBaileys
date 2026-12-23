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
  type PanelCompany,
  readDomainSetup,
  recordClaimDns,
  recordClaimHttps,
  recordLiveHttps,
  removeDomain,
  setDomainByHand,
  type Tx,
  tlsAllowed,
  txtName,
  withTenant,
} from '@superbaileys/db';
import { takeSlot } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { DomainNet } from './domain-net.js';
import { PANEL_BASES, panelManaging, UUID } from './panel-routes.js';
import { type Auth, requestHost } from './session.js';

// The own domain of an agency (52-agency-domains, AD-067) or of a company (80-company-brand,
// AD-100). Rules live in `@superbaileys/db`
// agency-domains.ts; here are the lookups, which never run inside a transaction.

export interface DomainRouteContext {
  db: Db;
  redis: Redis;
  /** `CUSTOM_DOMAIN_TARGET`; '' = agencies cannot register domains (criterion 2). */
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
  const { db, redis, net, targetHost } = c;

  const own = panelManaging(db, c.authed);
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);
  /** With registration off, the operator alone sets domains, by hand (AD-100). */
  const mayChange = (operator: boolean) => {
    if (!targetHost && !operator) throw new InboxError(409, 'domains_disabled');
  };

  type Handler = <T>(
    fn: (
      req: FastifyRequest,
      m: Manager,
      companyId: PanelCompany,
      /** A super-admin who is a master of the agency, or on the instance's own route. */
      operator: boolean,
    ) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  const ofMembers: Handler = (fn) =>
    own((req, _reply, m, companyId, auth) =>
      fn(req, m, companyId, auth.session.isSuperAdmin && auth.access.isMaster),
    );
  /** Any agency's own domain, for a super-admin who may not work in it (104-one-domain-place). */
  const ofInstance: Handler = (fn) =>
    c.authed(async (req, _reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      const agencyId = String((req.params as { id?: string }).id ?? '');
      if (!UUID.test(agencyId)) throw new InboxError(404, 'not_found');
      const { id, name } = auth.session.user;
      const m: Manager = { id, name, agencyId, isMaster: true, adminCompanyIds: [] };
      await as(m, (tx) => getPanelDomain(tx, m, null));
      return fn(req, m, null, true);
    });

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
    companyId: PanelCompany,
    operator: boolean,
  ): Promise<DomainView & { byHand: boolean }> {
    const t = await target();
    const row = await as(m, (tx) => getPanelDomain(tx, m, companyId));
    return { ...domainView(row, t), byHand: !targetHost && operator };
  }

  async function check(m: Manager, companyId: PanelCompany): Promise<void> {
    const row = await as(m, (tx) => getPanelDomain(tx, m, companyId));
    const claim = targetHost ? readDomainSetup(row.domainSetup).claim : undefined;
    const mine = (b: { agencyId: string | null; companyId: string | null }) =>
      b.agencyId === m.agencyId && b.companyId === companyId;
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
      const verified = await as(m, (tx) => recordClaimDns(tx, m, companyId, claim, lookup));
      if (!verified || !lookup) return;
      const https = await net.probe(
        claim.domain,
        (b) => b.agencyId === null || mine(b),
        lookup.addresses,
      );
      await as(m, (tx) => recordClaimHttps(tx, m, companyId, claim, https));
    };
    const checkLive = async () => {
      const live = row.domain;
      if (!live) return;
      const https = await net.probe(live, mine);
      await as(m, (tx) => recordLiveHttps(tx, m, companyId, live, https));
    };
    await Promise.all([checkClaim(), checkLive()]);
  }

  const places: [string, Handler][] = [
    ...PANEL_BASES.map((base): [string, Handler] => [base, ofMembers]),
    ['/admin/agencies/:id', ofInstance],
  ];
  for (const [base, managing] of places) {
    app.get(
      `${base}/domain`,
      managing(async (_req, m, companyId, operator) => view(m, companyId, operator)),
    );

    app.put(
      `${base}/domain`,
      managing(async (req, m, companyId, operator) => {
        mayChange(operator);
        const b = z.object({ domain: z.string().max(300) }).safeParse(req.body ?? {});
        if (!b.success) throw new InboxError(400, 'invalid_request');
        const domain = normalizeDomain(b.data.domain);
        if (!targetHost) {
          await as(m, (tx) => setDomainByHand(tx, m, companyId, domain, requestHost(req)));
          return view(m, companyId, operator);
        }
        const zone = await net.zoneOf(domain);
        await as(m, (tx) =>
          claimDomain(tx, m, companyId, {
            domain,
            token: randomBytes(16).toString('hex'),
            zone,
            requestHost: requestHost(req),
            targetHost,
          }),
        );
        return view(m, companyId, operator);
      }),
    );

    app.delete(
      `${base}/domain/:domain`,
      managing(async (req, m, companyId, operator) => {
        mayChange(operator);
        const domain = String((req.params as { domain?: string }).domain ?? '');
        await as(m, (tx) => removeDomain(tx, m, companyId, domain, requestHost(req)));
        return view(m, companyId, operator);
      }),
    );

    app.post(
      `${base}/domain/check`,
      managing(async (_req, m, companyId, operator) => {
        const key = `domain:check:${companyId ?? m.agencyId}`;
        if (await takeSlot(redis, `${key}:pace`, 1, CHECK_EVERY_MS)) {
          const release = await takeSlot(redis, `${key}:run`, 1, CHECK_MAX_MS);
          if (release) await check(m, companyId).finally(release);
        }
        return view(m, companyId, operator);
      }),
    );
  }

  // The TLS edge asks before it issues or renews (criterion 11). Only on the internal network:
  // the web proxy refuses `/api/internal/*` (criterion 12).
  app.get('/internal/tls-allowed', async (req, reply) => {
    const domain = (req.query as { domain?: unknown }).domain;
    const ok = typeof domain === 'string' && (await tlsAllowed(db, domain));
    return reply.code(ok ? 200 : 403).send();
  });
}
