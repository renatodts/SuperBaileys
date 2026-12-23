import { BlockList, isIP } from 'node:net';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { audit, type Manager } from './accounts.js';
import {
  hostOf,
  normalizeDomain,
  type PanelCompany,
  type PanelRecord,
  panelForHost,
  panelRecord,
  panelTarget,
  writePanel,
  writePanelHost,
} from './branding.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { auditLog } from './schema.js';

// An agency's own domain from the panel (52-agency-domains, AD-067). `agencies.domain` stays the
// host that pins the agency (AD-026); a claim lives beside it in `agencies.domain_setup` and
// becomes that domain only with the TXT proof, the right address and a working HTTPS. A company has
// the same two columns and the same rules (80-company-brand, AD-100).

export const TXT_LABEL = '_superbaileys';
/** How long a verified claim may be without HTTPS before it counts as an error (criterion 10). */
export const HTTPS_GRACE_MS = 10 * 60_000;
export const DOMAIN_LIMIT = 5;
const LIMIT_WINDOW_MS = 7 * 24 * 3600_000;

export type TxtResult = 'ok' | 'missing' | 'wrong';
export type AddressResult = 'ok' | 'missing' | 'elsewhere' | 'extra_v6' | 'proxied';
export type HttpsResult = 'ok' | 'certificate' | 'unreachable' | 'other_site';

export interface DomainCheck {
  at: string;
  txt?: TxtResult | undefined;
  address?: AddressResult | undefined;
  /** The addresses the domain has now, for the "points elsewhere" message. */
  found?: string[] | undefined;
  lookupFailed?: boolean | undefined;
  https?: HttpsResult | undefined;
  /** It proved itself, but another agency or company went live with it first. */
  taken?: boolean | undefined;
}
export interface DomainClaim {
  domain: string;
  token: string;
  /** The DNS zone the domain is in, when the name servers told it. */
  zone: string | null;
  at: string;
  verifiedAt?: string | undefined;
  check?: DomainCheck | undefined;
}
export interface DomainSetup {
  claim?: DomainClaim | undefined;
  live?: { domain: string; check?: DomainCheck | undefined } | undefined;
}

export interface DomainTarget {
  host: string;
  addresses: string[];
}

export type DomainStatus = 'pending' | 'verified' | 'active' | 'error';
export type DomainProblem =
  | 'lookup_failed'
  | 'taken'
  | 'txt_missing'
  | 'txt_wrong'
  | 'address_missing'
  | 'address_elsewhere'
  | 'address_extra_v6'
  | 'address_proxied'
  | 'certificate'
  | 'unreachable'
  | 'other_site';

export interface DomainRecord {
  type: 'TXT' | 'CNAME' | 'A';
  /** The full name, and the one relative to the zone when the zone is known (criterion 14). */
  name: string;
  shortName: string | null;
  value: string;
  found: boolean;
  /** The A record replaces the CNAME: only one of them is needed. */
  alternative: boolean;
}
export interface DomainView {
  /** Registration is on: the operator set `CUSTOM_DOMAIN_TARGET` (criterion 2). */
  enabled: boolean;
  live: {
    domain: string;
    status: DomainStatus;
    problems: DomainProblem[];
    checkedAt: string | null;
  } | null;
  claim: {
    domain: string;
    status: DomainStatus;
    problems: DomainProblem[];
    found: string[];
    records: DomainRecord[];
    /** The zone's own name: pointing it here replaces the site that is there. */
    root: boolean;
    checkedAt: string | null;
  } | null;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The stored setup read tolerantly: a malformed part counts as absent. */
export function readDomainSetup(raw: unknown): DomainSetup {
  const r = obj(raw);
  const out: DomainSetup = {};
  const c = obj(r?.claim);
  if (c && typeof c.domain === 'string' && typeof c.token === 'string') {
    out.claim = {
      domain: c.domain,
      token: c.token,
      zone: typeof c.zone === 'string' ? c.zone : null,
      at: String(c.at ?? ''),
      ...(typeof c.verifiedAt === 'string' ? { verifiedAt: c.verifiedAt } : {}),
      ...(obj(c.check) ? { check: c.check as DomainCheck } : {}),
    };
  }
  const l = obj(r?.live);
  if (l && typeof l.domain === 'string') {
    out.live = { domain: l.domain, ...(obj(l.check) ? { check: l.check as DomainCheck } : {}) };
  }
  return out;
}

export const txtName = (domain: string) => `${TXT_LABEL}.${domain}`;
export const txtValue = (token: string) => `superbaileys-verify=${token}`;

/** Exactly the claim's value among the TXT values of its name (criterion 3). */
export function txtResult(values: readonly string[], token: string): TxtResult {
  const clean = values.map((v) => v.trim().replace(/^"(.*)"$/, '$1'));
  if (clean.includes(txtValue(token))) return 'ok';
  return clean.length === 0 ? 'missing' : 'wrong';
}

// Cloudflare's published ranges (https://www.cloudflare.com/ips/): only to name the problem.
const cloudflare = new BlockList();
for (const [net, prefix] of [
  ['173.245.48.0', 20],
  ['103.21.244.0', 22],
  ['103.22.200.0', 22],
  ['103.31.4.0', 22],
  ['141.101.64.0', 18],
  ['108.162.192.0', 18],
  ['190.93.240.0', 20],
  ['188.114.96.0', 20],
  ['197.234.240.0', 22],
  ['198.41.128.0', 17],
  ['162.158.0.0', 15],
  ['104.16.0.0', 13],
  ['104.24.0.0', 14],
  ['172.64.0.0', 13],
  ['131.0.72.0', 22],
] as const) {
  cloudflare.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['2400:cb00::', 32],
  ['2606:4700::', 32],
  ['2803:f800::', 32],
  ['2405:b500::', 32],
  ['2405:8100::', 32],
  ['2a06:98c0::', 29],
  ['2c0f:f248::', 32],
] as const) {
  cloudflare.addSubnet(net, prefix, 'ipv6');
}
const isCloudflare = (a: string) => cloudflare.check(a, isIP(a) === 6 ? 'ipv6' : 'ipv4');

/** Right only when every address of the domain is one of the target's (criterion 4). */
export function addressResult(found: readonly string[], target: readonly string[]): AddressResult {
  if (found.length === 0) return 'missing';
  const other = found.filter((a) => !target.includes(a));
  if (other.length === 0) return 'ok';
  if (other.every(isCloudflare)) return 'proxied';
  if (other.length < found.length && other.every((a) => isIP(a) === 6)) return 'extra_v6';
  return 'elsewhere';
}

/** `panel.agency.com.br` in `agency.com.br` -> `panel`; the zone itself -> `@` (criterion 14). */
export function nameInZone(name: string, zone: string | null): string | null {
  if (!zone) return null;
  if (name === zone) return '@';
  return name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : null;
}

export function claimRecords(claim: DomainClaim, target: DomainTarget): DomainRecord[] {
  const record = (
    type: DomainRecord['type'],
    name: string,
    value: string,
    found: boolean,
    alternative = false,
  ): DomainRecord => ({
    type,
    name,
    shortName: nameInZone(name, claim.zone),
    value,
    found,
    alternative,
  });
  const root = claim.zone === claim.domain;
  const pointed = claim.check?.address === 'ok';
  const v4 = target.addresses.find((a) => isIP(a) === 4);
  return [
    record('TXT', txtName(claim.domain), txtValue(claim.token), claim.check?.txt === 'ok'),
    ...(root && v4 ? [] : [record('CNAME', claim.domain, target.host, pointed)]),
    ...(v4 ? [record('A', claim.domain, v4, pointed, !root)] : []),
  ];
}

function httpsProblem(check: DomainCheck | undefined): DomainProblem[] {
  return check?.https && check.https !== 'ok' ? [check.https] : [];
}

function claimProblems(c: DomainClaim): DomainProblem[] {
  const k = c.check;
  if (!k) return [];
  const out: DomainProblem[] = [];
  if (k.lookupFailed) out.push('lookup_failed');
  if (k.taken) out.push('taken');
  if (k.txt && k.txt !== 'ok') out.push(`txt_${k.txt}`);
  if (k.address && k.address !== 'ok') out.push(`address_${k.address}`);
  return out;
}

/** What the card shows (criteria 2, 7, 10, 14, 16). */
export function domainView(
  row: { domain: string | null; domainSetup: unknown },
  target: DomainTarget | null,
  now: Date = new Date(),
): DomainView {
  const setup = readDomainSetup(row.domainSetup);
  const c = target && setup.claim?.domain !== row.domain ? setup.claim : undefined;
  let live: DomainView['live'] = null;
  if (row.domain) {
    const check = setup.live?.domain === row.domain ? setup.live.check : undefined;
    live = {
      domain: row.domain,
      status: !check?.https ? 'verified' : check.https === 'ok' ? 'active' : 'error',
      problems: httpsProblem(check),
      checkedAt: check?.at ?? null,
    };
  }
  if (!c || !target) return { enabled: target !== null, live, claim: null };
  const late =
    c.verifiedAt !== undefined && now.getTime() - new Date(c.verifiedAt).getTime() > HTTPS_GRACE_MS;
  const blocking = claimProblems(c);
  return {
    enabled: true,
    live,
    claim: {
      domain: c.domain,
      status: !c.verifiedAt ? 'pending' : late || c.check?.taken ? 'error' : 'verified',
      // HTTPS is expected to fail for a while after the domain is verified
      problems: late && !c.check?.taken ? [...blocking, ...httpsProblem(c.check)] : blocking,
      found: c.check?.found ?? [],
      records: claimRecords(c, target),
      root: c.zone === c.domain,
      checkedAt: c.check?.at ?? null,
    },
  };
}

const store = (tx: Tx, p: PanelRecord, setup: DomainSetup) =>
  writePanel(tx, p, { domainSetup: setup.claim || setup.live ? setup : null });

/**
 * Run inside `withTenant(manageCtx(m))`, like every function below that takes a manager.
 * `companyId` says whose domain: a company's, or the agency's when null.
 */
export const getPanelDomain = (tx: Tx, m: Manager, companyId: PanelCompany): Promise<PanelRecord> =>
  panelRecord(tx, m, companyId);

/** Registers a domain; nothing public changes (criteria 1, 5, 6, 8). */
export async function claimDomain(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  input: {
    domain: string;
    token: string;
    zone: string | null;
    requestHost: string;
    targetHost: string;
    now?: Date;
  },
): Promise<void> {
  const domain = normalizeDomain(input.domain);
  const now = input.now ?? new Date();
  const p = await panelRecord(tx, m, companyId, true);
  const setup = readDomainSetup(p.domainSetup);
  if (p.domain === domain || setup.claim?.domain === domain) return;
  if (domain === hostOf(input.requestHost) || domain === hostOf(input.targetHost)) {
    throw new InboxError(422, 'domain_in_use');
  }
  if (await panelForHost(tx, domain)) throw new InboxError(409, 'domain_taken');
  const recent = await tx
    .select({ at: auditLog.createdAt })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.agencyId, m.agencyId),
        // counted apart for the agency and for each company
        companyId
          ? and(eq(auditLog.companyId, companyId), eq(auditLog.action, 'company.domain_verified'))
          : eq(auditLog.action, 'agency.domain_verified'),
        gt(auditLog.createdAt, new Date(now.getTime() - LIMIT_WINDOW_MS)),
      ),
    )
    .orderBy(asc(auditLog.createdAt));
  const frees = recent[recent.length - DOMAIN_LIMIT];
  if (frees) {
    throw new InboxError(429, 'domain_limit', {
      retryAt: new Date(frees.at.getTime() + LIMIT_WINDOW_MS).toISOString(),
    });
  }
  setup.claim = { domain, token: input.token, zone: input.zone, at: now.toISOString() };
  if (!(await writePanelHost(tx, p, { domainSetup: setup }))) {
    throw new InboxError(409, 'domain_taken');
  }
  await audit(tx, m, {
    ...panelTarget(p, { domain }),
    action: companyId ? 'company.domain_requested' : 'agency.domain_requested',
  });
}

/**
 * Sets the domain at once, without the TXT proof: the operator vouches for the host, whose routing
 * and certificate they set up by hand. Only for a super-admin, where registration is off (AD-100).
 */
export async function setDomainByHand(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  input: string,
  requestHost: string,
): Promise<void> {
  const domain = normalizeDomain(input);
  const p = await panelRecord(tx, m, companyId, true);
  if (p.domain === domain) return;
  // neither the host in use becomes a domain, nor is the domain in use taken from under the person
  const here = hostOf(requestHost);
  if (domain === here || p.domain === here) throw new InboxError(422, 'domain_in_use');
  // its own registration goes first: only one that was proven may pass over somebody else's
  await store(tx, p, {});
  if (!(await writePanelHost(tx, p, { domain }))) throw new InboxError(409, 'domain_taken');
  await audit(tx, m, {
    ...panelTarget(p, { from: p.domain, to: domain }),
    action: companyId ? 'company.domain_set' : 'agency.domain_set',
  });
}

/** The claim read under the lock, only while it is still the one that was looked up (break C2). */
async function lockedClaim(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  of: { domain: string; token: string },
) {
  const p = await panelRecord(tx, m, companyId, true);
  const setup = readDomainSetup(p.domainSetup);
  const claim = setup.claim;
  if (!claim || claim.domain !== of.domain || claim.token !== of.token) return null;
  return { p, setup, claim };
}

/**
 * Applies a DNS lookup to the claim it was made for; true when the claim is verified. `null` as
 * the lookup means it failed: the previous results stay (criterion 9).
 */
export async function recordClaimDns(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  of: { domain: string; token: string },
  lookup: { txt: string[]; addresses: string[]; target: string[] } | null,
  now: Date = new Date(),
): Promise<boolean> {
  const r = await lockedClaim(tx, m, companyId, of);
  if (!r) return false;
  const { p, claim, setup } = r;
  const { lookupFailed: _, ...before } = claim.check ?? { at: '' };
  claim.check = lookup
    ? {
        ...before,
        at: now.toISOString(),
        txt: txtResult(lookup.txt, claim.token),
        address: addressResult(lookup.addresses, lookup.target),
        found: lookup.addresses.slice(0, 8),
      }
    : { ...before, at: now.toISOString(), lookupFailed: true };
  if (!claim.verifiedAt && claim.check.txt === 'ok' && claim.check.address === 'ok') {
    claim.verifiedAt = now.toISOString();
    await audit(tx, m, {
      ...panelTarget(p, { domain: claim.domain }),
      action: companyId ? 'company.domain_verified' : 'agency.domain_verified',
    });
  }
  await store(tx, p, setup);
  return claim.verifiedAt !== undefined;
}

/**
 * Applies an HTTPS probe to a verified claim. It goes live, replacing the current domain, only
 * with HTTPS working and both records still right (criteria 7, 10; break C1).
 */
export async function recordClaimHttps(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  of: { domain: string; token: string },
  https: HttpsResult,
  now: Date = new Date(),
): Promise<void> {
  const r = await lockedClaim(tx, m, companyId, of);
  if (!r?.claim.verifiedAt) return;
  const { p, claim, setup } = r;
  const at = now.toISOString();
  const { taken: _, ...before } = claim.check ?? { at };
  claim.check = { ...before, at, https };
  if (https === 'ok' && claim.check.txt === 'ok' && claim.check.address === 'ok') {
    if (await writePanelHost(tx, p, { domain: claim.domain })) {
      await store(tx, p, { live: { domain: claim.domain, check: { at, https } } });
      await audit(tx, m, {
        ...panelTarget(p, { from: p.domain ?? null, to: claim.domain }),
        action: companyId ? 'company.domain_set' : 'agency.domain_set',
      });
      return;
    }
    claim.check.taken = true;
  } else if (https === 'other_site' && (await panelForHost(tx, claim.domain))) {
    // the panel answers there, with the brand of the one that went live first
    claim.check.taken = true;
  }
  await store(tx, p, setup);
}

/** The HTTPS state of the live domain, whoever set it (criterion 10). */
export async function recordLiveHttps(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  domain: string,
  https: HttpsResult,
  now: Date = new Date(),
): Promise<void> {
  const p = await panelRecord(tx, m, companyId, true);
  if (p.domain !== domain) return;
  const setup = readDomainSetup(p.domainSetup);
  setup.live = { domain, check: { at: now.toISOString(), https } };
  await store(tx, p, setup);
}

/** Cancels the claim or removes the live domain, whichever has this name (criterion 18). */
export async function removeDomain(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  input: string,
  requestHost: string,
): Promise<void> {
  const domain = normalizeDomain(input);
  const p = await panelRecord(tx, m, companyId, true);
  const setup = readDomainSetup(p.domainSetup);
  if (p.domain === domain) {
    if (domain === hostOf(requestHost)) throw new InboxError(422, 'domain_in_use');
    delete setup.live;
    await writePanelHost(tx, p, { domain: null });
    await store(tx, p, setup);
    await audit(tx, m, {
      ...panelTarget(p, { from: domain, to: null }),
      action: companyId ? 'company.domain_set' : 'agency.domain_set',
    });
    return;
  }
  if (setup.claim?.domain !== domain) throw new InboxError(404, 'not_found');
  delete setup.claim;
  await store(tx, p, setup);
  await audit(tx, m, {
    ...panelTarget(p, { domain }),
    action: companyId ? 'company.domain_cancelled' : 'agency.domain_cancelled',
  });
}

/** Whether the TLS edge may issue a certificate for this host (criterion 11, door 3). */
export async function tlsAllowed(db: Db | Tx, host: string): Promise<boolean> {
  if (!host) return false;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select tls_allowed_for_host(${host}) as ok`,
  )) as unknown as { ok: boolean }[];
  return rows[0]?.ok === true;
}
