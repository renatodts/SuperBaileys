import { eq, sql } from 'drizzle-orm';
import { type AuditActor, audit, lockAgency, type Manager } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { agencies } from './schema.js';

// White-label (06-white-label, AD-026). Rules live here so the tests reach them.

export const DEFAULT_APP_NAME = 'SuperBaileys';
export const DEFAULT_COLOR = '#12805c';
export const LOGO_MAX_BYTES = 512 * 1024;
export const MIN_CONTRAST = 4.5;
export const APP_NAME_MAX = 40;

export type LogoType = 'image/png' | 'image/jpeg' | 'image/webp';
const LOGO_TYPES: readonly LogoType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** `agencies.branding` (door 2); absent key = default. */
export interface StoredBranding {
  appName?: string;
  color?: string;
  logo?: { key: string; type: LogoType };
}

/** What `GET /branding` answers: exactly these keys (Must never, PO Q8). */
export interface Brand {
  agencyId: string | null;
  appName: string;
  color: string;
  logoUrl: string | null;
  pinned: boolean;
}

/** What a master reads and edits in the "Marca" tab. */
export interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
}

const HEX = /^#[0-9a-f]{6}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG contrast ratio of `#rrggbb` against white. */
export function contrastWithWhite(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const l =
    0.2126 * channel((n >> 16) & 255) +
    0.7152 * channel((n >> 8) & 255) +
    0.0722 * channel(n & 255);
  return 1.05 / (l + 0.05);
}

/** `#RRGGBB` -> `#rrggbb`; anything else 400; too light 422 `low_contrast` (criteria 3, 4). */
export function parseColor(input: string): string {
  const c = input.trim().toLowerCase();
  if (!HEX.test(c)) throw new InboxError(400, 'invalid_request');
  if (contrastWithWhite(c) < MIN_CONTRAST) throw new InboxError(422, 'low_contrast');
  return c;
}

/** Trimmed, 1-40 characters (criterion 3). */
export function parseAppName(input: string): string {
  const n = input.trim();
  if (n.length < 1 || [...n].length > APP_NAME_MAX) throw new InboxError(400, 'invalid_request');
  return n;
}

/** The stored brand read tolerantly: a malformed key counts as absent (criterion 21). */
export function readBranding(raw: unknown): StoredBranding {
  const out: StoredBranding = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.appName === 'string' && r.appName.trim()) out.appName = r.appName;
  if (typeof r.color === 'string' && HEX.test(r.color)) out.color = r.color;
  const logo = r.logo as { key?: unknown; type?: unknown } | undefined;
  if (
    logo &&
    typeof logo.key === 'string' &&
    typeof logo.type === 'string' &&
    (LOGO_TYPES as readonly string[]).includes(logo.type)
  ) {
    out.logo = { key: logo.key, type: logo.type as LogoType };
  }
  return out;
}

/** `/api/branding/logo/<agencyId>?v=<uuid of the key>` (door 4). */
export function logoUrl(agencyId: string, logo: StoredBranding['logo']): string | null {
  if (!logo) return null;
  const v = logo.key.split('/').pop() ?? '';
  return `/api/branding/logo/${agencyId}?v=${encodeURIComponent(v)}`;
}

export const logoKey = (agencyId: string, id: string) => `branding/${agencyId}/${id}`;

/** PNG, JPEG or WebP by magic bytes, whatever the declared type (criterion 10). */
export function sniffImage(buf: Uint8Array): LogoType | null {
  const b = buf;
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b.length >= 12 &&
    String.fromCharCode(b[0] ?? 0, b[1] ?? 0, b[2] ?? 0, b[3] ?? 0) === 'RIFF' &&
    String.fromCharCode(b[8] ?? 0, b[9] ?? 0, b[10] ?? 0, b[11] ?? 0) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A bare host name (door 1, criterion 15): trimmed, lower-case, one trailing dot dropped; two or
 * more labels, the last alphabetic; no scheme, path, port or IP. Invalid -> 400 `invalid_domain`.
 */
export function normalizeDomain(input: string): string {
  let d = input.trim().toLowerCase();
  if (d.endsWith('.')) d = d.slice(0, -1);
  const labels = d.split('.');
  const last = labels[labels.length - 1] ?? '';
  if (
    d.length < 4 ||
    d.length > 253 ||
    labels.length < 2 ||
    !labels.every((l) => LABEL.test(l)) ||
    !/^[a-z]{2,63}$/.test(last)
  ) {
    throw new InboxError(400, 'invalid_domain');
  }
  return d;
}

/** The host of a request header value: lower-case, port and trailing dot removed; '' if none. */
export function hostOf(header: string | undefined | null): string {
  let h = String(header ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) return h; // IPv6 literal: never an agency domain
  h = h.replace(/:\d+$/, '');
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

interface BrandRow {
  agency_id: string;
  branding: unknown;
}

/** The agency whose domain is `host`, through `branding_for_host` (door 3). */
export async function brandForHost(db: Db | Tx, host: string): Promise<BrandRow | null> {
  if (!host) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select agency_id, branding from branding_for_host(${host})`,
  )) as unknown as BrandRow[];
  return rows[0] ?? null;
}

/** The agency's brand, through `branding_for_agency` (door 3). */
export async function brandForAgency(db: Db | Tx, agencyId: string): Promise<BrandRow | null> {
  if (!UUID.test(agencyId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select agency_id, branding from branding_for_agency(${agencyId}::uuid)`,
  )) as unknown as BrandRow[];
  return rows[0] ?? null;
}

/** The agency a host pins requests to (AD-026), or null for the main host. */
export async function pinnedAgency(db: Db | Tx, host: string): Promise<string | null> {
  return (await brandForHost(db, host))?.agency_id ?? null;
}

function toBrand(row: BrandRow | null, pinned: boolean): Brand {
  const b = readBranding(row?.branding);
  return {
    agencyId: row?.agency_id ?? null,
    appName: b.appName ?? DEFAULT_APP_NAME,
    color: b.color ?? DEFAULT_COLOR,
    logoUrl: row ? logoUrl(row.agency_id, b.logo) : null,
    pinned,
  };
}

export const defaultBrand = (): Brand => toBrand(null, false);

/**
 * Which brand a request gets (criteria 1, 2, 17): the session's active agency when there is one,
 * else the agency whose domain is the host, else the default.
 */
export async function resolveBrand(
  db: Db,
  input: { host: string; activeAgencyId: string | null },
): Promise<Brand> {
  const hostRow = await brandForHost(db, input.host);
  const pinned = hostRow !== null;
  if (input.activeAgencyId) {
    const row =
      hostRow?.agency_id === input.activeAgencyId
        ? hostRow
        : await brandForAgency(db, input.activeAgencyId);
    if (row) return toBrand(row, pinned);
  }
  return toBrand(hostRow, pinned);
}

/** The brand of an agency for pages that know it from a token (criterion 23). */
export async function brandOfAgency(db: Db | Tx, agencyId: string): Promise<Brand> {
  return toBrand(await brandForAgency(db, agencyId), false);
}

function requireMaster(m: Manager): void {
  if (!m.isMaster) throw new InboxError(403, 'forbidden');
}

function settingsOf(row: typeof agencies.$inferSelect): BrandingSettings {
  const b = readBranding(row.branding);
  return {
    appName: b.appName ?? null,
    color: b.color ?? null,
    logoUrl: logoUrl(row.id, b.logo),
    domain: row.domain ?? null,
  };
}

/** Run inside `withTenant(manageCtx(m))`. */
export async function getBrandingSettings(tx: Tx, m: Manager): Promise<BrandingSettings> {
  requireMaster(m);
  const [row] = await tx.select().from(agencies).where(eq(agencies.id, m.agencyId));
  if (!row) throw new InboxError(404, 'not_found');
  return settingsOf(row);
}

async function writeBranding(
  tx: Tx,
  m: Manager,
  change: (b: StoredBranding) => StoredBranding,
  detail: (from: StoredBranding, to: StoredBranding) => Record<string, unknown>,
): Promise<{ settings: BrandingSettings; previous: StoredBranding }> {
  requireMaster(m);
  const a = await lockAgency(tx, m.agencyId);
  const from = readBranding(a.branding);
  const to = change({ ...from });
  const [row] = await tx
    .update(agencies)
    .set({ branding: to, updatedAt: new Date() })
    .where(eq(agencies.id, m.agencyId))
    .returning();
  if (!row) throw new InboxError(404, 'not_found');
  await audit(tx, m, {
    agencyId: m.agencyId,
    action: 'agency.branding_updated',
    targetType: 'agency',
    targetId: m.agencyId,
    detail: detail(from, to),
  });
  return { settings: settingsOf(row), previous: from };
}

/** Name and colour (criterion 3); `null` removes a key. */
export async function updateBranding(
  tx: Tx,
  m: Manager,
  input: { appName?: string | null; color?: string | null },
): Promise<BrandingSettings> {
  const appName =
    input.appName === undefined || input.appName === null
      ? input.appName
      : parseAppName(input.appName);
  const color =
    input.color === undefined || input.color === null ? input.color : parseColor(input.color);
  const r = await writeBranding(
    tx,
    m,
    (b) => {
      if (appName === null) delete b.appName;
      else if (appName !== undefined) b.appName = appName;
      if (color === null) delete b.color;
      else if (color !== undefined) b.color = color;
      return b;
    },
    (from, to) => ({
      from: { appName: from.appName ?? null, color: from.color ?? null },
      to: { appName: to.appName ?? null, color: to.color ?? null },
    }),
  );
  return r.settings;
}

/** Points the brand at a stored logo; returns the previous key to delete (criterion 9). */
export async function setLogo(
  tx: Tx,
  m: Manager,
  logo: { key: string; type: LogoType },
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    m,
    (b) => ({ ...b, logo }),
    () => ({ logo: 'set' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/** Removes the logo; returns its key to delete (criterion 11). */
export async function clearLogo(
  tx: Tx,
  m: Manager,
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    m,
    (b) => {
      delete b.logo;
      return b;
    },
    () => ({ logo: 'removed' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/** Writes `agencies.domain`; false when another agency holds it (the unique index decides). */
export async function writeAgencyDomain(
  tx: Tx,
  id: string,
  domain: string | null,
): Promise<boolean> {
  try {
    // A nested transaction: postgres.js fails the outer one on any error inside it, even a caught
    // one, unless it happened in its own savepoint.
    await tx.transaction((sp) =>
      sp.update(agencies).set({ domain, updatedAt: new Date() }).where(eq(agencies.id, id)),
    );
    return true;
  } catch (err) {
    if (
      (err as { code?: string }).code === '23505' ||
      (err as { cause?: { code?: string } }).cause?.code === '23505'
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * Super-admin: sets or clears an agency's domain (criteria 15, 16). Owner transaction.
 * `requestHost` is the host the super-admin is using; it can never become an agency domain.
 */
export async function setAgencyDomain(
  tx: Tx,
  actor: AuditActor,
  id: string,
  input: string | null,
  requestHost: string,
): Promise<void> {
  const a = await lockAgency(tx, id);
  const domain = input === null || input.trim() === '' ? null : normalizeDomain(input);
  if (domain !== null && domain === hostOf(requestHost)) {
    throw new InboxError(422, 'domain_in_use');
  }
  if ((a.domain ?? null) === domain) return;
  if (domain !== null) {
    const [taken] = await tx
      .select({ id: agencies.id })
      .from(agencies)
      .where(sql`lower(${agencies.domain}) = ${domain} and ${agencies.id} <> ${id}`);
    if (taken) throw new InboxError(409, 'domain_taken');
  }
  if (!(await writeAgencyDomain(tx, id, domain))) throw new InboxError(409, 'domain_taken');
  // The operator vouches for this host, so a pending claim of the same one is settled.
  await tx
    .update(agencies)
    .set({ domainSetup: sql`${agencies.domainSetup} - 'claim'` })
    .where(sql`${agencies.id} = ${id} and ${agencies.domainSetup}->'claim'->>'domain' = ${domain}`);
  await audit(tx, actor, {
    agencyId: id,
    action: 'agency.domain_set',
    targetType: 'agency',
    targetId: id,
    detail: { from: a.domain ?? null, to: domain },
  });
}
