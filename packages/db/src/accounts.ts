import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Access } from './auth.js';
import type { Db, Tx } from './client.js';
import { type Actor, history, InboxError } from './inbox.js';
import { assertModeTakesCompany, getMode, lockMode, type Mode, openedForMany } from './mode.js';
import { hashPassword } from './password.js';
import {
  agencies,
  aiConnections,
  auditLog,
  companies,
  companyMembers,
  conversations,
  invitations,
  passwordResets,
  queueMembers,
  userSessions,
  users,
  workspaceAiConnections,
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

/** Who manages the team and the settings of some companies: their admin, or the super-admin. */
export interface Manager extends AuditActor {
  id: string;
  /** The companies this person may manage; every change is checked against them. */
  adminCompanyIds: string[];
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
  const adminCompanyIds = access.companies.filter((c) => c.role === 'admin').map((c) => c.id);
  return adminCompanyIds.length ? { id: user.id, name: user.name, adminCompanyIds } : null;
}

/** What a manager's reads and changes run under. */
export const manageCtx = (m: Manager): TenantContext => ({ companyIds: m.adminCompanyIds });

/** 403 whatever the id, so existence is not probed. */
export function requireAdminOf(m: Manager, companyId: string): void {
  if (!m.adminCompanyIds.includes(companyId)) throw new InboxError(403, 'forbidden');
}

// ------------------------------------------------------------------ audit (criteria 32-34)

export interface AuditInput {
  agencyId: string | null;
  companyId?: string | null;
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
    agencyId: input.agencyId,
    companyId: input.companyId ?? null,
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
  company: { id: string; name: string } | null;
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
 * companies; on the owner connection every row of the installation, those of organizations too.
 */
export async function listAudit(
  tx: Tx,
  cursor?: string,
  /** Only the rows of this company; else all the ones the person reads. */
  companyId?: string,
): Promise<{ items: AuditItem[]; nextCursor: string | null }> {
  const c = parseCursor(cursor);
  const rows = await tx
    .select({ a: auditLog, companyName: companies.name })
    .from(auditLog)
    .leftJoin(companies, eq(companies.id, auditLog.companyId))
    .where(
      and(
        companyId ? eq(auditLog.companyId, companyId) : undefined,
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
    items: page.map(({ a, companyName: name }) => ({
      id: a.id,
      at: a.createdAt.toISOString(),
      company: a.companyId ? { id: a.companyId, name: name ?? '' } : null,
      actorName: a.actorName,
      action: a.action,
      targetType: a.targetType,
      targetId: a.targetId,
      detail: a.detail as Record<string, unknown>,
    })),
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

export interface CompanyUsage {
  numbers: number;
  users: number;
  /** Invited and not in it yet, each e-mail once. */
  pending: number;
}

/** What a company uses of its limits. `email`: this person's own invitation is left out. */
async function companyUsage(tx: Tx, companyId: string, email = ''): Promise<CompanyUsage> {
  const [r] = (await tx.execute(sql`
    with members as (
      select lower(u.email) as email from company_members m join users u on u.id = m.user_id
      where m.company_id = ${companyId})
    select (select count(*)::int from wa_numbers where company_id = ${companyId}) as numbers,
      (select count(*)::int from members) as users,
      (select count(distinct lower(i.email))::int from invitations i
        where i.company_id = ${companyId} and i.accepted_at is null and i.revoked_at is null
          and i.expires_at > now() and lower(i.email) <> ${email}
          and lower(i.email) not in (select email from members)) as pending`)) as unknown as CompanyUsage[];
  if (!r) throw new Error('company usage returned nothing');
  return r;
}

/** A company's limits, with the company locked: two requests cannot both pass one. */
async function lockedLimits(tx: Tx, companyId: string): Promise<Limits> {
  const [c] = await tx
    .select({ limits: companies.limits })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('no key update');
  if (!c) throw new InboxError(404, 'not_found');
  // Personal has no screen to change them: they wait for the other mode
  return (await getMode(tx)) === 'personal' ? {} : parseLimits(c.limits);
}

/** Throws 422 `limit_reached` when one more number would pass the company's limit. */
export async function assertNumberRoom(tx: Tx, companyId: string): Promise<void> {
  const max = (await lockedLimits(tx, companyId)).numbers;
  if (max === undefined) return;
  if ((await companyUsage(tx, companyId)).numbers >= max) overLimit('numbers', max);
}

/**
 * The same for one more person. Somebody already in the company takes no place, and their own
 * invitation is not counted beside them; `invited`: it counts already, so only who is in counts.
 */
async function assertPersonRoom(
  tx: Tx,
  companyId: string,
  email: string,
  invited = false,
): Promise<void> {
  const max = (await lockedLimits(tx, companyId)).users;
  if (max === undefined) return;
  const [inside] = await tx
    .select({ id: companyMembers.id })
    .from(companyMembers)
    .innerJoin(users, eq(users.id, companyMembers.userId))
    .where(and(eq(companyMembers.companyId, companyId), sql`lower(${users.email}) = ${email}`));
  if (inside) return;
  const u = await companyUsage(tx, companyId, email);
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
  companyId: string;
  token: string;
  expiresAt: string;
}

/**
 * A manager invites to a company of theirs (criteria 19, 22): limit check under the company's lock,
 * earlier pending links for the same e-mail and role revoked (criterion 12), one audit row.
 */
export async function createInvitation(
  tx: Tx,
  m: Manager,
  input: { companyId: string; email: string; role: InviteRole },
  now = new Date(),
): Promise<CreatedInvitation> {
  // 403 before any read, whatever the id (AD-048)
  requireAdminOf(m, input.companyId);
  const email = normEmail(input.email);
  if (!isEmail(email)) throw new InboxError(400, 'invalid_request');
  const c = await companyForUpdate(tx, input.companyId);
  // An invitation never demotes: who is in the company already only gains from one as admin.
  const [has] = await tx
    .select({ role: companyMembers.role })
    .from(companyMembers)
    .innerJoin(users, eq(users.id, companyMembers.userId))
    .where(and(eq(companyMembers.companyId, c.id), sql`lower(${users.email}) = ${email}`));
  if (has && (has.role === 'admin' || input.role === 'agent')) {
    throw new InboxError(409, 'already_member');
  }
  await assertPersonRoom(tx, c.id, email);
  await tx
    .update(invitations)
    .set({ revokedAt: now })
    .where(
      and(
        eq(invitations.companyId, c.id),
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
      agencyId: c.agencyId,
      companyId: c.id,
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
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: row.id,
    detail: { email, role: input.role, companyName: c.name },
  });
  return {
    id: row.id,
    email,
    role: input.role,
    companyId: c.id,
    token,
    expiresAt: expiresAt.toISOString(),
  };
}

export interface InvitationItem {
  id: string;
  email: string;
  role: InviteRole;
  company: { id: string; name: string };
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
}

/** Pending, and expired of the last 30 days (criterion 28), of the companies in the scope. */
export async function listInvitations(tx: Tx, now = new Date()): Promise<InvitationItem[]> {
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const inviter = sql<string | null>`(select name from users where id = ${invitations.invitedBy})`;
  const rows = await tx
    .select({ i: invitations, companyName: companies.name, inviter })
    .from(invitations)
    .innerJoin(companies, eq(companies.id, invitations.companyId))
    .where(
      and(
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, since),
      ),
    )
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  return rows.map(({ i, companyName, inviter: by }) => ({
    id: i.id,
    email: i.email,
    role: i.role as InviteRole,
    company: { id: i.companyId as string, name: companyName },
    invitedBy: by,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    state: invitationState(i, now),
  }));
}

export async function revokeInvitation(tx: Tx, m: Manager, id: string, now = new Date()) {
  const [seen] = await tx
    .select({ companyId: invitations.companyId })
    .from(invitations)
    .where(eq(invitations.id, id));
  if (!seen) throw new InboxError(404, 'not_found');
  if (seen.companyId) {
    requireAdminOf(m, seen.companyId);
    // the company, then the invitation, as who accepts it does
    await companyForUpdate(tx, seen.companyId);
  }
  const [i] = await tx.select().from(invitations).where(eq(invitations.id, id)).for('update');
  if (!i) throw new InboxError(404, 'not_found');
  if (i.acceptedAt || i.revokedAt) throw new InboxError(410, 'used');
  await tx.update(invitations).set({ revokedAt: now }).where(eq(invitations.id, id));
  await audit(tx, m, {
    agencyId: i.agencyId,
    companyId: i.companyId,
    action: 'invitation.revoked',
    targetType: 'invitation',
    targetId: i.id,
    detail: { email: i.email, role: i.role },
  });
}

export interface InvitationView {
  agencyId: string;
  companyId: string;
  companyName: string;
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
 * Nobody joins an archived company, nor one of an organization v0.1.0 blocked (29-accounts-security
 * criteria 4-6, AD-048): 409, and the invitation stays pending for when it is active again.
 */
async function joinable(tx: Tx, companyId: string | null) {
  if (!companyId) throw new InboxError(404, 'not_found');
  const [row] = await tx
    .select({ c: companies, organization: agencies.status })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .where(eq(companies.id, companyId));
  if (!row) throw new InboxError(404, 'not_found');
  if (row.c.status === 'archived' || row.organization === 'blocked') {
    throw new InboxError(409, 'company_archived');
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
  const c = await joinable(tx, i.companyId);
  const [u] = await tx
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${i.email}`);
  return {
    agencyId: i.agencyId,
    companyId: c.id,
    companyName: c.name,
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
): Promise<{ userId: string; companyId: string; created: boolean }> {
  // the company before its invitation, as whoever makes another one for the same e-mail takes them
  const { companyId } = await invitationByToken(tx, token, false);
  if (companyId) await tx.select().from(companies).where(eq(companies.id, companyId)).for('update');
  const i = await invitationByToken(tx, token, true);
  const state = invitationState(i, now);
  if (state !== 'pending') throw new InboxError(410, GONE[state]);
  // the company is locked, as setCompanyStatus locks it: an archive and an accept cannot cross (AD-048)
  const company = await joinable(tx, i.companyId);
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
  await assertPersonRoom(tx, company.id, i.email, true);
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
    .insert(companyMembers)
    .values({
      agencyId: company.agencyId,
      companyId: company.id,
      userId,
      role: i.role as InviteRole,
    })
    .onConflictDoUpdate({
      target: [companyMembers.companyId, companyMembers.userId],
      set: { role: i.role as InviteRole, beforeMaster: null },
      // An agent invitation never demotes an admin (PO Q6).
      setWhere: i.role === 'agent' ? sql`${companyMembers.role} <> 'admin'` : undefined,
    });
  await tx
    .update(invitations)
    .set({ acceptedAt: now, acceptedUserId: userId })
    .where(eq(invitations.id, i.id));
  await audit(
    tx,
    { id: userId, name: userName },
    {
      agencyId: i.agencyId,
      companyId: i.companyId,
      action: 'invitation.accepted',
      targetType: 'invitation',
      targetId: i.id,
      detail: { email: i.email, role: i.role },
    },
  );
  return { userId, companyId: company.id, created };
}

// ------------------------------------------------------------------ shared core (api and CLI)
// The api routes and the operator CLI (`pnpm accounts`) both call these, so account rules live
// in one place. Permission checks and limits stay with the callers: the CLI is the operator and
// bypasses limits on purpose (Settled mid-build, Renato 2026-12-20).

/**
 * Where v0.1.0 finds the companies made since: an organization with no master, so that going back to
 * it opens none of them to anyone (118-workspaces-only). No screen shows it.
 */
export const LATER_AGENCY = '00000000-0000-4000-8000-0000000000ff';

/**
 * Creates a company and records `company.created`; owner connection. The first one of the installation
 * is its default (AD-106); the mode's lock keeps two creates from both being it.
 */
export async function insertCompany(tx: Tx, actor: AuditActor, name: string) {
  const n = companyName(name);
  await lockMode(tx);
  await assertModeTakesCompany(tx);
  await openedForMany(tx);
  await tx
    .insert(agencies)
    .values({ id: LATER_AGENCY, name: 'SuperBaileys', slug: 'workspaces-since-update' })
    .onConflictDoNothing();
  const [found] = await tx.select({ id: companies.id }).from(companies).limit(1);
  const [c] = await tx
    .insert(companies)
    .values({ agencyId: LATER_AGENCY, name: n, isDefault: !found })
    .returning();
  if (!c) throw new Error('company insert failed');
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'company.created',
    targetType: 'company',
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

/** Adds someone to a company or changes their role there; records `member.role_changed`. */
export async function upsertCompanyMember(
  tx: Tx,
  actor: AuditActor,
  input: { companyId: string; userId: string; role: 'admin' | 'agent' },
) {
  const [c] = await tx.select().from(companies).where(eq(companies.id, input.companyId));
  if (!c) throw new InboxError(404, 'not_found');
  const [u] = await tx.select().from(users).where(eq(users.id, input.userId));
  if (!u) throw new InboxError(404, 'not_found');
  const [row] = await tx
    .insert(companyMembers)
    .values({ agencyId: c.agencyId, companyId: c.id, userId: u.id, role: input.role })
    .onConflictDoUpdate({
      target: [companyMembers.companyId, companyMembers.userId],
      set: { role: input.role, beforeMaster: null },
    })
    .returning();
  if (!row) throw new Error('member upsert failed');
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'member.role_changed',
    targetType: 'user',
    targetId: u.id,
    detail: {
      name: u.name,
      email: u.email,
      role: input.role,
      companyName: c.name,
      ...(u.id === actor.id ? { self: true } : {}),
    },
  });
  return row;
}

// ------------------------------------------------------------------ companies (criteria 13, 17, 18)

export interface CompanyItem {
  id: string;
  name: string;
  status: 'active' | 'archived';
  timezone: string;
  members: number;
  /** The first company of the installation, or of a former organization (45-default-org 7). */
  isDefault: boolean;
  /** Where its people sign in: its own domain, else the one waiting for a company (80-company-brand 9). */
  linkDomain: string | null;
}

export async function listCompanies(tx: Tx): Promise<CompanyItem[]> {
  const members = sql<number>`(select count(*)::int from company_members cm where cm.company_id = "companies"."id")`;
  const rows = await tx
    .select({ c: companies, members, agencyDomain: agencies.domain })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .orderBy(
      desc(companies.isDefault),
      asc(companies.status),
      asc(companies.name),
      asc(companies.id),
    );
  return rows.map(({ c, members: n, agencyDomain }) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    timezone: c.timezone,
    members: n,
    isDefault: c.isDefault,
    linkDomain: c.domain ?? agencyDomain ?? null,
  }));
}

const companyName = (name: string) => {
  const n = name.trim();
  if (!n || n.length > 80) throw new InboxError(400, 'invalid_request');
  return n;
};

/**
 * The super-admin makes a company, says which AI connections it may use, and may be its first admin
 * (118-workspaces-only criteria 24, 27). In Personal every connection is allowed at once.
 */
export async function createWorkspace(
  tx: Tx,
  actor: AuditActor,
  input: { name: string; connectionIds?: string[]; join?: boolean },
): Promise<WorkspaceItem> {
  const c = await insertCompany(tx, actor, input.name);
  const all = await tx.select({ id: aiConnections.id }).from(aiConnections).for('share');
  const picked = new Set(input.connectionIds ?? []);
  const allowed = (await getMode(tx)) === 'personal' ? all : all.filter((x) => picked.has(x.id));
  if (allowed.length) {
    await tx
      .insert(workspaceAiConnections)
      .values(allowed.map((x) => ({ workspaceId: c.id, connectionId: x.id })));
  }
  if (input.join && actor.id) {
    await upsertCompanyMember(tx, actor, { companyId: c.id, userId: actor.id, role: 'admin' });
  }
  return (await listWorkspaces(tx, c.id))[0] as WorkspaceItem;
}

async function companyForUpdate(tx: Tx, id: string) {
  const [c] = await tx.select().from(companies).where(eq(companies.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  return c;
}

export async function renameCompany(tx: Tx, m: Manager, id: string, name: string) {
  requireAdminOf(m, id);
  const n = companyName(name);
  const c = await companyForUpdate(tx, id);
  // the form of the platform sends the name with the limits
  if (c.name === n) return c;
  const [row] = await tx
    .update(companies)
    .set({ name: n, updatedAt: new Date() })
    .where(eq(companies.id, id))
    .returning();
  await audit(tx, m, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'company.renamed',
    targetType: 'company',
    targetId: c.id,
    detail: { from: c.name, to: n },
  });
  return row;
}

/** Only the super-admin archives and brings back (118 criterion 27); owner connection. */
export async function setCompanyStatus(
  tx: Tx,
  actor: AuditActor,
  id: string,
  status: 'active' | 'archived',
): Promise<WorkspaceItem> {
  await lockMode(tx);
  const c = await companyForUpdate(tx, id);
  const log = (of: typeof c, action: 'company.archived' | 'company.unarchived') =>
    audit(tx, actor, {
      agencyId: of.agencyId,
      companyId: of.id,
      action,
      targetType: 'company',
      targetId: of.id,
      detail: { name: of.name },
    });
  let changes = c.status !== status;
  if (status === 'active') {
    // of an organization that was blocked: it holds its companies shut in every query. Opening it for
    // this one leaves the others archived
    const [opened] = await tx
      .update(agencies)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(agencies.id, c.agencyId), eq(agencies.status, 'blocked')))
      .returning({ id: agencies.id });
    if (opened) {
      changes = true;
      // shut as its organization was: it must not count as the active one of the mode
      const shut = await tx
        .update(companies)
        .set({ status: 'archived' })
        .where(and(eq(companies.agencyId, opened.id), eq(companies.status, 'active')))
        .returning();
      for (const other of shut) if (other.id !== id) await log(other, 'company.archived');
    }
  }
  if (changes) {
    if (status === 'active') await assertModeTakesCompany(tx);
    await tx.update(companies).set({ status, updatedAt: new Date() }).where(eq(companies.id, id));
    await log(c, status === 'archived' ? 'company.archived' : 'company.unarchived');
  }
  return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
}

// ------------------------------------------------------------------ people (criteria 19-24)

export interface MemberItem {
  id: string;
  name: string;
  email: string;
  companies: { id: string; name: string; role: 'admin' | 'agent' }[];
}

/** The people of the companies in the scope, each with their role in every one of them. */
export async function listMembers(tx: Tx): Promise<MemberItem[]> {
  const rows = await tx
    .select({
      userId: companyMembers.userId,
      role: companyMembers.role,
      companyId: companies.id,
      companyName: companies.name,
      name: users.name,
      email: users.email,
    })
    .from(companyMembers)
    .innerJoin(companies, eq(companies.id, companyMembers.companyId))
    .innerJoin(users, eq(users.id, companyMembers.userId));
  const byId = new Map<string, MemberItem>();
  for (const r of rows) {
    const item = byId.get(r.userId) ?? {
      id: r.userId,
      name: r.name,
      email: r.email,
      companies: [],
    };
    item.companies.push({ id: r.companyId, name: r.companyName, role: r.role });
    byId.set(r.userId, item);
  }
  const list = [...byId.values()];
  for (const it of list) {
    it.companies.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  return list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Before an admin steps down, leaves or is taken out (AD-048, 118 criterion 13): another one stays.
 * The company row is locked first on every path that changes a membership, so two changes at once are
 * serialised, never deadlocked.
 */
export async function assertAnotherAdmin(tx: Tx, companyId: string, userId: string): Promise<void> {
  const [other] = await tx
    .select({ id: companyMembers.id })
    .from(companyMembers)
    .where(
      and(
        eq(companyMembers.companyId, companyId),
        eq(companyMembers.role, 'admin'),
        ne(companyMembers.userId, userId),
      ),
    )
    .limit(1);
  if (!other) throw new InboxError(409, 'last_admin');
}

/**
 * An admin sets the role of anyone in the company, other admins too, or brings in somebody of another
 * company they are an admin of (118 criterion 13). Others are invited: 404, so accounts are not searched.
 */
export async function setMemberRole(
  tx: Tx,
  m: Manager,
  companyId: string,
  userId: string,
  role: 'admin' | 'agent',
) {
  requireAdminOf(m, companyId);
  const c = await companyForUpdate(tx, companyId);
  const seats = await tx
    .select({ companyId: companyMembers.companyId, role: companyMembers.role })
    .from(companyMembers)
    .where(
      and(eq(companyMembers.userId, userId), inArray(companyMembers.companyId, m.adminCompanyIds)),
    );
  if (seats.length === 0 && !m.platform) throw new InboxError(404, 'not_found');
  const seat = seats.find((s) => s.companyId === companyId);
  if (seat?.role === role) return;
  if (seat?.role === 'admin') await assertAnotherAdmin(tx, companyId, userId);
  if (!seat) {
    if (c.status !== 'active') throw new InboxError(409, 'company_archived');
    const [u] = await tx.select({ email: users.email }).from(users).where(eq(users.id, userId));
    if (!u) throw new InboxError(404, 'not_found');
    await assertPersonRoom(tx, companyId, normEmail(u.email));
  }
  await upsertCompanyMember(tx, m, { companyId, userId, role });
}

export interface Released {
  agencyId: string;
  companyId: string;
  conversationId: string;
}

/**
 * Removes a company membership (criterion 24) and gives the person's open conversations of that
 * company back to the queue, with a history line of who removed it, in the same transaction.
 */
export async function removeMember(
  tx: Tx,
  m: Manager,
  companyId: string,
  userId: string,
): Promise<Released[]> {
  // 403 before any read, whatever the id (AD-048); then the common company lock.
  requireAdminOf(m, companyId);
  await companyForUpdate(tx, companyId);
  const [cm] = await tx
    .select({
      cm: companyMembers,
      companyName: companies.name,
      name: users.name,
      email: users.email,
    })
    .from(companyMembers)
    .innerJoin(companies, eq(companies.id, companyMembers.companyId))
    .innerJoin(users, eq(users.id, companyMembers.userId))
    .where(and(eq(companyMembers.companyId, companyId), eq(companyMembers.userId, userId)))
    .for('update', { of: companyMembers });
  if (!cm) throw new InboxError(404, 'not_found');
  if (cm.cm.role === 'admin') await assertAnotherAdmin(tx, companyId, userId);
  await tx.delete(companyMembers).where(eq(companyMembers.id, cm.cm.id));
  // Out of its queues too (58-inbox-queues criterion 10).
  await tx
    .delete(queueMembers)
    .where(and(eq(queueMembers.userId, userId), eq(queueMembers.companyId, companyId)));
  const owned = await tx
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.companyId, companyId),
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
    agencyId: cm.cm.agencyId,
    companyId,
    action: 'member.removed',
    targetType: 'user',
    targetId: userId,
    detail: {
      name: cm.name,
      email: cm.email,
      companyName: cm.companyName,
      released: owned.length,
      ...(userId === m.id ? { self: true } : {}),
    },
  });
  return owned.map((c) => ({ agencyId: c.agencyId, companyId: c.companyId, conversationId: c.id }));
}

// ------------------------------------------------------------------ passwords (criteria 30, 31)

/** Only the super-admin: a link opens every company of the person (118 criterion 27). */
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
    agencyId: null,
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
      agencyId: null,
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

/** A company as the super-admin sees it: never what is in its conversations. */
export interface WorkspaceItem {
  id: string;
  name: string;
  status: 'active' | 'archived';
  limits: Limits;
  usage: CompanyUsage;
}

/** Every company of the installation, for the super-admin. Owner connection only. */
export async function listWorkspaces(tx: Tx, id?: string): Promise<WorkspaceItem[]> {
  const rows = await tx
    .select({ c: companies, organization: agencies.status })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .where(id ? eq(companies.id, id) : undefined)
    .orderBy(asc(companies.name), asc(companies.id));
  const out: WorkspaceItem[] = [];
  for (const { c, organization } of rows) {
    out.push({
      id: c.id,
      name: c.name,
      // v0.1.0 may have blocked its organization: nobody gets in, as if it were archived
      status: organization === 'blocked' ? 'archived' : c.status,
      limits: parseLimits(c.limits),
      usage: await companyUsage(tx, c.id),
    });
  }
  return out;
}

/** The super-admin sets what a company may have; what it has over that stays (118 criterion 12). */
export async function setWorkspaceLimits(
  tx: Tx,
  actor: AuditActor,
  id: string,
  input: Limits,
): Promise<WorkspaceItem> {
  const c = await companyForUpdate(tx, id);
  const from = parseLimits(c.limits);
  const to = parseLimits(input);
  if (from.numbers === to.numbers && from.users === to.users)
    return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
  await tx.update(companies).set({ limits: to, updatedAt: new Date() }).where(eq(companies.id, id));
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'company.limits_changed',
    targetType: 'company',
    targetId: c.id,
    detail: { name: c.name, from, to },
  });
  return (await listWorkspaces(tx, id))[0] as WorkspaceItem;
}

/**
 * The ids of the default companies (AD-060) among those the tenant context sees: the panel
 * pre-selects one in its company pickers (48-screen-layout criterion 11).
 */
export async function defaultCompanyIds(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.isDefault, true), eq(companies.status, 'active')));
  return rows.map((r) => r.id);
}
