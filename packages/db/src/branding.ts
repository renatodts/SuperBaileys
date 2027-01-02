import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { type AuditActor, audit, type Manager, requireAdminOf } from './accounts.js';
import type { Db, Tx } from './client.js';
import { InboxError } from './inbox.js';
import { getPoweredBy } from './powered-by.js';
import { instanceSettings, workspaces } from './schema.js';

// White-label (06-white-label, AD-026) of the platform and of each workspace (80-company-brand, AD-100;
// 118-workspaces-only). Rules live here so the tests reach them. An organization has none any more: only its
// old domain shows its old brand, until somebody says which workspace the domain is for.

export const DEFAULT_APP_NAME = 'SuperBaileys';
export const DEFAULT_COLOR = '#12805c';
export const LOGO_MAX_BYTES = 512 * 1024;
export const MIN_CONTRAST = 4.5;
export const APP_NAME_MAX = 40;

export type LogoType = 'image/png' | 'image/jpeg' | 'image/webp';
const LOGO_TYPES: readonly LogoType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** `instance_settings.branding` and `workspaces.branding` (door 2); absent key = default. */
export interface StoredBranding {
  appName?: string;
  color?: string;
  logo?: { key: string; type: LogoType };
}

/** What `GET /branding` answers: exactly these keys (Must never, PO Q8). */
export interface Brand {
  /** The workspace whose brand or host it is; null for the default. */
  workspaceId: string | null;
  appName: string;
  color: string;
  logoUrl: string | null;
  pinned: boolean;
  /** Whether the branding of SuperBaileys itself shows (135-powered-by): of the installation, whatever the brand. */
  poweredBy: boolean;
}

/** What is read and edited in the "Brand" tab of a workspace, or as the platform's default. */
export interface BrandingSettings {
  appName: string | null;
  color: string | null;
  logoUrl: string | null;
  domain: string | null;
  /** What shows where nothing is set. */
  inherited: { appName: string; color: string; logoUrl: string | null };
}

/** Whose brand: a workspace's, or the platform's default when null. */
export type PanelWorkspace = string | null;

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

/** Whose logo it is: `default`, `workspace/<id>`, or the id of a former organization with a domain (door 4). */
export function logoUrl(of: string, logo: StoredBranding['logo']): string | null {
  if (!logo) return null;
  const v = logo.key.split('/').pop() ?? '';
  return `/api/branding/logo/${of}?v=${encodeURIComponent(v)}`;
}

/** Under the workspace's own prefix, which its erasure deletes. */
export const logoKey = (workspaceId: string | null, id: string) =>
  `branding/${workspaceId ?? 'default'}/${id}`;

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
  if (h.startsWith('[')) return h; // IPv6 literal: never a panel's domain
  h = h.replace(/:\d+$/, '');
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** A workspace's panel, or the old domain of a former organization: ids and brands (80-company-brand door 2). */
interface PanelRow {
  agency_id: string;
  workspace_id: string | null;
  workspace_name: string | null;
  workspace_branding: unknown;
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

/** A workspace's brand, through `panel_for_workspace`. */
async function panelForWorkspace(db: Db | Tx, workspaceId: string): Promise<PanelRow | null> {
  if (!UUID.test(workspaceId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select * from panel_for_workspace(${workspaceId}::uuid)`,
  )) as unknown as PanelRow[];
  return rows[0] ?? null;
}

/** The logo of the old domain of a former organization, through `branding_for_agency` (door 3). */
async function organizationLogo(
  db: Db | Tx,
  organizationId: string,
): Promise<StoredBranding['logo'] | null> {
  if (!UUID.test(organizationId)) return null;
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select branding from branding_for_agency(${organizationId}::uuid)`,
  )) as unknown as { branding: unknown }[];
  return readBranding(rows[0]?.branding).logo ?? null;
}

/** The platform's brand; in Personal also its one workspace, whose brand shows before signing in. */
async function platformBrand(
  db: Db | Tx,
): Promise<{ branding: StoredBranding; only: PanelRow | null }> {
  const rows = (await db.execute<Record<string, unknown>>(
    sql`select * from default_brand()`,
  )) as unknown as (Omit<PanelRow, 'agency_branding'> & { branding: unknown })[];
  const r = rows[0];
  return {
    branding: readBranding(r?.branding),
    only: r?.workspace_id ? { ...r, agency_branding: null } : null,
  };
}

/** The logo file of the default brand, of a workspace or of a former organization; never the inherited one. */
export async function storedLogo(
  db: Db | Tx,
  of: 'default' | { organizationId: string } | { workspaceId: string },
): Promise<StoredBranding['logo'] | null> {
  if (of === 'default') return (await platformBrand(db)).branding.logo ?? null;
  if ('organizationId' in of) return organizationLogo(db, of.organizationId);
  return (
    readBranding((await panelForWorkspace(db, of.workspaceId))?.workspace_branding).logo ?? null
  );
}

/**
 * Whether a brand still shows this file. An update gave the workspaces of an organization its logo, so more
 * than one may until `ownLogos` ran. Owner connection.
 */
export async function logoInUse(tx: Tx, key: string): Promise<boolean> {
  const rows = (await tx.execute<Record<string, unknown>>(sql`
    select 1 from (
      select branding from workspaces union all select branding from agencies
      union all select branding from instance_settings
    ) b where b.branding->'logo'->>'key' = ${key} limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/**
 * Gives a file of its own to each workspace, and to the default brand, whose logo is another's too: the
 * version before deletes the file of the logo it changes. Owner connection, at each boot of the api;
 * `copy` stores the object under a new key and says whether it could; the next boot tries again. With
 * the file `missing`, the brand shows its name alone, never a broken image.
 */
export async function ownLogos(
  db: Db,
  copy: (from: string, to: string, type: LogoType) => Promise<boolean | 'missing'>,
  newId: () => string,
): Promise<number> {
  const list = await db
    .select({ id: workspaces.id, branding: workspaces.branding })
    .from(workspaces);
  const [platform] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, 1));
  const shared = [
    // under the workspace in the path of v0.1.0 too
    ...list.map((c) => ({
      workspaceId: c.id as PanelWorkspace,
      own: `/${c.id}/`,
      raw: c.branding,
    })),
    { workspaceId: null, own: logoKey(null, ''), raw: platform?.branding },
  ].flatMap((o) => {
    const logo = readBranding(o.raw).logo;
    return logo && !logo.key.includes(o.own) ? [{ ...o, logo }] : [];
  });
  let done = 0;
  for (const { workspaceId, logo } of shared) {
    const key = logoKey(workspaceId, newId());
    const copied = await copy(logo.key, key, logo.type);
    if (!copied) continue;
    const table = workspaceId ? workspaces : instanceSettings;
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
          workspaceId ? eq(workspaces.id, workspaceId) : eq(instanceSettings.id, 1),
          sql`${table.branding}->'logo'->>'key' = ${logo.key}`,
        ),
      )
      .returning({ id: table.id });
    done += changed.length;
  }
  return done;
}

/** What a host pins requests to (AD-026, AD-100): one workspace, or those of a former organization. */
export type PanelPin = { workspaceId: string } | { workspaceId: null; organizationId: string };

/** The pin of a host, or null for the main host. */
export async function pinnedPanel(db: Db | Tx, host: string): Promise<PanelPin | null> {
  const row = await panelForHost(db, host);
  if (!row) return null;
  return row.workspace_id
    ? { workspaceId: row.workspace_id }
    : { workspaceId: null, organizationId: row.agency_id };
}

/**
 * What a panel shows (80-company-brand criterion 3): the colour is the workspace's or the default; name
 * and logo go together, so one's name never stands beside the other's logo.
 */
function effective(
  row: PanelRow | null,
  platform: StoredBranding,
): { appName: string; color: string; logoUrl: string | null } {
  const own = readBranding(row?.workspace_id ? row.workspace_branding : row?.agency_branding);
  const color = own.color ?? platform.color ?? DEFAULT_COLOR;
  if (own.appName || own.logo) {
    return {
      appName: own.appName ?? row?.workspace_name ?? DEFAULT_APP_NAME,
      color,
      logoUrl: logoUrl(
        row?.workspace_id ? `workspace/${row.workspace_id}` : `${row?.agency_id}`,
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

const toBrand = (
  row: PanelRow | null,
  platform: StoredBranding,
  pinned: boolean,
  poweredBy: boolean,
): Brand => ({
  workspaceId: row?.workspace_id ?? null,
  ...effective(row, platform),
  pinned,
  poweredBy,
});

/** The workspace whose brand a person sees after signing in: their only one. */
export const brandWorkspace = (access: {
  workspaces: readonly { id: string }[];
}): PanelWorkspace => (access.workspaces.length === 1 ? (access.workspaces[0]?.id ?? null) : null);

/**
 * Whether a workspace has this host or registered it, proved or not and however long ago
 * (123-settings-order criterion 10); a former organization's registration counts while it holds the host. For the owner connection alone.
 */
export async function registeredHost(ownerDb: Db, host: string): Promise<boolean> {
  const r = await ownerDb.execute<{ held: boolean }>(sql`
    SELECT panel_host_held(${host}, NULL, NULL, true) OR EXISTS (
      SELECT 1 FROM workspaces w WHERE lower(w.domain_setup->'claim'->>'domain') = ${host}
    ) AS held`);
  return r[0]?.held ?? true;
}

/**
 * Which brand a request gets (06-white-label criteria 1, 2, 17; 80-company-brand 4, 6): the workspace
 * whose domain is the host, else the session's only workspace, else the former organization whose old
 * domain is the host, else the default.
 */
export async function resolveBrand(
  db: Db,
  input: { host: string; workspaceId?: PanelWorkspace },
): Promise<Brand> {
  const [hostRow, platform, poweredBy] = await Promise.all([
    panelForHost(db, input.host),
    platformBrand(db),
    getPoweredBy(db),
  ]);
  const pinned = hostRow !== null;
  const mine =
    !hostRow?.workspace_id && input.workspaceId
      ? await panelForWorkspace(db, input.workspaceId)
      : null;
  return toBrand(mine ?? hostRow ?? platform.only, platform.branding, pinned, poweredBy);
}

/** The brand of a workspace, or the default, for pages that know it from a token (criterion 23). */
export async function brandOfPanel(db: Db | Tx, workspaceId: PanelWorkspace): Promise<Brand> {
  const platform = await platformBrand(db);
  const row = workspaceId ? await panelForWorkspace(db, workspaceId) : platform.only;
  return toBrand(row, platform.branding, false, await getPoweredBy(db));
}

// ------------------------------------------------------------------ settings

/** A workspace's brand and domain, for its admins (80-company-brand 2). */
export interface PanelRecord {
  workspaceId: string;
  workspaceName: string;
  branding: unknown;
  domain: string | null;
  domainSetup: unknown;
}

/**
 * Run inside `withTenant(manageCtx(m))`: 403 for who may not edit it, 404 when it is not there.
 */
export async function panelRecord(
  tx: Tx,
  m: Manager,
  workspaceId: string,
  lock = false,
): Promise<PanelRecord> {
  requireAdminOf(m, workspaceId);
  const q = tx.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw new InboxError(404, 'not_found');
  return {
    workspaceId,
    workspaceName: c.name,
    branding: c.branding,
    domain: c.domain,
    domainSetup: c.domainSetup,
  };
}

type PanelChange = { branding?: StoredBranding; domain?: string | null; domainSetup?: unknown };

export async function writePanel(tx: Tx, workspaceId: string, change: PanelChange): Promise<void> {
  await tx
    .update(workspaces)
    .set({ ...change, updatedAt: new Date() })
    .where(eq(workspaces.id, workspaceId));
}

/** The common part of an audit row about a panel; `detail.workspace` names the workspace. */
export const panelTarget = (
  p: Pick<PanelRecord, 'workspaceId' | 'workspaceName'>,
  detail: Record<string, unknown>,
) => ({
  workspaceId: p.workspaceId,
  targetType: 'workspace',
  targetId: p.workspaceId,
  detail: { ...detail, workspace: p.workspaceName },
});

function settingsOf(p: PanelRecord | null, raw: unknown, platform: StoredBranding) {
  const b = readBranding(raw);
  const over = p ? platform : {};
  return {
    appName: b.appName ?? null,
    color: b.color ?? null,
    logoUrl: logoUrl(p ? `workspace/${p.workspaceId}` : 'default', b.logo),
    domain: p?.domain ?? null,
    inherited: {
      appName: (p && b.logo ? p.workspaceName : over.appName) ?? DEFAULT_APP_NAME,
      color: over.color ?? DEFAULT_COLOR,
      logoUrl: logoUrl('default', over.logo),
    },
  } satisfies BrandingSettings;
}

/** Whose brand is changed: a workspace's by one of its managers, or the default by the super-admin. */
export type BrandEditor =
  | { m: Manager; workspaceId: string }
  /** The route has checked the super-admin; only the owner connection can write it. */
  | { platform: AuditActor };

/** Run inside `withTenant(manageCtx(m))`, or in an owner transaction for the platform. */
export async function getBrandingSettings(tx: Tx, by: BrandEditor): Promise<BrandingSettings> {
  const { branding: platform } = await platformBrand(tx);
  if ('platform' in by) return settingsOf(null, platform, platform);
  const p = await panelRecord(tx, by.m, by.workspaceId);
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
      action: 'instance.branding_updated',
      targetType: 'instance',
      detail: detail(from, to),
    });
    return { settings: settingsOf(null, to, to), previous: from };
  }
  const p = await panelRecord(tx, by.m, by.workspaceId, true);
  const from = readBranding(p.branding);
  const to = change({ ...from });
  await writePanel(tx, by.workspaceId, { branding: to });
  await audit(tx, by.m, {
    ...panelTarget(p, detail(from, to)),
    action: 'workspace.branding_updated',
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
 * Writes the domain or the registration of a workspace; false when another one holds the host. The
 * trigger `panel_domain_unique` decides, over the organizations that still have a domain too (AD-124).
 */
export async function writePanelHost(
  tx: Tx,
  workspaceId: string,
  change: { domain: string | null; domainSetup?: unknown } | { domainSetup: unknown },
): Promise<boolean> {
  try {
    // A nested transaction: postgres.js fails the outer one on any error inside it, even a caught
    // one, unless it happened in its own savepoint.
    await tx.transaction((sp) => writePanel(sp, workspaceId, change));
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
