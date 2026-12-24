import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { PanelPin } from './branding.js';
import type { Db } from './client.js';
import { userSessions, users } from './schema.js';
import type { TenantContext } from './tenant.js';

/** Sessions last 30 days from login, then the user logs in again (AD-017). */
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export type WorkspaceRole = 'admin' | 'agent';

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
  /** The workspace whose domain it began on; it only works there (AD-100). */
  workspaceId: string | null;
  expiresAt: Date;
}

export interface AccessWorkspace {
  id: string;
  name: string;
  role: WorkspaceRole;
  /** The organization it came from; its rows still carry it, for v0.1.0. */
}

export interface Access {
  /** Every active workspace the user is in, by name. */
  workspaces: AccessWorkspace[];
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
  now = new Date(),
  workspaceId: string | null = null,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await appDb.insert(userSessions).values({
    userId,
    tokenHash: hashToken(token),
    workspaceId,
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
      workspaceId: userSessions.workspaceId,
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
    workspaceId: row.workspaceId,
    expiresAt: row.expiresAt,
  };
}

export async function deleteSession(appDb: Db, sessionId: string): Promise<void> {
  await appDb.delete(userSessions).where(eq(userSessions.id, sessionId));
}

interface AccessRow {
  agency_id: string;
  workspace_id: string | null;
  workspace_name: string | null;
  role: 'master' | WorkspaceRole;
}

/**
 * What a user may see right now (criterion 4, AD-018), from `user_access()`: the active workspaces
 * they are in, whatever organization each came from (118-workspaces-only criterion 2). The rows
 * `master` are v0.1.0's: every master is an admin of each workspace of theirs.
 */
export async function loadAccess(
  appDb: Db,
  userId: string,
  only: PanelPin | null = null,
): Promise<Access> {
  const rows = (await appDb.execute<Record<string, unknown>>(
    sql`select * from user_access(${userId}::uuid)`,
  )) as unknown as AccessRow[];
  const workspaces: AccessWorkspace[] = [];
  for (const r of rows) {
    if (!r.workspace_id || r.role === 'master') continue;
    if (only?.workspaceId && r.workspace_id !== only.workspaceId) continue;
    if (only && 'organizationId' in only && r.agency_id !== only.organizationId) continue;
    workspaces.push({ id: r.workspace_id, name: r.workspace_name ?? '', role: r.role });
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    workspaces,
    ctx: workspaces.length ? { workspaceIds: workspaces.map((c) => c.id) } : null,
  };
}

/** The user's role in a workspace, or null when they are not a member. */
export function roleIn(access: Access, workspaceId: string): WorkspaceRole | null {
  return access.workspaces.find((c) => c.id === workspaceId)?.role ?? null;
}
