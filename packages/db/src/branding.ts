import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { type AuditActor, audit, lockAgency, type Manager, requireAdminOf } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { agencies, companies, instanceSettings } from './schema.js';

// White-label (06-white-label, AD-026) of the platform and of each company (80-company-brand, AD-100;
// 118-workspaces-only). Rules live here so the tests reach them. An agency has none any more: only its
// old domain shows its old brand, until somebody says which company the domain is for.

export const DEFAULT_APP_NAME = 'SuperBaileys';
export const DEFAULT_COLOR = '#12805c';
export const LOGO_MAX_BYTES = 512 * 1024;
export const MIN_CONTRAST = 4.5;
export const APP_NAME_MAX = 40;

export type LogoType = 'image/png' | 'image/jpeg' | 'image/webp';
const LOGO_TYPES: readonly LogoType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** `instance_settings.branding` and `companies.branding` (door 2); absent key = default. */
export interface StoredBranding {
  appName?: string;
  color?: string;
  logo?: { key: string; type: LogoType };
}

/** What `GET /branding` answers: exactly these keys (Must never, PO Q8). */
export interface Brand {
  agencyId: string | null;
  /** The company whose brand or host it is; null for the default. */
  companyId: string | null;
  appName: string;
  color: string;
  logoUrl: string | null;
  pinned: boolean;
}

/** What is read and edited in the "Brand" tab of a company, or as the platform's default. */
export interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
  /** What shows where nothing is set. */
  inherited: { appName: string; color: string; logoUrl: string | null };
}

/** Whose brand: a company's, or the platform's default when null. */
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

/** Whose logo it is: `default`, `company/<id>`, or the id of an agency with a domain (door 4). */
export function logoUrl(of: string, logo: StoredBranding['logo']): string | null {
  if (!logo) return null;
  const v = logo.key.split('/').pop() ?? '';
  return `/api/branding/logo/${of}?v=${encodeURIComponent(v)}`;
}

/** Under the company's own prefix, which its erasure deletes. */
export const logoKey = (of: { agencyId: string; companyId: string } | null, id: string) =>
  of ? `branding/${of.agencyId}/${of.companyId}/${id}` : `branding/default/${id}`;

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

/** A company's panel, or an agency's old domain: ids and brands (80-company-brand door 2). */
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

/** The logo of an agency's old domain, through `branding_for_agency` (door 3). */
async function agencyLogo(db: Db | Tx, agencyId: string): Promise<StoredBranding['logo'] | null> {
  if (!UUID.test(agencyId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select agency_id, branding from branding_for_agency(${agencyId}::uuid)`,
  )) as unknown as { agency_id: string; branding: unknown }[];
  return readBranding(rows[0]?.branding).logo ?? null;
}

/** The platform's brand; in Personal also its one company, whose brand shows before signing in. */
async function platformBrand(
  db: Db | Tx,
): Promise<{ branding: StoredBranding; only: PanelRow | null }> {
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select * from default_brand()`,
  )) as unknown as (Omit<PanelRow, 'agency_branding'> & { branding: unknown })[];
  const r = rows[0];
  return {
    branding: readBranding(r?.branding),
    only: r?.company_id ? { ...r, agency_branding: null } : null,
  };
}

/** The logo file of the default brand, of a company or of an agency; never the inherited one. */
export async function storedLogo(
  db: Db | Tx,
  of: 'default' | { agencyId: string } | { companyId: string },
): Promise<StoredBranding['logo'] | null> {
  if (of === 'default') return (await platformBrand(db)).branding.logo ?? null;
  if ('agencyId' in of) return agencyLogo(db, of.agencyId);
  return readBranding((await panelForCompany(db, of.companyId))?.company_branding).logo ?? null;
}

/**
 * Whether a brand still shows this file. An update gave the companies of an agency its logo, so more
 * than one may until `ownLogos` ran. Owner connection.
 */
export async function logoInUse(tx: Tx, key: string): Promise<boolean> {
  const rows = (await tx.execute<Record<string, unknown>>(sql`
    select 1 from (
      select branding from companies union all select branding from agencies
      union all select branding from instance_settings
    ) b where b.branding->'logo'->>'key' = ${key} limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/**
 * Gives a file of its own to each company, and to the default brand, whose logo is another's too: the
 * version before deletes the file of the logo it changes. Owner connection, at each boot of the api;
 * `copy` stores the object under a new key and says whether it could; the next boot tries again. With
 * the file `missing`, the brand shows its name alone, never a broken image.
 */
export async function ownLogos(
  db: Db,
  copy: (from: string, to: string, type: LogoType) => Promise<boolean | 'missing'>,
  newId: () => string,
): Promise<number> {
  const prefix = (c: { agencyId: string; id: string }) => logoKey({ ...c, companyId: c.id }, '');
  const list = await db
    .select({ id: companies.id, agencyId: companies.agencyId, branding: companies.branding })
    .from(companies);
  const [platform] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, 1));
  const shared = [
    ...list.map((c) => ({
      companyId: c.id as PanelCompany,
      of: c,
      own: prefix(c),
      raw: c.branding,
    })),
    { companyId: null, of: null, own: logoKey(null, ''), raw: platform?.branding },
  ].flatMap((o) => {
    const logo = readBranding(o.raw).logo;
    return logo && !logo.key.startsWith(o.own) ? [{ ...o, logo }] : [];
  });
  let done = 0;
  for (const { companyId, of, logo } of shared) {
    const key = logoKey(of && { agencyId: of.agencyId, companyId: of.id }, newId());
    const copied = await copy(logo.key, key, logo.type);
    if (!copied) continue;
    const table = companyId ? companies : instanceSettings;
    // only while it is still that logo
    const changed = await db
      .update(table)
      .set({
        branding:
          copied === 'missing'
            ? sql`${table.branding} - 'logo'`
            : sql`jsonb_set(${table.branding}, '{logo,key}', to_jsonb(${key}::text))`,
      })
      .where(
        and(
          companyId ? eq(companies.id, companyId) : eq(instanceSettings.id, 1),
          sql`${table.branding}->'logo'->>'key' = ${logo.key}`,
        ),
      )
      .returning({ id: table.id });
    done += changed.length;
  }
  return done;
}

/** What a host pins requests to (AD-026, AD-100): one company, or an agency's on its old domain. */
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
 * What a panel shows (80-company-brand criterion 3): the colour is the company's or the default; name
 * and logo go together, so one's name never stands beside the other's logo.
 */
function effective(
  row: PanelRow | null,
  platform: StoredBranding,
): { appName: string; color: string; logoUrl: string | null } {
  const own = readBranding(row?.company_id ? row.company_branding : row?.agency_branding);
  const color = own.color ?? platform.color ?? DEFAULT_COLOR;
  if (own.appName || own.logo) {
    return {
      appName: own.appName ?? row?.company_name ?? DEFAULT_APP_NAME,
      color,
      logoUrl: logoUrl(
        row?.company_id ? `company/${row.company_id}` : `${row?.agency_id}`,
        own.logo,
      ),
    };
  }
  return {
    appName: platform.appName ?? DEFAULT_APP_NAME,
    color,
    logoUrl: logoUrl('default', platform.logo),
  };
}

const toBrand = (row: PanelRow | null, platform: StoredBranding, pinned: boolean): Brand => ({
  agencyId: row?.agency_id ?? null,
  companyId: row?.company_id ?? null,
  ...effective(row, platform),
  pinned,
});

/** The company whose brand a person sees after signing in: their only one, never a master's. */
export const brandCompany = (access: {
  isMaster: boolean;
  companies: readonly { id: string }[];
}): PanelCompany =>
  !access.isMaster && access.companies.length === 1 ? (access.companies[0]?.id ?? null) : null;

/**
 * Which brand a request gets (06-white-label criteria 1, 2, 17; 80-company-brand 4, 6): the company
 * whose domain is the host, else the session's only company, else the agency whose old domain is the
 * host, else the default.
 */
export async function resolveBrand(
  db: Db,
  input: { host: string; companyId?: PanelCompany },
): Promise<Brand> {
  const [hostRow, platform] = await Promise.all([panelForHost(db, input.host), platformBrand(db)]);
  const pinned = hostRow !== null;
  const mine =
    !hostRow?.company_id && input.companyId ? await panelForCompany(db, input.companyId) : null;
  return toBrand(mine ?? hostRow ?? platform.only, platform.branding, pinned);
}

/** The brand of a company, or the default, for pages that know it from a token (criterion 23). */
export async function brandOfPanel(db: Db | Tx, companyId: PanelCompany): Promise<Brand> {
  const platform = await platformBrand(db);
  const row = companyId ? await panelForCompany(db, companyId) : platform.only;
  return toBrand(row, platform.branding, false);
}

// ------------------------------------------------------------------ settings

/** A company's brand and domain, for its admins and the masters (80-company-brand 2). */
export interface PanelRecord {
  agencyId: string;
  companyId: string;
  companyName: string;
  branding: unknown;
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
  companyId: string,
  lock = false,
): Promise<PanelRecord> {
  requireAdminOf(m, companyId);
  if (lock) await lockAgency(tx, m.agencyId);
  const q = tx
    .select()
    .from(companies)
    .where(and(eq(companies.id, companyId), eq(companies.agencyId, m.agencyId)));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw new InboxError(404, 'not_found');
  return {
    agencyId: c.agencyId,
    companyId,
    companyName: c.name,
    branding: c.branding,
    domain: c.domain,
    domainSetup: c.domainSetup,
  };
}

type PanelChange = { branding?: StoredBranding; domain?: string | null; domainSetup?: unknown };

export async function writePanel(tx: Tx, companyId: string, change: PanelChange): Promise<void> {
  await tx
    .update(companies)
    .set({ ...change, updatedAt: new Date() })
    .where(eq(companies.id, companyId));
}

/** The common part of an audit row about a panel; `detail.company` names the company. */
export const panelTarget = (
  p: Pick<PanelRecord, 'agencyId' | 'companyId' | 'companyName'>,
  detail: Record<string, unknown>,
) => ({
  agencyId: p.agencyId,
  companyId: p.companyId,
  targetType: 'company',
  targetId: p.companyId,
  detail: { ...detail, company: p.companyName },
});

function settingsOf(p: PanelRecord | null, raw: unknown, platform: StoredBranding) {
  const b = readBranding(raw);
  const over = p ? platform : {};
  return {
    appName: b.appName ?? null,
    color: b.color ?? null,
    logoUrl: logoUrl(p ? `company/${p.companyId}` : 'default', b.logo),
    domain: p?.domain ?? null,
    inherited: {
      appName: (p && b.logo ? p.companyName : over.appName) ?? DEFAULT_APP_NAME,
      color: over.color ?? DEFAULT_COLOR,
      logoUrl: logoUrl('default', over.logo),
    },
  } satisfies BrandingSettings;
}

/** Whose brand is changed: a company's by one of its managers, or the default by the super-admin. */
export type BrandEditor =
  | { m: Manager; companyId: string }
  /** The route has checked the super-admin; only the owner connection can write it. */
  | { platform: AuditActor };

/** Run inside `withTenant(manageCtx(m))`, or in an owner transaction for the platform. */
export async function getBrandingSettings(tx: Tx, by: BrandEditor): Promise<BrandingSettings> {
  const { branding: platform } = await platformBrand(tx);
  if ('platform' in by) return settingsOf(null, platform, platform);
  const p = await panelRecord(tx, by.m, by.companyId);
  return settingsOf(p, p.branding, platform);
}

async function writeBranding(
  tx: Tx,
  by: BrandEditor,
  change: (b: StoredBranding) => StoredBranding,
  detail: (from: StoredBranding, to: StoredBranding) => Record<string, unknown>,
): Promise<{ settings: BrandingSettings; previous: StoredBranding }> {
  if ('platform' in by) {
    await tx.insert(instanceSettings).values({ id: 1 }).onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.id, 1))
      .for('update');
    const from = readBranding(row?.branding);
    const to = change({ ...from });
    await tx
      .update(instanceSettings)
      .set({ branding: to, updatedAt: new Date() })
      .where(eq(instanceSettings.id, 1));
    await audit(tx, by.platform, {
      agencyId: null,
      action: 'instance.branding_updated',
      targetType: 'instance',
      detail: detail(from, to),
    });
    return { settings: settingsOf(null, to, to), previous: from };
  }
  const p = await panelRecord(tx, by.m, by.companyId, true);
  const from = readBranding(p.branding);
  const to = change({ ...from });
  await writePanel(tx, by.companyId, { branding: to });
  await audit(tx, by.m, {
    ...panelTarget(p, detail(from, to)),
    action: 'company.branding_updated',
  });
  const { branding: platform } = await platformBrand(tx);
  return { settings: settingsOf(p, to, platform), previous: from };
}

/** Name and colour (criterion 3); `null` removes a key. */
export async function updateBranding(
  tx: Tx,
  by: BrandEditor,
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
    by,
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
  by: BrandEditor,
  logo: { key: string; type: LogoType },
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    by,
    (b) => ({ ...b, logo }),
    () => ({ logo: 'set' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/** Removes the logo; returns its key to delete (criterion 11). */
export async function clearLogo(
  tx: Tx,
  by: BrandEditor,
): Promise<{ settings: BrandingSettings; previousKey: string | null }> {
  const r = await writeBranding(
    tx,
    by,
    (b) => {
      delete b.logo;
      return b;
    },
    () => ({ logo: 'removed' }),
  );
  return { settings: r.settings, previousKey: r.previous.logo?.key ?? null };
}

/**
 * Writes the domain or the registration of a company; false when another one holds the host. The
 * trigger `panel_domain_unique` decides, over the agencies that still have a domain too (AD-124).
 */
export async function writePanelHost(
  tx: Tx,
  companyId: string,
  change: { domain: string | null; domainSetup?: unknown } | { domainSetup: unknown },
): Promise<boolean> {
  try {
    // A nested transaction: postgres.js fails the outer one on any error inside it, even a caught
    // one, unless it happened in its own savepoint.
    await tx.transaction((sp) => writePanel(sp, companyId, change));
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

// ------------------------------------------------------------------ domains with no company yet

/** A domain an agency had when it stopped having any: it works as before until a company takes it. */
export interface WaitingDomain {
  domain: string;
  /** The agency's name: what the people of the domain know it by. */
  name: string;
  /** Its active companies, whose people the domain lets in; `domain`: one of its own. */
  workspaces: { id: string; name: string; domain: string | null }[];
}

/** Owner connection only, like the one below. */
export async function waitingDomains(tx: Tx): Promise<WaitingDomain[]> {
  const rows = await tx
    .select({
      domain: agencies.domain,
      name: agencies.name,
      id: companies.id,
      company: companies.name,
      own: companies.domain,
    })
    .from(agencies)
    .leftJoin(
      companies,
      and(
        eq(companies.agencyId, agencies.id),
        eq(companies.status, 'active'),
        eq(agencies.status, 'active'),
      ),
    )
    .where(isNotNull(agencies.domain))
    .orderBy(asc(agencies.domain), asc(companies.name), asc(companies.id));
  const out = new Map<string, WaitingDomain>();
  for (const r of rows) {
    const domain = r.domain as string;
    const w = out.get(domain) ?? { domain, name: r.name, workspaces: [] };
    if (r.id) w.workspaces.push({ id: r.id, name: r.company ?? '', domain: r.own });
    out.set(domain, w);
  }
  return [...out.values()];
}

/**
 * Gives a waiting domain to one of its companies, live as it was, or lets it go with null (118
 * criterion 10). It leaves the agency first, so no host has two owners.
 */
export async function settleWaitingDomain(
  tx: Tx,
  actor: AuditActor,
  input: { domain: string; companyId: string | null },
  requestHost: string,
): Promise<void> {
  const domain = normalizeDomain(input.domain);
  const [a] = await tx
    .select()
    .from(agencies)
    .where(sql`lower(${agencies.domain}) = ${domain}`)
    .for('update');
  if (!a) throw new InboxError(404, 'not_found');
  // the person would be signed out in the middle of it
  if (domain === hostOf(requestHost)) throw new InboxError(422, 'domain_in_use');
  const clear = () =>
    tx
      .update(agencies)
      .set({ domain: null, domainSetup: null, updatedAt: new Date() })
      .where(eq(agencies.id, a.id));
  if (input.companyId === null) {
    await clear();
    await audit(tx, actor, {
      agencyId: a.id,
      action: 'agency.domain_set',
      targetType: 'agency',
      targetId: a.id,
      detail: { from: a.domain, to: null },
    });
    return;
  }
  const [c] = await tx
    .select()
    .from(companies)
    .where(and(eq(companies.id, input.companyId), eq(companies.agencyId, a.id)))
    .for('update');
  if (!c || c.status !== 'active' || a.status !== 'active') throw new InboxError(404, 'not_found');
  if (c.domain) throw new InboxError(409, 'workspace_has_domain', { domain: c.domain });
  await clear();
  // a registration of a host that is live is somebody's old one: it could never finish, only refuse this
  for (const t of [agencies, companies]) {
    await tx
      .update(t)
      .set({ domainSetup: sql`nullif(${t.domainSetup} - 'claim', '{}')` })
      .where(sql`lower(${t.domainSetup}->'claim'->>'domain') = ${domain}`);
  }
  const [now] = await tx
    .select({ setup: companies.domainSetup })
    .from(companies)
    .where(eq(companies.id, c.id));
  const live = (a.domainSetup as { live?: unknown } | null)?.live;
  const setup = { ...((now?.setup as object | null) ?? {}), ...(live ? { live } : {}) };
  const domainSetup = Object.keys(setup).length > 0 ? setup : null;
  if (!(await writePanelHost(tx, c.id, { domain, domainSetup })))
    throw new InboxError(409, 'domain_taken');
  await audit(tx, actor, {
    ...panelTarget(
      { agencyId: a.id, companyId: c.id, companyName: c.name },
      { from: null, to: domain },
    ),
    action: 'company.domain_set',
  });
}
