import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { AiError } from './errors.js';

// URL guard for every outbound AI request (13-ai-agents door 4, AD-034). A master types the base
// URL, so the server must never reach the instance's own network through it: Postgres, Redis, S3,
// the api, cloud metadata. Only hostnames the operator lists in `AI_PRIVATE_HOSTS` are exempt.

export const BASE_URL_MAX = 300;

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  // NAT64 and 6to4 carry an IPv4 address that may be private (review 7)
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  // IPv4-compatible (::a.b.c.d, deprecated) is never a public destination
  ['::', 96],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** Whether an IP address is private, loopback, link-local, unspecified, multicast or metadata. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    const lower = address.toLowerCase();
    // IPv4-mapped (::ffff:10.0.0.1), IPv4-translated (::ffff:0:10.0.0.1, 21 criterion 10) and
    // IPv4-compatible forms carry an IPv4 address.
    const mapped = /^::(ffff:(0:)?)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[3]) return blocked.check(mapped[3], 'ipv4');
    const hexMapped = /^::ffff:(?:0:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hexMapped?.[1] && hexMapped[2]) {
      const hi = Number.parseInt(hexMapped[1], 16);
      const lo = Number.parseInt(hexMapped[2], 16);
      return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
    }
    return blocked.check(lower, 'ipv6');
  }
  return true;
}

/** A host as compared with AI_PRIVATE_HOSTS: no brackets, no trailing dots (review 6). */
export const bareHost = (hostname: string) =>
  hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();

/** Parses `AI_PRIVATE_HOSTS` (comma-separated hostnames). */
export function parsePrivateHosts(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((h) => bareHost(h.trim()))
    .filter(Boolean);
}

/**
 * Validates and normalizes a base URL (criteria 6, 8): `https:` only (`http:` too for a listed
 * private host), no user info, query or fragment, at most 300 characters, and an IP-literal host
 * that is not in a blocked range. `refuseHosts`: names that are the installation's own, for a connection of
 * a workspace (AD-151). Returns the URL without a trailing slash.
 */
export function normalizeBaseUrl(
  raw: string,
  privateHosts: readonly string[],
  refuseHosts: readonly string[] = [],
): string {
  const text = raw.trim();
  if (!text || text.length > BASE_URL_MAX) throw new AiError('invalid_url');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new AiError('invalid_url');
  }
  const host = bareHost(url.hostname);
  const isPrivate = privateHosts.includes(host);
  const okScheme = url.protocol === 'https:' || (isPrivate && url.protocol === 'http:');
  if (!okScheme || url.username || url.password || url.search || url.hash || !host) {
    throw new AiError('invalid_url');
  }
  // `new URL` drops an empty `?` or `#`; the raw text still has it.
  if (/[?#]/.test(text)) throw new AiError('invalid_url');
  if (refuseHosts.includes(host)) throw new AiError('blocked_url');
  if (!isPrivate && (host === 'localhost' || host.endsWith('.localhost'))) {
    throw new AiError('blocked_url');
  }
  if (!isPrivate && isIP(host) && isBlockedAddress(host)) throw new AiError('blocked_url');
  return url.toString().replace(/\/+$/, '');
}

/** A DNS lookup that answers only public addresses (or anything for a listed private host). */
export function guardedLookup(
  privateHosts: readonly string[],
  resolve: typeof dnsLookup = dnsLookup,
): LookupFunction {
  return (hostname, options, callback) => {
    const host = bareHost(hostname);
    resolve(host, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = (Array.isArray(addresses) ? addresses : []) as LookupAddress[];
      const allowed = privateHosts.includes(host)
        ? list
        : list.filter((a) => !isBlockedAddress(a.address));
      if (list.length > 0 && allowed.length === 0) {
        return callback(new AiError('blocked_url') as NodeJS.ErrnoException, '', 0);
      }
      if (options.all) return (callback as unknown as AllCallback)(null, allowed);
      const first = allowed[0];
      if (!first) return callback(new Error('ENOTFOUND') as NodeJS.ErrnoException, '', 0);
      callback(null, first.address, first.family);
    });
  };
}

type AllCallback = (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void;

/** Per-request check of the final URL's host (IP literals and localhost names). */
export function assertHostAllowed(url: URL, privateHosts: readonly string[]): void {
  const host = bareHost(url.hostname);
  if (privateHosts.includes(host)) return;
  if (url.protocol !== 'https:') throw new AiError('blocked_url');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new AiError('blocked_url');
  if (isIP(host) && isBlockedAddress(host)) throw new AiError('blocked_url');
}

export const MCP_URL_MAX = 500;

/**
 * An MCP server URL (35-mcp-servers criteria 3, 24): `https:` (`http:` only for a host of
 * `privateHosts`), no user info or fragment, at most 500 characters, a port and a query allowed;
 * `localhost`, a blocked IP literal and any name of `refuseHosts` (`AI_PRIVATE_HOSTS` for a
 * workspace server) are `blocked_url`. Returns the URL as parsed.
 */
export function normalizeMcpUrl(
  raw: string,
  o: { privateHosts: readonly string[]; refuseHosts?: readonly string[] },
): string {
  const text = raw.trim();
  if (!text || text.length > MCP_URL_MAX || /\s/.test(text)) throw new AiError('invalid_url');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new AiError('invalid_url');
  }
  const host = bareHost(url.hostname);
  const isPrivate = o.privateHosts.includes(host);
  const okScheme = url.protocol === 'https:' || (isPrivate && url.protocol === 'http:');
  if (!okScheme || url.username || url.password || url.hash || !host || text.includes('#')) {
    throw new AiError('invalid_url');
  }
  if (!isPrivate) {
    if ((o.refuseHosts ?? []).includes(host)) throw new AiError('blocked_url');
    if (host === 'localhost' || host.endsWith('.localhost')) throw new AiError('blocked_url');
    if (isIP(host) && isBlockedAddress(host)) throw new AiError('blocked_url');
  }
  return url.toString();
}
