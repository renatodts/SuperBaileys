import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { companies, userSessions, users } from './schema.js';
import { type TenantContext, withTenant } from './tenant.js';

/** Sessions last 30 days from login, then the user logs in again (AD-017). */
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export type CompanyRole = 'admin' | 'agent';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
}

export interface Session {
  id: string;
  user: SessionUser;
  /** Read on every request, so turning it off takes effect at once (05-accounts criterion 3). */
  isSuperAdmin: boolean;
  activeAgencyId: string | null;
  /** The company whose domain it began on; it only works there (AD-100). */
  companyId: string | null;
  expiresAt: Date;
}

export interface AccessCompany {
  id: string;
  name: string;
  /** Agency masters act as `admin` in every company of their agency. */
  role: CompanyRole;
}

export interface Access {
  agencies: { id: string; name: string; isMaster: boolean }[];
  /** Null when the user has no active agency left (blocked, archived, removed). */
  activeAgencyId: string | null;
  isMaster: boolean;
  companies: AccessCompany[];
  /** What every tenant read of the request runs under; null when there is nothing to see. */
  ctx: TenantContext | null;
}

export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function findUserByEmail(
  appDb: Db,
  email: string,
): Promise<(SessionUser & { passwordHash: string; isSuperAdmin: boolean }) | null> {
  const [row] = await appDb
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      passwordHash: users.passwordHash,
      isSuperAdmin: users.isSuperAdmin,
    })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`);
  return row ?? null;
}

/** Creates a session and returns its token; only the token's SHA-256 is stored (criterion 1). */
export async function createSession(
  appDb: Db,
  userId: string,
  activeAgencyId: string | null,
  now = new Date(),
  companyId: string | null = null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await appDb.insert(userSessions).values({
    userId,
    tokenHash: hashToken(token),
    activeAgencyId,
    companyId,
    createdAt: now,
    expiresAt,
    lastSeenAt: now,
  });
  return { token, expiresAt };
}

/** The session behind a cookie token, or null when unknown or expired (criterion 3). */
export async function resolveSession(
  appDb: Db,
  token: string,
  now = new Date(),
): Promise<Session | null> {
  if (!token || token.length > 128) return null;
  const [row] = await appDb
    .select({
      id: userSessions.id,
      activeAgencyId: userSessions.activeAgencyId,
      companyId: userSessions.companyId,
      expiresAt: userSessions.expiresAt,
      userId: users.id,
      name: users.name,
      email: users.email,
      isSuperAdmin: users.isSuperAdmin,
    })
    .from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .where(and(eq(userSessions.tokenHash, hashToken(token)), gt(userSessions.expiresAt, now)));
  if (!row) return null;
  return {
    id: row.id,
    user: { id: row.userId, name: row.name, email: row.email },
    isSuperAdmin: row.isSuperAdmin,
    activeAgencyId: row.activeAgencyId,
    companyId: row.companyId,
    expiresAt: row.expiresAt,
  };
}

export async function deleteSession(appDb: Db, sessionId: string): Promise<void> {
  await appDb.delete(userSessions).where(eq(userSessions.id, sessionId));
}

export async function setSessionAgency(
  appDb: Db,
  sessionId: string,
  agencyId: string,
): Promise<void> {
  await appDb
    .update(userSessions)
    .set({ activeAgencyId: agencyId })
    .where(eq(userSessions.id, sessionId));
}

const noAccess = (): Access => ({
  agencies: [],
  activeAgencyId: null,
  isMaster: false,
  companies: [],
  ctx: null,
});

interface AccessRow {
  agency_id: string;
  agency_name: string;
  company_id: string | null;
  company_name: string | null;
  role: 'master' | CompanyRole;
}

/**
 * What a user may see right now (criterion 4, AD-018), from `user_access()`: only active
 * agencies and companies. `preferredAgencyId` wins when the user still belongs to it, else the
 * first agency by name.
 *
 * With `only` (a company's domain, 80-company-brand criterion 7) it is that company or nothing: no
 * other company or agency is named, and a master is an admin of that company, not of the agency.
 */
export async function loadAccess(
  appDb: Db,
  userId: string,
  preferredAgencyId: string | null,
  only: { agencyId: string; companyId: string } | null = null,
): Promise<Access> {
  const rows = (await appDb.execute<Record<string, unknown>>(
    sql`select * from user_access(${userId}::uuid)`,
  )) as unknown as AccessRow[];
  const agencyNames = new Map<string, string>();
  for (const r of rows) agencyNames.set(r.agency_id, r.agency_name);
  const masterOf = new Set(rows.filter((r) => r.role === 'master').map((r) => r.agency_id));
  const agencyList = [...agencyNames]
    .map(([id, name]) => ({ id, name, isMaster: !only && masterOf.has(id) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const preferred = only ? only.agencyId : preferredAgencyId;
  const activeAgencyId =
    preferred && agencyNames.has(preferred) ? preferred : only ? null : (agencyList[0]?.id ?? null);
  if (!activeAgencyId) return noAccess();
  const mine = rows.filter((r) => r.agency_id === activeAgencyId);
  const isMaster = masterOf.has(activeAgencyId);
  let list: AccessCompany[];
  if (isMaster) {
    list = await withTenant(appDb, { agencyId: activeAgencyId, companyIds: '*' }, (tx) =>
      tx
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .where(eq(companies.status, 'active'))
        .orderBy(asc(companies.name), asc(companies.id)),
    ).then((cs) => cs.map((c) => ({ ...c, role: 'admin' as const })));
  } else {
    list = mine
      .filter((r) => r.company_id)
      .map((r) => ({
        id: r.company_id as string,
        name: r.company_name ?? '',
        role: r.role as CompanyRole,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  if (only) {
    const company = list.find((c) => c.id === only.companyId);
    if (!company) return noAccess();
    return {
      agencies: agencyList.filter((a) => a.id === activeAgencyId),
      activeAgencyId,
      isMaster: false,
      companies: [company],
      ctx: { agencyId: activeAgencyId, companyIds: [company.id] },
    };
  }
  // Masters get the explicit list of active companies too, never '*': an archived company's
  // conversations stay hidden (review finding 2).
  const ctx: TenantContext | null =
    list.length > 0 ? { agencyId: activeAgencyId, companyIds: list.map((c) => c.id) } : null;
  return { agencies: agencyList, activeAgencyId, isMaster, companies: list, ctx };
}

/** The user's role in a company, or null when they are not a member (masters: `admin`). */
export function roleIn(access: Access, companyId: string): CompanyRole | null {
  return access.companies.find((c) => c.id === companyId)?.role ?? null;
}
