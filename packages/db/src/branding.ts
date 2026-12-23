import { and, eq, sql } from 'drizzle-orm';
import { type AuditActor, audit, lockAgency, type Manager, requireAdminOf } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { agencies, companies } from './schema.js';

// White-label (06-white-label, AD-026) of an agency and of each company (80-company-brand, AD-100).
// Rules live here so the tests reach them.

export const DEFAULT_APP_NAME = 'SuperBaileys';
export const DEFAULT_COLOR = '#12805c';
export const LOGO_MAX_BYTES = 512 * 1024;
export const MIN_CONTRAST = 4.5;
export const APP_NAME_MAX = 40;

export type LogoType = 'image/png' | 'image/jpeg' | 'image/webp';
const LOGO_TYPES: readonly LogoType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** `agencies.branding` and `companies.branding` (door 2); absent key = default. */
export interface StoredBranding {
  appName?: string;
  color?: string;
  logo?: { key: string; type: LogoType };
}

/** What `GET /branding` answers: exactly these keys (Must never, PO Q8). */
export interface Brand {
  agencyId: string | null;
  /** The company whose brand or host it is; null for the agency's. */
  companyId: string | null;
  appName: string;
  color: string;
  logoUrl: string | null;
  pinned: boolean;
}

/** What a manager reads and edits in the "Brand" tab, of the agency or of a company. */
export interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
  /** What shows where nothing is set. */
  inherited: { appName: string; color: string; logoUrl: string | null };
}

/** Whose brand and domain: a company's, or the agency's when null (AD-100). */
export type PanelCompany = string | null;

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

/** `/api/branding/logo/<agencyId>` or `/company/<companyId>`, `?v=<uuid of the key>` (door 4). */
export function logoUrl(
  agencyId: string,
  companyId: PanelCompany,
  logo: StoredBranding['logo'],
): string | null {
  if (!logo) return null;
  const v = logo.key.split('/').pop() ?? '';
  const of = companyId ? `company/${companyId}` : agencyId;
  return `/api/branding/logo/${of}?v=${encodeURIComponent(v)}`;
}

export const logoKey = (agencyId: string, companyId: PanelCompany, id: string) =>
  `branding/${agencyId}/${companyId ? `${companyId}/` : ''}${id}`;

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

/** An agency's panel, or a company's: ids and brands only (80-company-brand door 2). */
interface PanelRow {
  agency_id: string;
  company_id: string | null;
  company_name: string | null;
  company_branding: unknown;
  agency_branding: unknown;
}

/** Whose domain `host` is, through `panel_for_host`; whatever its status, so it stays pinned. */
export async function panelForHost(db: Db | Tx, host: string): Promise<PanelRow | null> {
  if (!host) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select * from panel_for_host(${host})`,
  )) as unknown as PanelRow[];
  return rows[0] ?? null;
}

/** A company's brand and its agency's, through `panel_for_company`. */
async function panelForCompany(db: Db | Tx, companyId: string): Promise<PanelRow | null> {
  if (!UUID.test(companyId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select * from panel_for_company(${companyId}::uuid)`,
  )) as unknown as PanelRow[];
  return rows[0] ?? null;
}

/** The agency's brand, through `branding_for_agency` (door 3). */
async function panelForAgency(db: Db | Tx, agencyId: string): Promise<PanelRow | null> {
  if (!UUID.test(agencyId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select agency_id, branding from branding_for_agency(${agencyId}::uuid)`,
  )) as unknown as { agency_id: string; branding: unknown }[];
  const r = rows[0];
  return r
    ? {
        agency_id: r.agency_id,
        company_id: null,
        company_name: null,
        company_branding: null,
        agency_branding: r.branding,
      }
    : null;
}

/** The logo file of an agency or of a company, never the inherited one. */
export async function storedLogo(
  db: Db | Tx,
  of: { agencyId: string } | { companyId: string },
): Promise<StoredBranding['logo'] | null> {
  const row =
    'companyId' in of
      ? await panelForCompany(db, of.companyId)
      : await panelForAgency(db, of.agencyId);
  if (!row) return null;
  return readBranding('companyId' in of ? row.company_branding : row.agency_branding).logo ?? null;
}

/** What a host pins requests to (AD-026, AD-100): an agency, and one company of it or all. */
export interface PanelPin {
  agencyId: string;
  companyId: PanelCompany;
}

/** The pin of a host, or null for the main host. */
export async function pinnedPanel(db: Db | Tx, host: string): Promise<PanelPin | null> {
  const row = await panelForHost(db, host);
  return row ? { agencyId: row.agency_id, companyId: row.company_id } : null;
}

/**
 * What a panel shows (80-company-brand criterion 3): the colour is the company's or the agency's;
 * name and logo go together, so one's name never stands beside the other's logo.
 */
function effective(row: PanelRow | null): {
  appName: string;
  color: string;
  logoUrl: string | null;
} {
  const agency = readBranding(row?.agency_branding);
  const own = row?.company_id ? readBranding(row.company_branding) : {};
  const color = own.color ?? agency.color ?? DEFAULT_COLOR;
  if (row?.company_id && (own.appName || own.logo)) {
    return {
      appName: own.appName ?? row.company_name ?? DEFAULT_APP_NAME,
      color,
      logoUrl: logoUrl(row.agency_id, row.company_id, own.logo),
    };
  }
  return {
    appName: agency.appName ?? DEFAULT_APP_NAME,
    color,
    logoUrl: row ? logoUrl(row.agency_id, null, agency.logo) : null,
  };
}

const toBrand = (row: PanelRow | null, pinned: boolean): Brand => ({
  agencyId: row?.agency_id ?? null,
  companyId: row?.company_id ?? null,
  ...effective(row),
  pinned,
});

export const defaultBrand = (): Brand => toBrand(null, false);

/** The company whose brand a person sees after signing in: their only one, never a master's. */
export const brandCompany = (access: {
  isMaster: boolean;
  companies: readonly { id: string }[];
}): PanelCompany =>
  !access.isMaster && access.companies.length === 1 ? (access.companies[0]?.id ?? null) : null;

/**
 * Which brand a request gets (06-white-label criteria 1, 2, 17; 80-company-brand 4, 6): the company
 * whose domain is the host, else the session's (its only company, or its active agency), else the
 * agency whose domain is the host, else the default.
 */
export async function resolveBrand(
  db: Db,
  input: { host: string; activeAgencyId: string | null; companyId?: PanelCompany },
): Promise<Brand> {
  const hostRow = await panelForHost(db, input.host);
  const pinned = hostRow !== null;
  if (hostRow?.company_id) return toBrand(hostRow, pinned);
  if (input.companyId) {
    const row = await panelForCompany(db, input.companyId);
    if (row) return toBrand(row, pinned);
  }
  if (input.activeAgencyId && hostRow?.agency_id !== input.activeAgencyId) {
    const row = await panelForAgency(db, input.activeAgencyId);
    if (row) return toBrand(row, pinned);
  }
  return toBrand(hostRow, pinned);
}

/** The brand of an agency, or of its company, for pages that know it from a token (criterion 23). */
export async function brandOfPanel(db: Db | Tx, pin: PanelPin): Promise<Brand> {
  const row = pin.companyId
    ? await panelForCompany(db, pin.companyId)
    : await panelForAgency(db, pin.agencyId);
  return toBrand(row, false);
}

// ------------------------------------------------------------------ settings

/** The agency's panel is the master's; a company's is its admins' too (80-company-brand 2). */
export function requirePanel(m: Manager, companyId: PanelCompany): void {
  if (companyId === null) {
    if (!m.isMaster) throw new InboxError(403, 'forbidden');
  } else requireAdminOf(m, companyId);
}

/** The agency's or a company's brand and domain, for whoever may edit them. */
export interface PanelRecord {
  agencyId: string;
  companyId: PanelCompany;
  companyName: string | null;
  branding: unknown;
  agencyBranding: unknown;
  domain: string | null;
  domainSetup: unknown;
}

/**
 * Run inside `withTenant(manageCtx(m))`: 403 for who may not edit it, 404 when it is not there.
 * `lock` takes the agency, then the company, as accepting an invitation does.
 */
export async function panelRecord(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  lock = false,
): Promise<PanelRecord> {
  requirePanel(m, companyId);
  const [a] = lock
    ? [await lockAgency(tx, m.agencyId)]
    : await tx.select().from(agencies).where(eq(agencies.id, m.agencyId));
  if (!a) throw new InboxError(404, 'not_found');
  if (companyId === null) {
    return {
      agencyId: a.id,
      companyId,
      companyName: null,
      branding: a.branding,
      agencyBranding: a.branding,
      domain: a.domain,
      domainSetup: a.domainSetup,
    };
  }
  const q = tx
    .select()
    .from(companies)
    .where(and(eq(companies.id, companyId), eq(companies.agencyId, m.agencyId)));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw new InboxError(404, 'not_found');
  return {
    agencyId: a.id,
    companyId,
    companyName: c.name,
    branding: c.branding,
    agencyBranding: a.branding,
    domain: c.domain,
    domainSetup: c.domainSetup,
  };
}

type PanelChange = { branding?: StoredBranding; domain?: string | null; domainSetup?: unknown };

export async function writePanel(tx: Tx, pin: PanelPin, change: PanelChange): Promise<void> {
  const set = { ...change, updatedAt: new Date() };
  if (pin.companyId === null) {
    await tx.update(agencies).set(set).where(eq(agencies.id, pin.agencyId));
  } else await tx.update(companies).set(set).where(eq(companies.id, pin.companyId));
}

/** The common part of an audit row about a panel; `detail.company` names the company. */
export const panelTarget = (p: PanelRecord, detail: Record<string, unknown>) => ({
  agencyId: p.agencyId,
  companyId: p.companyId,
  targetType: p.companyId ? 'company' : 'agency',
  targetId: p.companyId ?? p.agencyId,
  detail: p.companyId ? { ...detail, company: p.companyName } : detail,
});

function settingsOf(p: PanelRecord): BrandingSettings {
  const b = readBranding(p.branding);
  const agency = p.companyId ? readBranding(p.agencyBranding) : {};
  return {
    appName: b.appName ?? null,
    color: b.color ?? null,
    logoUrl: logoUrl(p.agencyId, p.companyId, b.logo),
    domain: p.domain ?? null,
    inherited: {
      appName: (p.companyId && b.logo ? p.companyName : agency.appName) ?? DEFAULT_APP_NAME,
      color: agency.color ?? DEFAULT_COLOR,
      logoUrl: p.companyId ? logoUrl(p.agencyId, null, agency.logo) : null,
    },
  };
}

/** Run inside `withTenant(manageCtx(m))`. */
export async function getBrandingSettings(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
): Promise<BrandingSettings> {
  return settingsOf(await panelRecord(tx, m, companyId));
}

async function writeBranding(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
  change: (b: StoredBranding) => StoredBranding,
  detail: (from: StoredBranding, to: StoredBranding) => Record<string, unknown>,
): Promise<{ settings: BrandingSettings; previous: StoredBranding }> {
  const p = await panelRecord(tx, m, companyId, true);
  const from = readBranding(p.branding);
  const to = change({ ...from });
  await writePanel(tx, p, { branding: to });
  await audit(tx, m, {
    ...panelTarget(p, detail(from, to)),
    action: companyId ? 'company.branding_updated' : 'agency.branding_updated',
  });
  return { settings: settingsOf({ ...p, branding: to }), previous: from };
}

/** Name and colour (criterion 3); `null` removes a key. */
export async function updateBranding(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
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
    companyId,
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
  companyId: PanelCompany,
  logo: { key: string; type: LogoType },
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    m,
    companyId,
    (b) => ({ ...b, logo }),
    () => ({ logo: 'set' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/** Removes the logo; returns its key to delete (criterion 11). */
export async function clearLogo(
  tx: Tx,
  m: Manager,
  companyId: PanelCompany,
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    m,
    companyId,
    (b) => {
      delete b.logo;
      return b;
    },
    () => ({ logo: 'removed' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/**
 * Writes the domain or the registration of an agency or of a company; false when another one holds
 * the host. The trigger `panel_domain_unique` decides over both tables (AD-100, AD-123).
 */
export async function writePanelHost(
  tx: Tx,
  pin: PanelPin,
  change: { domain: string | null } | { domainSetup: unknown },
): Promise<boolean> {
  try {
    // A nested transaction: postgres.js fails the outer one on any error inside it, even a caught
    // one, unless it happened in its own savepoint.
    await tx.transaction((sp) => writePanel(sp, pin, change));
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
  // The operator vouches for this host, so a pending claim of the same one is settled; first, because
  // only a proven one may pass over somebody else's.
  await tx
    .update(agencies)
    .set({ domainSetup: sql`${agencies.domainSetup} - 'claim'` })
    .where(sql`${agencies.id} = ${id} and ${agencies.domainSetup}->'claim'->>'domain' = ${domain}`);
  if (!(await writePanelHost(tx, { agencyId: id, companyId: null }, { domain })))
    throw new InboxError(409, 'domain_taken');
  await audit(tx, actor, {
    agencyId: id,
    action: 'agency.domain_set',
    targetType: 'agency',
    targetId: id,
    detail: { from: a.domain ?? null, to: domain },
  });
}
