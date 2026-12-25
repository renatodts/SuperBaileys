import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Access } from './auth.js';
import type { Db, Tx } from './client.js';
import { type Actor, history, InboxError } from './inbox.js';
import { currentAudit } from './legacy-names.js';
import {
  openOrganization,
  organizationDomain,
  shutByOrganization,
} from './legacy-organizations.js';
import { assertModeTakesWorkspace, getMode, lockMode, type Mode, openedForMany } from './mode.js';
import { hashPassword } from './password.js';
import {
  aiConnections,
  auditLog,
  conversations,
  departmentMembers,
  invitations,
  passwordResets,
  userSessions,
  users,
  workspaceAiConnections,
  workspaceMembers,
  workspaces,
} from './schema.js';
import type { TenantContext } from './tenant.js';

// Accounts and access (05-accounts). Rules live here so the tests reach them (AD-024, AD-025).

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const RESET_TTL_MS = 24 * 3600 * 1000;
export const MIN_PASSWORD = 12;
export const AUDIT_PAGE = 50;

export type InviteRole = 'admin' | 'agent';
export type LimitKind = 'numbers' | 'users';
export interface Limits {
  numbers?: number;
  users?: number;
}

/** Who acts in an account change, as written to `audit_log`. */
export interface AuditActor {
  id: string | null;
  name: string;
}

/** Who manages the team and the settings of some workspaces: their admin, or the super-admin. */
export interface Manager extends AuditActor {
  id: string;
  /** The workspaces this person may manage; every change is checked against them. */
  adminWorkspaceIds: string[];
  /** The super-admin, who may also bring in an account of the platform, their own too. */
  platform?: boolean;
}

export const hashSecret = (token: string): Buffer => createHash('sha256').update(token).digest();

/** 32 random bytes, base64url; only the SHA-256 is stored (door 1, door 2). */
export function newToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashSecret(token) };
}

export const normEmail = (email: string) => email.trim().toLowerCase();
export const isEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 320;

export function checkPassword(password: string): void {
  if (password.length < MIN_PASSWORD) throw new InboxError(422, 'weak_password');
}

/** The manager behind an access, or null for someone who manages nothing (criterion 20). */
export function managerOf(access: Access, user: { id: string; name: string }): Manager | null {
  const adminWorkspaceIds = access.workspaces.filter((c) => c.role === 'admin').map((c) => c.id);
  return adminWorkspaceIds.length ? { id: user.id, name: user.name, adminWorkspaceIds } : null;
}

/** What a manager's reads and changes run under. */
export const manageCtx = (m: Manager): TenantContext => ({ workspaceIds: m.adminWorkspaceIds });

/** 403 whatever the id, so existence is not probed. */
export function requireAdminOf(m: Manager, workspaceId: string): void {
  if (!m.adminWorkspaceIds.includes(workspaceId)) throw new InboxError(403, 'forbidden');
}

// ------------------------------------------------------------------ audit (criteria 32-34)

export interface AuditInput {
  workspaceId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  detail?: Record<string, unknown>;
}

const SECRET_KEYS = /token|code|password|hash/i;

/** One row per action, in the caller's transaction. `detail` never carries secrets. */
export async function audit(tx: Tx | Db, actor: AuditActor, input: AuditInput): Promise<void> {
  const detail = Object.fromEntries(
    Object.entries(input.detail ?? {}).filter(([k]) => !SECRET_KEYS.test(k)),
  );
  await tx.insert(auditLog).values({
    workspaceId: input.workspaceId ?? null,
    actorUserId: actor.id,
    actorName: actor.name,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    detail,
  });
}

export interface AuditItem {
  id: string;
  at: string;
  workspace: { id: string; name: string } | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown>;
}

function parseCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = cursor.split('|');
  const at = new Date(iso ?? '');
  if (!id || Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new InboxError(400, 'invalid_request');
  }
  return { at, id };
}

/**
 * Newest first, 50 at a time (criterion 33). Under a tenant scope RLS keeps the rows of those
 * workspaces; on the owner connection every row of the installation, those of organizations too.
 */
export async function listAudit(
  tx: Tx,
  cursor?: string,
  /** Only the rows of this workspace; else all the ones the person reads. */
  workspaceId?: string,
): Promise<{ items: AuditItem[]; nextCursor: string | null }> {
  const c = parseCursor(cursor);
  const rows = await tx
    .select({ a: auditLog, workspaceName: workspaces.name })
    .from(auditLog)
    .leftJoin(workspaces, eq(workspaces.id, auditLog.workspaceId))
    .where(
      and(
        workspaceId ? eq(auditLog.workspaceId, workspaceId) : undefined,
        c
          ? // Compared in the database: created_at has microseconds, the cursor's ISO time only ms.
            sql`(${auditLog.createdAt}, ${auditLog.id}) < (select a2.created_at, a2.id from audit_log a2 where a2.id = ${c.id})`
          : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(AUDIT_PAGE + 1);
  const page = rows.slice(0, AUDIT_PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map(({ a, workspaceName: name }) =>
      currentAudit({
        id: a.id,
        at: a.createdAt.toISOString(),
        workspace: a.workspaceId ? { id: a.workspaceId, name: name ?? '' } : null,
        actorName: a.actorName,
        action: a.action,
        targetType: a.targetType,
        targetId: a.targetId,
        detail: a.detail as Record<string, unknown>,
      }),
    ),
    nextCursor:
      rows.length > AUDIT_PAGE && last ? `${last.a.createdAt.toISOString()}|${last.a.id}` : null,
  };
}

// ------------------------------------------------------------------ limits (criteria 13-16)

export function parseLimits(raw: unknown): Limits {
  const out: Limits = {};
  if (raw && typeof raw === 'object') {
    for (const k of ['numbers', 'users'] as const) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}

function overLimit(kind: LimitKind, max: number): never {
  throw new InboxError(422, 'limit_reached', { limit: kind, max });
}

export interface WorkspaceUsage {
  numbers: number;
  users: number;
  /** Invited and not in it yet, each e-mail once. */
  pending: number;
}

/** What a workspace uses of its limits. `email`: this person's own invitation is left out. */
async function workspaceUsage(tx: Tx, workspaceId: string, email = ''): Promise<WorkspaceUsage> {
  const [r] = (await tx.execute(sql`
    with members as (
      select lower(u.email) as email from workspace_members m join users u on u.id = m.user_id
      where m.workspace_id = ${workspaceId})
    select (select count(*)::int from wa_numbers
        where workspace_id = ${workspaceId} and removing_at is null) as numbers,
      (select count(*)::int from members) as users,
      (select count(distinct lower(i.email))::int from invitations i
        where i.workspace_id = ${workspaceId} and i.accepted_at is null and i.revoked_at is null
          and i.expires_at > now() and lower(i.email) <> ${email}
          and lower(i.email) not in (select email from members)) as pending`)) as unknown as WorkspaceUsage[];
  if (!r) throw new Error('workspace usage returned nothing');
  return r;
}

/** A workspace's limits, with the workspace locked: two requests cannot both pass one. */
async function lockedLimits(tx: Tx, workspaceId: string): Promise<Limits> {
  const [c] = await tx
    .select({ limits: workspaces.limits })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for('no key update');
  if (!c) throw new InboxError(404, 'not_found');
  // Personal has no screen to change them: they wait for the other mode
  return (await getMode(tx)) === 'personal' ? {} : parseLimits(c.limits);
}

/** Throws 422 `limit_reached` when one more number would pass the workspace's limit. */
export async function assertNumberRoom(tx: Tx, workspaceId: string): Promise<void> {
  const max = (await lockedLimits(tx, workspaceId)).numbers;
  if (max === undefined) return;
  if ((await workspaceUsage(tx, workspaceId)).numbers >= max) overLimit('numbers', max);
}

/**
 * The same for one more person. Somebody already in the workspace takes no place, and their own
 * invitation is not counted beside them; `invited`: it counts already, so only who is in counts.
 */
async function assertPersonRoom(
  tx: Tx,
  workspaceId: string,
  email: string,
  invited = false,
): Promise<void> {
  const max = (await lockedLimits(tx, workspaceId)).users;
  if (max === undefined) return;
  const [inside] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(
      and(eq(workspaceMembers.workspaceId, workspaceId), sql`lower(${users.email}) = ${email}`),
    );
  if (inside) return;
  const u = await workspaceUsage(tx, workspaceId, email);
  if (u.users + (invited ? 0 : u.pending) >= max) overLimit('users', max);
}

// ------------------------------------------------------------------ invitations (S5)

export type InvitationState = 'pending' | 'accepted' | 'revoked' | 'expired';

export function invitationState(
  i: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now = new Date(),
): InvitationState {
  if (i.acceptedAt) return 'accepted';
  if (i.revokedAt) return 'revoked';
  if (i.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'pending';
}

export interface CreatedInvitation {
  id: string;
  email: string;
  role: InviteRole;
  workspaceId: string;
  token: string;
  expiresAt: string;
}

/**
 * A manager invites to a workspace of theirs (criteria 19, 22): limit check under the workspace's lock,
 * earlier pending links for the same e-mail and role revoked (criterion 12), one audit row.
 */
export async function createInvitation(
  tx: Tx,
  m: Manager,
  input: { workspaceId: string; email: string; role: InviteRole },
  now = new Date(),
): Promise<CreatedInvitation> {
  // 403 before any read, whatever the id (AD-048)
  requireAdminOf(m, input.workspaceId);
  const email = normEmail(input.email);
  if (!isEmail(email)) throw new InboxError(400, 'invalid_request');
  const c = await workspaceForUpdate(tx, input.workspaceId);
  // An invitation never demotes: who is in the workspace already only gains from one as admin.
  const [has] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, c.id), sql`lower(${users.email}) = ${email}`));
  if (has && (has.role === 'admin' || input.role === 'agent')) {
    throw new InboxError(409, 'already_member');
  }
  await assertPersonRoom(tx, c.id, email);
  await tx
    .update(invitations)
    .set({ revokedAt: now })
    .where(
      and(
        eq(invitations.workspaceId, c.id),
        eq(invitations.role, input.role),
        sql`lower(${invitations.email}) = ${email}`,
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    );
  const { token, hash } = newToken();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const [row] = await tx
    .insert(invitations)
    .values({
      workspaceId: c.id,
      email,
      role: input.role,
      tokenHash: hash,
      invitedBy: m.id,
      createdAt: now,
      expiresAt,
    })
    .returning();
  if (!row) throw new Error('invitation insert failed');
  await audit(tx, m, {
    workspaceId: c.id,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: row.id,
    detail: { email, role: input.role, workspaceName: c.name },
  });
  return {
    id: row.id,
    email,
    role: input.role,
    workspaceId: c.id,
    token,
    expiresAt: expiresAt.toISOString(),
  };
}

export interface InvitationItem {
  id: string;
  email: string;
  role: InviteRole;
  workspace: { id: string; name: string };
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
}

/** Pending, and expired of the last 30 days (criterion 28), of the workspaces in the scope. */
export async function listInvitations(tx: Tx, now = new Date()): Promise<InvitationItem[]> {
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const inviter = sql<string | null>`(select name from users where id = ${invitations.invitedBy})`;
  const rows = await tx
    .select({ i: invitations, workspaceName: workspaces.name, inviter })
    .from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .where(
      and(
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, since),
      ),
    )
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  return rows.map(({ i, workspaceName, inviter: by }) => ({
    id: i.id,
    email: i.email,
    role: i.role as InviteRole,
    workspace: { id: i.workspaceId as string, name: workspaceName },
    invitedBy: by,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    state: invitationState(i, now),
  }));
}

export async function revokeInvitation(tx: Tx, m: Manager, id: string, now = new Date()) {
  const [seen] = await tx
    .select({ workspaceId: invitations.workspaceId })
    .from(invitations)
    .where(eq(invitations.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  if (seen.workspaceId) {
    requireAdminOf(m, seen.workspaceId);
    // the workspace, then the invitation, as who accepts it does
    await workspaceForUpdate(tx, seen.workspaceId);
  }
  const [i] = await tx.select().from(invitations).where(eq(invitations.id, id)).for('update');
  if (!i) throw new InboxError(404, 'not_found');
  if (i.acceptedAt || i.revokedAt) throw new InboxError(410, 'used');
  await tx.update(invitations).set({ revokedAt: now }).where(eq(invitations.id, id));
  await audit(tx, m, {
    workspaceId: i.workspaceId,
    action: 'invitation.revoked',
    targetType: 'invitation',
    targetId: i.id,
    detail: { email: i.email, role: i.role },
  });
}

export interface InvitationView {
  workspaceId: string;
  workspaceName: string;
  role: InviteRole;
  email: string;
  accountExists: boolean;
  state: InvitationState;
}

async function invitationByToken(tx: Tx, token: string, lock: boolean) {
  if (!token || token.length > 128) throw new InboxError(404, 'not_found');
  const q = tx
    .select({ i: invitations })
    .from(invitations)
    .where(eq(invitations.tokenHash, hashSecret(token)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  // to run a whole organization: there is none any more (118-workspaces-only)
  if (row.i.role === 'master' && !row.i.acceptedAt) throw new InboxError(410, 'master_ended');
  return row.i;
}

const GONE: Record<Exclude<InvitationState, 'pending'>, string> = {
  accepted: 'used',
  revoked: 'revoked',
  expired: 'expired',
};

/**
 * Nobody joins an archived workspace, nor one of an organization v0.1.0 blocked (29-accounts-security
 * criteria 4-6, AD-048): 409, and the invitation stays pending for when it is active again.
 */
async function joinable(tx: Tx, workspaceId: string | null) {
  if (!workspaceId) throw new InboxError(404, 'not_found');
  const [row] = await tx
    .select({ c: workspaces, shut: shutByOrganization })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!row) throw new InboxError(404, 'not_found');
  if (row.c.status === 'archived' || row.shut) {
    throw new InboxError(409, 'workspace_archived');
  }
  return row.c;
}

/** Owner connection: the invite page (criteria 6, 25). */
export async function viewInvitation(
  tx: Tx,
  token: string,
  now = new Date(),
): Promise<InvitationView> {
  const i = await invitationByToken(tx, token, false);
  const state = invitationState(i, now);
  if (state !== 'pending') throw new InboxError(410, GONE[state]);
  const c = await joinable(tx, i.workspaceId);
  const [u] = await tx
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${i.email}`);
  return {
    workspaceId: c.id,
    workspaceName: c.name,
    role: i.role as InviteRole,
    email: i.email,
    accountExists: !!u,
    state,
  };
}

/**
 * Owner connection (criteria 6, 15, 25-27, 29): the row is locked, so two accepts of one token
 * cannot both pass. A new account takes the invited e-mail; an existing one must be the logged-in
 * user with that e-mail.
 */
export async function acceptInvitation(
  tx: Tx,
  token: string,
  who: { sessionUser: { id: string; email: string } | null; name?: string; password?: string },
  now = new Date(),
): Promise<{ userId: string; workspaceId: string; created: boolean }> {
  // the workspace before its invitation, as whoever makes another one for the same e-mail takes them
  const { workspaceId } = await invitationByToken(tx, token, false);
  if (workspaceId)
    await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for('update');
  const i = await invitationByToken(tx, token, true);
  const state = invitationState(i, now);
  if (state !== 'pending') throw new InboxError(410, GONE[state]);
  // the workspace is locked, as setWorkspaceStatus locks it: an archive and an accept cannot cross (AD-048)
  const workspace = await joinable(tx, i.workspaceId);
  const [existing] = await tx.select().from(users).where(sql`lower(${users.email}) = ${i.email}`);
  let userId: string;
  let userName: string;
  let created = false;
  if (existing) {
    if (!who.sessionUser) throw new InboxError(401, 'login_required');
    if (who.sessionUser.id !== existing.id) {
      throw new InboxError(403, 'wrong_account', { email: i.email });
    }
    userId = existing.id;
    userName = existing.name;
  } else {
    if (who.sessionUser) throw new InboxError(403, 'wrong_account', { email: i.email });
    const name = (who.name ?? '').trim();
    if (!name || name.length > 80) throw new InboxError(400, 'invalid_request');
    checkPassword(who.password ?? '');
    userId = '';
    userName = name;
  }
  await assertPersonRoom(tx, workspace.id, i.email, true);
  if (!existing) {
    const u = await createUser(tx, {
      email: i.email,
      name: userName,
      password: who.password ?? '',
    });
    userId = u.id;
    created = true;
  }
  await tx
    .insert(workspaceMembers)
    .values({
      workspaceId: workspace.id,
      userId,
      role: i.role as InviteRole,
    })
    .onConflictDoUpdate({
      target: [workspaceMembers.workspaceId, workspaceMembers.userId],
      set: { role: i.role as InviteRole, beforeMaster: null },
      // An agent invitation never demotes an admin (PO Q6).
      setWhere: i.role === 'agent' ? sql`${workspaceMembers.role} <> 'admin'` : undefined,
    });
  await tx
    .update(invitations)
    .set({ acceptedAt: now, acceptedUserId: userId })
    .where(eq(invitations.id, i.id));
  await audit(
    tx,
    { id: userId, name: userName },
    {
      workspaceId: i.workspaceId,
      action: 'invitation.accepted',
      targetType: 'invitation',
      targetId: i.id,
      detail: { email: i.email, role: i.role },
    },
  );
  return { userId, workspaceId: workspace.id, created };
}

// ------------------------------------------------------------------ shared core (api and CLI)
// The api routes and the operator CLI (`pnpm accounts`) both call these, so account rules live
// in one place. Permission checks and limits stay with the callers: the CLI is the operator and
// bypasses limits on purpose (Settled mid-build, Renato 2026-12-20).

/**
 * Creates a workspace and records `workspace.created`; owner connection. The first one of the installation
 * is its default (AD-106); the mode's lock keeps two creates from both being it.
 */
export async function insertWorkspace(tx: Tx, actor: AuditActor, name: string) {
  const n = workspaceName(name);
  await lockMode(tx);
  await assertModeTakesWorkspace(tx);
  await openedForMany(tx);
  const [found] = await tx.select({ id: workspaces.id }).from(workspaces).limit(1);
  const [c] = await tx.insert(workspaces).values({ name: n, isDefault: !found }).returning();
  if (!c) throw new Error('workspace insert failed');
  await audit(tx, actor, {
    workspaceId: c.id,
    action: 'workspace.created',
    targetType: 'workspace',
    targetId: c.id,
    detail: { name: n },
  });
  return c;
}

/** Creates an account; 400 bad e-mail or name, 422 `weak_password`, 409 `email_taken`. */
export async function createUser(
  tx: Tx | Db,
  input: { email: string; name: string; password: string },
) {
  const email = normEmail(input.email);
  const name = input.name.trim();
  if (!isEmail(email) || !name || name.length > 80) throw new InboxError(400, 'invalid_request');
  checkPassword(input.password);
  const [u] = await tx
    .insert(users)
    .values({ email, name, passwordHash: await hashPassword(input.password) })
    .onConflictDoNothing()
    .returning();
  if (!u) throw new InboxError(409, 'email_taken');
  return u;
}

/** Sets a password and ends the user's sessions, except `keepSessionId` (door 2, criterion 31). */
export async function setUserPassword(
  tx: Tx | Db,
  userId: string,
  password: string,
  keepSessionId?: string,
) {
  checkPassword(password);
  await tx
    .update(users)
    .set({ passwordHash: await hashPassword(password), updatedAt: new Date() })
    .where(eq(users.id, userId));
  await tx
    .delete(userSessions)
    .where(
      keepSessionId
        ? and(eq(userSessions.userId, userId), ne(userSessions.id, keepSessionId))
        : eq(userSessions.userId, userId),
    );
}

/** Adds someone to a workspace or changes their role there; records `member.role_changed`. */
export async function upsertWorkspaceMember(
  tx: Tx,
  actor: AuditActor,
  input: { workspaceId: string; userId: string; role: 'admin' | 'agent' },
) {
  const [c] = await tx.select().from(workspaces).where(eq(workspaces.id, input.workspaceId));
  if (!c) throw new InboxError(404, 'not_found');
  const [u] = await tx.select().from(users).where(eq(users.id, input.userId));
  if (!u) throw new InboxError(404, 'not_found');
  const [row] = await tx
    .insert(workspaceMembers)
    .values({ workspaceId: c.id, userId: u.id, role: input.role })
    .onConflictDoUpdate({
      target: [workspaceMembers.workspaceId, workspaceMembers.userId],
      set: { role: input.role, beforeMaster: null },
    })
    .returning();
  if (!row) throw new Error('member upsert failed');
  await audit(tx, actor, {
    workspaceId: c.id,
    action: 'member.role_changed',
    targetType: 'user',
    targetId: u.id,
    detail: {
      name: u.name,
      email: u.email,
      role: input.role,
      workspaceName: c.name,
      ...(u.id === actor.id ? { self: true } : {}),
    },
  });
  return row;
}

// ------------------------------------------------------------------ workspaces (criteria 13, 17, 18)

export interface OwnWorkspace {
  id: string;
  name: string;
  status: 'active' | 'archived';
  timezone: string;
  members: number;
  /** The first workspace of the installation, or of a former organization (45-default-org 7). */
  isDefault: boolean;
  /** Where its people sign in: its own domain, else the one waiting for a workspace (80-company-brand 9). */
  linkDomain: string | null;
}

export async function listOwnWorkspaces(tx: Tx): Promise<OwnWorkspace[]> {
  const members = sql<number>`(select count(*)::int from workspace_members cm where cm.workspace_id = "workspaces"."id")`;
  const rows = await tx
    .select({ c: workspaces, members, oldDomain: organizationDomain })
    .from(workspaces)
    .orderBy(
      desc(workspaces.isDefault),
      asc(workspaces.status),
      asc(workspaces.name),
      asc(workspaces.id),
    );
  return rows.map(({ c, members: n, oldDomain }) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    timezone: c.timezone,
    members: n,
    isDefault: c.isDefault,
    linkDomain: c.domain ?? oldDomain ?? null,
  }));
}

const workspaceName = (name: string) => {
  const n = name.trim();
  if (!n || n.length > 80) throw new InboxError(400, 'invalid_request');
  return n;
};

/**
 * The super-admin makes a workspace, says which AI connections it may use, and may be its first admin
 * (118-workspaces-only criteria 24, 27). In Personal every connection is allowed at once.
 */
export async function createWorkspace(
  tx: Tx,
  actor: AuditActor,
  input: { name: string; connectionIds?: string[]; join?: boolean },
): Promise<WorkspaceItem> {
  const c = await insertWorkspace(tx, actor, input.name);
  // one of another workspace stays its own (AD-151)
  const all = await tx
    .select({ id: aiConnections.id })
    .from(aiConnections)
    .where(isNull(aiConnections.workspaceId))
    .for('share');
  const picked = new Set(input.connectionIds ?? []);
  const allowed = (await getMode(tx)) === 'personal' ? all : all.filter((x) => picked.has(x.id));
  if (allowed.length) {
    await tx
      .insert(workspaceAiConnections)
      .values(allowed.map((x) => ({ workspaceId: c.id, connectionId: x.id })));
  }
  if (input.join && actor.id) {
    await upsertWorkspaceMember(tx, actor, { workspaceId: c.id, userId: actor.id, role: 'admin' });
  }
  return (await listWorkspaces(tx, c.id))[0] as WorkspaceItem;
}

async function workspaceForUpdate(tx: Tx, id: string) {
  const [c] = await tx.select().from(workspaces).where(eq(workspaces.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  return c;
}

export async function renameWorkspace(tx: Tx, m: Manager, id: string, name: string) {
  requireAdminOf(m, id);
  const n = workspaceName(name);
  const c = await workspaceForUpdate(tx, id);
  // the form of the platform sends the name with the limits
  if (c.name === n) return c;
  const [row] = await tx
    .update(workspaces)
    .set({ name: n, updatedAt: new Date() })
    .where(eq(workspaces.id, id))
    .returning();
  await audit(tx, m, {
    workspaceId: c.id,
    action: 'workspace.renamed',
    targetType: 'workspace',
    targetId: c.id,
    detail: { from: c.name, to: n },
  });
  return row;
}

/** Only the super-admin archives and brings back (118 criterion 27); owner connection. */
export async function setWorkspaceStatus(
  tx: Tx,
  actor: AuditActor,
  id: string,
  status: 'active' | 'archived',
): Promise<WorkspaceItem> {
  await lockMode(tx);
  const c = await workspaceForUpdate(tx, id);
  const log = (
    of: { id: string; name: string },
    action: 'workspace.archived' | 'workspace.unarchived',
  ) =>
    audit(tx, actor, {
      workspaceId: of.id,
      action,
      targetType: 'workspace',
      targetId: of.id,
      detail: { name: of.name },
    });
  let changes = c.status !== status;
  if (status === 'active') {
    // of an organization that was blocked: it holds its workspaces shut in every query. Opening it for
    // this one leaves the others archived
    const others = await openOrganization(tx, id);
    if (others) changes = true;
    for (const other of others ?? []) await log(other, 'workspace.archived');
  }
  if (changes) {
    if (status === 'active') await assertModeTakesWorkspace(tx);
    await tx.update(workspaces).set({ status, updatedAt: new Date() }).where(eq(workspaces.id, id));
    await log(c, status === 'archived' ? 'workspace.archived' : 'workspace.unarchived');
  }
  return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
}

// ------------------------------------------------------------------ people (criteria 19-24)

export interface MemberItem {
  id: string;
  name: string;
  email: string;
  workspaces: { id: string; name: string; role: 'admin' | 'agent' }[];
}

/** The people of the workspaces in the scope, each with their role in every one of them. */
export async function listMembers(tx: Tx): Promise<MemberItem[]> {
  const rows = await tx
    .select({
      userId: workspaceMembers.userId,
      role: workspaceMembers.role,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      name: users.name,
      email: users.email,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(users, eq(users.id, workspaceMembers.userId));
  const byId = new Map<string, MemberItem>();
  for (const r of rows) {
    const item = byId.get(r.userId) ?? {
      id: r.userId,
      name: r.name,
      email: r.email,
      workspaces: [],
    };
    item.workspaces.push({ id: r.workspaceId, name: r.workspaceName, role: r.role });
    byId.set(r.userId, item);
  }
  const list = [...byId.values()];
  for (const it of list) {
    it.workspaces.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Before an admin steps down, leaves or is taken out (AD-048, 118 criterion 13): another one stays.
 * The workspace row is locked first on every path that changes a membership, so two changes at once are
 * serialised, never deadlocked.
 */
export async function assertAnotherAdmin(
  tx: Tx,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const [other] = await tx
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.role, 'admin'),
        ne(workspaceMembers.userId, userId),
      ),
    )
    .limit(1);
  if (!other) throw new InboxError(409, 'last_admin');
}

/**
 * An admin sets the role of anyone in the workspace, other admins too, or brings in somebody of another
 * workspace they are an admin of (118 criterion 13). Others are invited: 404, so accounts are not searched.
 */
export async function setMemberRole(
  tx: Tx,
  m: Manager,
  workspaceId: string,
  userId: string,
  role: 'admin' | 'agent',
) {
  requireAdminOf(m, workspaceId);
  const c = await workspaceForUpdate(tx, workspaceId);
  const seats = await tx
    .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        inArray(workspaceMembers.workspaceId, m.adminWorkspaceIds),
      ),
    );
  if (seats.length === 0 && !m.platform) throw new InboxError(404, 'not_found');
  const seat = seats.find((s) => s.workspaceId === workspaceId);
  if (seat?.role === role) return;
  if (seat?.role === 'admin') await assertAnotherAdmin(tx, workspaceId, userId);
  if (!seat) {
    if (c.status !== 'active') throw new InboxError(409, 'workspace_archived');
    const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
    if (!u) throw new InboxError(404, 'not_found');
    await assertPersonRoom(tx, workspaceId, normEmail(u.email));
  }
  await upsertWorkspaceMember(tx, m, { workspaceId, userId, role });
}

export interface Released {
  workspaceId: string;
  conversationId: string;
}

/**
 * Removes a workspace membership (criterion 24) and gives the person's open conversations of that
 * workspace back to Waiting, with a history line of who removed it, in the same transaction.
 */
export async function removeMember(
  tx: Tx,
  m: Manager,
  workspaceId: string,
  userId: string,
): Promise<Released[]> {
  // 403 before any read, whatever the id (AD-048); then the common workspace lock.
  requireAdminOf(m, workspaceId);
  await workspaceForUpdate(tx, workspaceId);
  const [cm] = await tx
    .select({
      cm: workspaceMembers,
      workspaceName: workspaces.name,
      name: users.name,
      email: users.email,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .for('update', { of: workspaceMembers });
  if (!cm) throw new InboxError(404, 'not_found');
  if (cm.cm.role === 'admin') await assertAnotherAdmin(tx, workspaceId, userId);
  await tx.delete(workspaceMembers).where(eq(workspaceMembers.id, cm.cm.id));
  // Out of its departments too (58-inbox-queues criterion 10).
  await tx
    .delete(departmentMembers)
    .where(
      and(eq(departmentMembers.userId, userId), eq(departmentMembers.workspaceId, workspaceId)),
    );
  const owned = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.workspaceId, workspaceId),
        eq(conversations.status, 'open'),
        eq(conversations.ownerType, 'user'),
        eq(conversations.ownerUserId, userId),
      ),
    )
    .for('update');
  const actor: Actor = { id: m.id, name: m.name, roleIn: () => 'admin' };
  for (const c of owned) {
    await tx
      .update(conversations)
      .set({
        status: 'waiting',
        ownerType: 'none',
        ownerUserId: null,
        // given by round-robin and never opened: the bot goes back to how it was (58)
        botHold: sql`coalesce(${conversations.autoAssignedHold}, ${conversations.botHold})`,
        autoAssignedAt: null,
        autoAssignedHold: null,
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, c.id));
    await history(tx, c, actor, 'release');
  }
  await audit(tx, m, {
    workspaceId,
    action: 'member.removed',
    targetType: 'user',
    targetId: userId,
    detail: {
      name: cm.name,
      email: cm.email,
      workspaceName: cm.workspaceName,
      released: owned.length,
      ...(userId === m.id ? { self: true } : {}),
    },
  });
  return owned.map((c) => ({ workspaceId: c.workspaceId, conversationId: c.id }));
}

// ------------------------------------------------------------------ passwords (criteria 30, 31)

/** Only the super-admin: a link opens every workspace of the person (118 criterion 27). */
export async function insertReset(
  tx: Tx | Db,
  actor: AuditActor,
  userId: string,
  now = new Date(),
): Promise<{ token: string; expiresAt: string }> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw new InboxError(404, 'not_found');
  const { token, hash } = newToken();
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS);
  await tx
    .insert(passwordResets)
    .values({ userId, tokenHash: hash, createdBy: actor.id, createdAt: now, expiresAt });
  await audit(tx, actor, {
    action: 'password_reset.created',
    targetType: 'user',
    targetId: userId,
    detail: { name: u.name, email: u.email },
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

async function resetByToken(tx: Tx, token: string, now: Date, lock: boolean) {
  if (!token || token.length > 128) throw new InboxError(404, 'not_found');
  const q = tx
    .select({ r: passwordResets, email: users.email, name: users.name })
    .from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(eq(passwordResets.tokenHash, hashSecret(token)));
  const [row] = lock ? await q.for('update', { of: passwordResets }) : await q;
  if (!row) throw new InboxError(404, 'not_found');
  if (row.r.usedAt) throw new InboxError(410, 'used');
  if (row.r.expiresAt.getTime() <= now.getTime()) throw new InboxError(410, 'expired');
  return row;
}

export async function viewReset(tx: Tx, token: string, now = new Date()) {
  const row = await resetByToken(tx, token, now, false);
  return { email: row.email };
}

/** Sets the password, ends every session and every other open reset of the user (door 2). */
export async function useReset(tx: Tx, token: string, password: string, now = new Date()) {
  checkPassword(password);
  const row = await resetByToken(tx, token, now, true);
  await setUserPassword(tx, row.r.userId, password);
  await tx
    .update(passwordResets)
    .set({ usedAt: now })
    .where(and(eq(passwordResets.userId, row.r.userId), isNull(passwordResets.usedAt)));
  await audit(
    tx,
    { id: row.r.userId, name: row.name },
    {
      action: 'password_reset.used',
      targetType: 'user',
      targetId: row.r.userId,
      detail: { email: row.email },
    },
  );
}

/** "My profile": a new password ends every other session and keeps this one (criterion 31). */
export async function changeOwnPassword(
  tx: Tx | Db,
  userId: string,
  keepSessionId: string,
  password: string,
) {
  await setUserPassword(tx, userId, password, keepSessionId);
}

// ------------------------------------------------------------------ super-admin (criteria 4-5, 9-12)

/** A workspace as the super-admin sees it: never what is in its conversations. */
export interface WorkspaceItem {
  id: string;
  name: string;
  status: 'active' | 'archived';
  limits: Limits;
  usage: WorkspaceUsage;
}

/** Every workspace of the installation, for the super-admin. Owner connection only. */
export async function listWorkspaces(tx: Tx, id?: string): Promise<WorkspaceItem[]> {
  const rows = await tx
    .select({ c: workspaces, shut: shutByOrganization })
    .from(workspaces)
    .where(id ? eq(workspaces.id, id) : undefined)
    .orderBy(asc(workspaces.name), asc(workspaces.id));
  const out: WorkspaceItem[] = [];
  for (const { c, shut } of rows) {
    out.push({
      id: c.id,
      name: c.name,
      // v0.1.0 may have blocked its organization: nobody gets in, as if it were archived
      status: shut ? 'archived' : c.status,
      limits: parseLimits(c.limits),
      usage: await workspaceUsage(tx, c.id),
    });
  }
  return out;
}

/** The super-admin sets what a workspace may have; what it has over that stays (118 criterion 12). */
export async function setWorkspaceLimits(
  tx: Tx,
  actor: AuditActor,
  id: string,
  input: Limits,
): Promise<WorkspaceItem> {
  const c = await workspaceForUpdate(tx, id);
  const from = parseLimits(c.limits);
  const to = parseLimits(input);
  if (from.numbers === to.numbers && from.users === to.users)
    return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
  await tx
    .update(workspaces)
    .set({ limits: to, updatedAt: new Date() })
    .where(eq(workspaces.id, id));
  await audit(tx, actor, {
    workspaceId: c.id,
    action: 'workspace.limits_changed',
    targetType: 'workspace',
    targetId: c.id,
    detail: { name: c.name, from, to },
  });
  return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
}

/**
 * The ids of the default workspaces (AD-060) among those the tenant context sees: the panel
 * pre-selects one in its workspace pickers (48-screen-layout criterion 11).
 */
export async function defaultWorkspaceIds(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.isDefault, true), eq(workspaces.status, 'active')));
  return rows.map((r) => r.id);
}
