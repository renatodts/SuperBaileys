import type { LookupAddress } from 'node:dns';
import { Resolver } from 'node:dns/promises';
import { guardedLookup, isBlockedAddress } from '@superbaileys/ai';
import type { HttpsResult } from '@superbaileys/db';
import { Agent, fetch } from 'undici';

// What the outside says about a panel's own domain (52-agency-domains criteria 9, 10): its DNS,
// asked to the zone's own name servers so that a record looked up before it exists is not
// remembered as missing by a resolver in between, and whether HTTPS on it answers as this panel.

export interface DnsAnswers {
  txt: string[];
  addresses: string[];
}
export interface DomainNet {
  /** The DNS zone of a domain, or null when it cannot be told. */
  zoneOf(domain: string): Promise<string | null>;
  /** null: the lookup itself failed, which says nothing about the records. */
  lookup(domain: string, txtName: string): Promise<DnsAnswers | null>;
  /** The addresses of the operator's target host; empty when it does not resolve. */
  addressesOf(host: string): Promise<string[]>;
  /** `addresses`: where to connect; without them the system's DNS decides. */
  probe(domain: string, answer: BrandCheck, addresses?: string[]): Promise<HttpsResult>;
}
/** Whether a `GET /branding` body is the expected panel's. */
export type BrandCheck = (body: { agencyId: string | null; companyId: string | null }) => boolean;

/** The part of `dns.promises.Resolver` used here, so tests can answer. */
export type DnsResolver = Pick<
  Resolver,
  'resolveNs' | 'resolveTxt' | 'resolve4' | 'resolve6' | 'resolveCname' | 'setServers'
>;

const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA']);
const none = (err: unknown) => {
  if (NO_RECORD.has(String((err as { code?: string }).code))) return [];
  throw err;
};

/**
 * `agencia.com`, `agencia.com.br`: probably a zone of its own, not a name inside one. Names are
 * registered under a category in `.br`, whichever it is. A hint only: `ownZone` finds the others.
 */
const ROOT =
  /^[^.]+\.([a-z0-9-]+\.br|(com|co|net|org|gov|edu|gob|nom|ltd|plc|or|ne|ac)\.[a-z]{2}|[a-z]{2,})$/;

const TIMEOUT_MS = 15_000;
const MAX_BODY = 64 * 1024;

export interface DomainNetOptions {
  resolver?: () => DnsResolver;
  /** Tests only: the port and CA of a local HTTPS server, and leave to reach it. */
  probe?: { port: number; ca: string; allowPrivate: true };
}

export function createDomainNet(o: DomainNetOptions = {}): DomainNet {
  const resolver = o.resolver ?? (() => new Resolver({ timeout: 2500, tries: 2 }));
  const blocked = (a: string) => !o.probe?.allowPrivate && isBlockedAddress(a);

  async function addressesWith(r: DnsResolver, host: string): Promise<string[]> {
    const [v4, v6] = await Promise.all([
      r.resolve4(host).catch(none),
      r.resolve6(host).catch(none),
    ]);
    return [...v4, ...v6];
  }

  async function addressesOfServers(system: DnsResolver, hosts: string[]): Promise<string[]> {
    const ips = await Promise.all(
      hosts.slice(0, 4).map((h) => system.resolve4(h).catch(() => [] as string[])),
    );
    return ips.flat().filter((ip) => !blocked(ip));
  }

  /**
   * The domain as a zone of its own below `servers`' zone: a root under a suffix `ROOT` does not
   * know, or a delegated subdomain. Those servers only refer to the domain's own ones, which reads
   * as "no records", so they are asked first whether the name exists at all; only then is the
   * shared resolver asked.
   */
  async function ownZone(system: DnsResolver, domain: string, servers: string[]) {
    if (servers.length === 0) return null;
    const parent = resolver();
    parent.setServers(servers);
    const exists = await parent.resolveNs(domain).then(
      () => true,
      (err: { code?: string }) => err.code === 'ENODATA',
    );
    if (!exists) return null;
    const hosts = await system.resolveNs(domain).catch(() => [] as string[]);
    return hosts.length > 0
      ? { zone: domain, servers: await addressesOfServers(system, hosts) }
      : null;
  }

  /** Walks up from the parent, never asking a shared resolver for a name that may not exist yet. */
  async function findZone(domain: string): Promise<{ zone: string; servers: string[] } | null> {
    const system = resolver();
    let name = ROOT.test(domain) ? domain : domain.slice(domain.indexOf('.') + 1);
    while (name.includes('.')) {
      const hosts = await system.resolveNs(name).catch(none);
      if (hosts.length > 0) {
        const found = { zone: name, servers: await addressesOfServers(system, hosts) };
        return name === domain ? found : ((await ownZone(system, domain, found.servers)) ?? found);
      }
      name = name.slice(name.indexOf('.') + 1);
    }
    return null;
  }

  async function answers(r: DnsResolver, domain: string, txtName: string): Promise<DnsAnswers> {
    const [txt, direct] = await Promise.all([
      r.resolveTxt(txtName).catch(none),
      addressesWith(r, domain),
    ]);
    let addresses = direct;
    if (addresses.length === 0) {
      // the zone's servers know the CNAME, not the addresses of a host in another zone
      const [cname] = await r.resolveCname(domain).catch(none);
      if (cname) addresses = await addressesWith(resolver(), cname);
    }
    return { txt: txt.map((parts) => parts.join('')), addresses };
  }

  return {
    zoneOf: async (domain) => (await findZone(domain).catch(() => null))?.zone ?? null,

    async lookup(domain, txtName) {
      const zone = await findZone(domain).catch(() => null);
      if (zone && zone.servers.length > 0) {
        try {
          const r = resolver();
          r.setServers(zone.servers);
          return await answers(r, domain, txtName);
        } catch {
          // some networks let DNS out only through their own resolver
        }
      }
      return answers(resolver(), domain, txtName).catch(() => null);
    },

    addressesOf: (host) => addressesWith(resolver(), host).catch(() => []),

    async probe(domain, answer, addresses) {
      const usable = addresses?.filter((a) => !blocked(a));
      if (usable && usable.length === 0) return 'unreachable';
      const guarded = guardedLookup([]);
      const agent = new Agent({
        maxResponseSize: MAX_BODY,
        headersTimeout: TIMEOUT_MS,
        bodyTimeout: TIMEOUT_MS,
        connect: {
          timeout: TIMEOUT_MS,
          ...(o.probe ? { ca: o.probe.ca } : {}),
          lookup: usable
            ? (_host, options, cb) => {
                const list: LookupAddress[] = usable.map((address) => ({
                  address,
                  family: address.includes(':') ? 6 : 4,
                }));
                const first = list[0] as LookupAddress;
                if (options.all) {
                  (cb as unknown as (e: null, l: LookupAddress[]) => void)(null, list);
                } else cb(null, first.address, first.family);
              }
            : guarded,
        },
      });
      try {
        const port = o.probe ? `:${o.probe.port}` : '';
        const res = await fetch(`https://${domain}${port}/api/branding`, {
          dispatcher: agent,
          redirect: 'manual',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (res.status >= 500) return 'unreachable';
        if (res.status !== 200) return 'other_site';
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        const id = body?.agencyId;
        if (!body || typeof body.pinned !== 'boolean' || (id !== null && typeof id !== 'string')) {
          return 'other_site';
        }
        const companyId = typeof body.companyId === 'string' ? body.companyId : null;
        return answer({ agencyId: id, companyId }) ? 'ok' : 'other_site';
      } catch (err) {
        const code = String((err as { cause?: { code?: string } }).cause?.code ?? '');
        return /CERT|SSL|TLS|SIGNATURE|EPROTO/.test(code) && code !== 'UND_ERR_CONNECT_TIMEOUT'
          ? 'certificate'
          : 'unreachable';
      } finally {
        await agent.destroy().catch(() => undefined);
      }
    },
  };
}
