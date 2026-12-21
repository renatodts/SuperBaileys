import { randomBytes } from 'node:crypto';
import {
  claimDomain,
  type Db,
  type DomainTarget,
  type DomainView,
  domainView,
  getAgencyDomain,
  InboxError,
  type Manager,
  manageCtx,
  managerOf,
  normalizeDomain,
  readDomainSetup,
  recordClaimDns,
  recordClaimHttps,
  recordLiveHttps,
  removeDomain,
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
import { type Auth, requestHost } from './session.js';

// An agency's own domain (52-agency-domains, AD-067). Rules live in `@superbaileys/db`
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

  const mastering = <T>(fn: (req: FastifyRequest, m: Manager) => Promise<T>) =>
    c.authed(async (req, _reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m?.isMaster) throw new InboxError(403, 'forbidden');
      return fn(req, m);
    });
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);
  const enabled = () => {
    if (!targetHost) throw new InboxError(409, 'domains_disabled');
  };

  let cached: { at: number; addresses: string[] } | null = null;
  async function target(): Promise<DomainTarget | null> {
    if (!targetHost) return null;
    if (!cached || Date.now() - cached.at > TARGET_TTL_MS) {
      const addresses = await net.addressesOf(targetHost);
      if (addresses.length > 0) cached = { at: Date.now(), addresses };
    }
    return { host: targetHost, addresses: cached?.addresses ?? [] };
  }
  async function view(m: Manager): Promise<DomainView> {
    const t = await target();
    return domainView(await as(m, (tx) => getAgencyDomain(tx, m)), t);
  }

  app.get(
    '/account/domain',
    mastering(async (_req, m) => view(m)),
  );

  app.put(
    '/account/domain',
    mastering(async (req, m) => {
      enabled();
      const b = z.object({ domain: z.string().max(300) }).safeParse(req.body ?? {});
      if (!b.success) throw new InboxError(400, 'invalid_request');
      const domain = normalizeDomain(b.data.domain);
      const zone = await net.zoneOf(domain);
      await as(m, (tx) =>
        claimDomain(tx, m, {
          domain,
          token: randomBytes(16).toString('hex'),
          zone,
          requestHost: requestHost(req),
          targetHost,
        }),
      );
      return view(m);
    }),
  );

  app.delete(
    '/account/domain/:domain',
    mastering(async (req, m) => {
      enabled();
      const domain = String((req.params as { domain?: string }).domain ?? '');
      await as(m, (tx) => removeDomain(tx, m, domain, requestHost(req)));
      return view(m);
    }),
  );

  /** What the super-admin's domain field says (criterion 19). */
  app.get(
    '/admin/domains',
    c.authed(async (_req, _reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      return { enabled: targetHost !== '' };
    }),
  );

  async function check(m: Manager): Promise<void> {
    const row = await as(m, (tx) => getAgencyDomain(tx, m));
    const claim = targetHost ? readDomainSetup(row.domainSetup).claim : undefined;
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
      const verified = await as(m, (tx) => recordClaimDns(tx, m, claim, lookup));
      if (!verified || !lookup) return;
      const https = await net.probe(
        claim.domain,
        (b) => b.agencyId === null || b.agencyId === m.agencyId,
        lookup.addresses,
      );
      await as(m, (tx) => recordClaimHttps(tx, m, claim, https));
    };
    const checkLive = async () => {
      const live = row.domain;
      if (!live) return;
      const https = await net.probe(live, (b) => b.agencyId === m.agencyId);
      await as(m, (tx) => recordLiveHttps(tx, m, live, https));
    };
    await Promise.all([checkClaim(), checkLive()]);
  }

  app.post(
    '/account/domain/check',
    mastering(async (_req, m) => {
      const key = `domain:check:${m.agencyId}`;
      if (await takeSlot(redis, `${key}:pace`, 1, CHECK_EVERY_MS)) {
        const release = await takeSlot(redis, `${key}:run`, 1, CHECK_MAX_MS);
        if (release) await check(m).finally(release);
      }
      return view(m);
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
