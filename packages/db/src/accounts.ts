import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Access } from './auth.js';
import type { Db, Tx } from './client.js';
import { type Actor, history, InboxError } from './inbox.js';
import {
  assertModeTakesAgency,
  assertModeTakesCompany,
  getMode,
  lockMode,
  lockModeForCompany,
  type Mode,
} from './mode.js';
import { hashPassword } from './password.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  conversations,
  invitations,
  passwordResets,
  queueMembers,
  userSessions,
  users,
} from './schema.js';
import type { TenantContext } from './tenant.js';

// Accounts and access (05-accounts). Rules live here so the tests reach them (AD-024, AD-025).

export const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
export const RESET_TTL_MS = 24 * 3600 * 1000;
export const MIN_PASSWORD = 12;
export const AUDIT_PAGE = 50;

export type InviteRole = 'master' | 'admin' | 'agent';
export type LimitKind = 'companies' | 'numbers' | 'users';
export interface Limits {
  companies?: number;
  numbers?: number;
  users?: number;
}

/** Who acts in an account change, as written to `audit_log`. */
export interface AuditActor {
  id: string | null;
  name: string;
}

/** A master or company admin acting in their active agency. */
export interface Manager extends AuditActor {
  id: string;
  agencyId: string;
  isMaster: boolean;
  /** Companies where the user is `admin` (masters: every active company). */
  adminCompanyIds: string[];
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
  if (!access.activeAgencyId) return null;
  const adminCompanyIds = access.companies.filter((c) => c.role === 'admin').map((c) => c.id);
  if (!access.isMaster && adminCompanyIds.length === 0) return null;
  return {
    id: user.id,
    name: user.name,
    agencyId: access.activeAgencyId,
    isMaster: access.isMaster,
    adminCompanyIds,
  };
}

/** Masters manage agency-wide, archived companies included (door 5); admins their companies. */
export function manageCtx(m: Manager): TenantContext {
  return { agencyId: m.agencyId, companyIds: m.isMaster ? '*' : m.adminCompanyIds };
}

function requireMaster(m: Manager): void {
  if (!m.isMaster) throw new InboxError(403, 'forbidden');
}

/** A master, or an admin of this company; 403 whatever the id, so existence is not probed. */
export function requireAdminOf(m: Manager, companyId: string): void {
  if (!m.isMaster && !m.adminCompanyIds.includes(companyId)) {
    throw new InboxError(403, 'forbidden');
  }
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
  agency: { id: string; name: string } | null;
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
 * Newest first, 50 at a time (criterion 33). Under a tenant scope RLS keeps the agency's rows; on
 * the owner connection every row of the instance.
 */
export async function listAudit(
  tx: Tx,
  cursor?: string,
): Promise<{ items: AuditItem[]; nextCursor: string | null }> {
  const c = parseCursor(cursor);
  const rows = await tx
    .select({ a: auditLog, agencyName: agencies.name })
    .from(auditLog)
    .leftJoin(agencies, eq(agencies.id, auditLog.agencyId))
    .where(
      c
        ? // Compared in the database: created_at has microseconds, the cursor's ISO time only ms.
          sql`(${auditLog.createdAt}, ${auditLog.id}) < (select a2.created_at, a2.id from audit_log a2 where a2.id = ${c.id})`
        : undefined,
    )
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(AUDIT_PAGE + 1);
  const page = rows.slice(0, AUDIT_PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map(({ a, agencyName }) => ({
      id: a.id,
      at: a.createdAt.toISOString(),
      agency: a.agencyId ? { id: a.agencyId, name: agencyName ?? '' } : null,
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

export interface Usage {
  companies: number;
  numbers: number;
  users: number;
  pending: number;
  emailInAgency: boolean;
}

export function parseLimits(raw: unknown): Limits {
  const out: Limits = {};
  if (raw && typeof raw === 'object') {
    for (const k of ['companies', 'numbers', 'users'] as const) {
      const v = (raw as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) out[k] = v;
    }
  }
  return out;
}

/** Agency-wide counts, whatever the caller can see (door 7, break H1). */
export async function agencyUsage(tx: Tx | Db, agencyId: string, email?: string): Promise<Usage> {
  const rows = (await tx.execute(
    sql`select * from agency_usage(${agencyId}::uuid, ${email ?? null})`,
  )) as unknown as {
    companies: number;
    numbers: number;
    users: number;
    pending: number;
    email_in_agency: boolean;
  }[];
  const r = rows[0];
  if (!r) throw new Error('agency_usage returned nothing');
  return {
    companies: r.companies,
    numbers: r.numbers,
    users: r.users,
    pending: r.pending,
    emailInAgency: r.email_in_agency,
  };
}

/**
 * Locks the agency row so two requests cannot both pass a limit (criterion 16). Not `for update`: each
 * row that names the agency, the log's too, would then wait for it, and deadlock with a company's lock.
 */
export async function lockAgency(tx: Tx, agencyId: string) {
  const [a] = await tx
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .for('no key update');
  if (!a) throw new InboxError(404, 'not_found');
  return a;
}

function overLimit(kind: LimitKind, max: number): never {
  throw new InboxError(422, 'limit_reached', { limit: kind, max });
}

/** Locks the agency and throws 422 `limit_reached` when one more company would pass its limit. */
async function assertCompanyRoom(tx: Tx, agencyId: string): Promise<void> {
  const a = await lockAgency(tx, agencyId);
  const max = parseLimits(a.limits).companies;
  if (max === undefined) return;
  if ((await agencyUsage(tx, agencyId)).companies >= max) overLimit('companies', max);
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

/** A company's limits, with the agency and the company locked: two requests cannot both pass one. */
async function lockedLimits(tx: Tx, agencyId: string, companyId: string): Promise<Limits> {
  await lockAgency(tx, agencyId);
  const [c] = await tx
    .select({ limits: companies.limits })
    .from(companies)
    .where(and(eq(companies.id, companyId), eq(companies.agencyId, agencyId)))
    .for('no key update');
  if (!c) throw new InboxError(404, 'not_found');
  // Personal has no screen to change them: they wait for the other mode
  return (await getMode(tx)) === 'individual' ? {} : parseLimits(c.limits);
}

/** Throws 422 `limit_reached` when one more number would pass the company's limit. */
export async function assertNumberRoom(tx: Tx, agencyId: string, companyId: string): Promise<void> {
  const max = (await lockedLimits(tx, agencyId, companyId)).numbers;
  if (max === undefined) return;
  if ((await companyUsage(tx, companyId)).numbers >= max) overLimit('numbers', max);
}

/**
 * The same for one more person. Somebody already in the company takes no place, and their own
 * invitation is not counted beside them; `invited`: it counts already, so only who is in counts.
 */
async function assertPersonRoom(
  tx: Tx,
  agencyId: string,
  companyId: string,
  email: string,
  invited = false,
): Promise<void> {
  const max = (await lockedLimits(tx, agencyId, companyId)).users;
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
  companyId: string | null;
  token: string;
  expiresAt: string;
}

/**
 * Creates an invitation inside the caller's transaction (tenant scope for managers, owner for the
 * super-admin): limit check under the agency lock, earlier pending links for the same e-mail,
 * target and role revoked (criterion 12), one audit row.
 */
export async function insertInvitation(
  tx: Tx,
  actor: AuditActor,
  input: {
    agencyId: string;
    companyId: string | null;
    email: string;
    role: InviteRole;
  },
  now = new Date(),
): Promise<CreatedInvitation> {
  const email = normEmail(input.email);
  if (!isEmail(email)) throw new InboxError(400, 'invalid_request');
  await lockAgency(tx, input.agencyId);
  let companyName: string | null = null;
  if (input.companyId) {
    const [c] = await tx
      .select()
      .from(companies)
      .where(and(eq(companies.id, input.companyId), eq(companies.agencyId, input.agencyId)));
    if (!c) throw new InboxError(404, 'not_found');
    companyName = c.name;
  }
  // Already has exactly this access (criterion 19)?
  const [u] = await tx.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  if (u) {
    const has =
      input.role === 'master'
        ? await tx
            .select({ id: agencyMembers.id })
            .from(agencyMembers)
            .where(and(eq(agencyMembers.agencyId, input.agencyId), eq(agencyMembers.userId, u.id)))
        : await tx
            .select({ id: companyMembers.id })
            .from(companyMembers)
            .where(
              and(
                eq(companyMembers.companyId, input.companyId as string),
                eq(companyMembers.userId, u.id),
                eq(companyMembers.role, input.role),
              ),
            );
    if (has.length > 0) throw new InboxError(409, 'already_member');
  }
  if (input.companyId) await assertPersonRoom(tx, input.agencyId, input.companyId, email);
  await tx
    .update(invitations)
    .set({ revokedAt: now })
    .where(
      and(
        eq(invitations.agencyId, input.agencyId),
        input.companyId
          ? eq(invitations.companyId, input.companyId)
          : isNull(invitations.companyId),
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
      agencyId: input.agencyId,
      companyId: input.companyId,
      email,
      role: input.role,
      tokenHash: hash,
      invitedBy: actor.id,
      createdAt: now,
      expiresAt,
    })
    .returning();
  if (!row) throw new Error('invitation insert failed');
  await audit(tx, actor, {
    agencyId: input.agencyId,
    companyId: input.companyId,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: row.id,
    detail: { email, role: input.role, companyName },
  });
  return {
    id: row.id,
    email,
    role: input.role,
    companyId: input.companyId,
    token,
    expiresAt: expiresAt.toISOString(),
  };
}

/** A manager invites (criteria 19, 22): company admins only agents of their companies (PO Q6). */
export async function createInvitation(
  tx: Tx,
  m: Manager,
  input: { email: string; role: InviteRole; companyId?: string | null },
): Promise<CreatedInvitation> {
  if (input.role === 'master') {
    requireMaster(m);
    if (input.companyId) throw new InboxError(400, 'invalid_request');
  } else {
    if (!input.companyId) throw new InboxError(400, 'invalid_request');
    if (!m.isMaster && input.role !== 'agent') throw new InboxError(403, 'forbidden');
    // A company admin naming any company they do not admin gets 403, whatever the id: existence
    // is never probed (AD-048).
    requireAdminOf(m, input.companyId);
    if (!m.isMaster) {
      // An agent invitation must not turn an admin of this company into an agent (PO Q6).
      const [admin] = await tx
        .select({ id: companyMembers.id })
        .from(companyMembers)
        .innerJoin(users, eq(users.id, companyMembers.userId))
        .where(
          and(
            eq(companyMembers.companyId, input.companyId),
            eq(companyMembers.role, 'admin'),
            sql`lower(${users.email}) = ${normEmail(input.email)}`,
          ),
        );
      if (admin) throw new InboxError(403, 'forbidden');
    }
  }
  return insertInvitation(tx, m, {
    agencyId: m.agencyId,
    companyId: input.role === 'master' ? null : (input.companyId ?? null),
    email: input.email,
    role: input.role,
  });
}

export interface InvitationItem {
  id: string;
  email: string;
  role: InviteRole;
  company: { id: string; name: string } | null;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  state: InvitationState;
}

/** Pending, and expired of the last 30 days (criterion 28); RLS limits an admin to their companies. */
export async function listInvitations(
  tx: Tx,
  m: Manager,
  now = new Date(),
): Promise<InvitationItem[]> {
  const since = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const inviter = sql<string | null>`(select name from users where id = ${invitations.invitedBy})`;
  const rows = await tx
    .select({ i: invitations, companyName: companies.name, inviter })
    .from(invitations)
    .leftJoin(companies, eq(companies.id, invitations.companyId))
    .where(
      and(
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, since),
        m.isMaster ? undefined : eq(invitations.role, 'agent'),
      ),
    )
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  return rows.map(({ i, companyName, inviter: by }) => ({
    id: i.id,
    email: i.email,
    role: i.role as InviteRole,
    company: i.companyId ? { id: i.companyId, name: companyName ?? '' } : null,
    invitedBy: by,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    state: invitationState(i, now),
  }));
}

export async function revokeInvitation(tx: Tx, m: Manager, id: string, now = new Date()) {
  const [i] = await tx.select().from(invitations).where(eq(invitations.id, id)).for('update');
  if (!i) throw new InboxError(404, 'not_found');
  if (!m.isMaster && i.role !== 'agent') throw new InboxError(403, 'forbidden');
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
  companyId: string | null;
  agencyName: string;
  companyName: string | null;
  role: InviteRole;
  email: string;
  accountExists: boolean;
  state: InvitationState;
  /** With one agency only, its name says nothing beside the company's (AD-111). */
  mode: Mode;
}

async function invitationByToken(tx: Tx, token: string, lock: boolean) {
  if (!token || token.length > 128) throw new InboxError(404, 'not_found');
  const q = tx
    .select({ i: invitations })
    .from(invitations)
    .where(eq(invitations.tokenHash, hashSecret(token)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  return row.i;
}

const GONE: Record<Exclude<InvitationState, 'pending'>, string> = {
  accepted: 'used',
  revoked: 'revoked',
  expired: 'expired',
};

/**
 * Nobody joins a blocked agency or an archived company (29-accounts-security criteria 4-6,
 * AD-048): 409, and the invitation stays pending for when it is active again.
 */
function assertJoinable(
  agency: { status: string } | undefined,
  company: { status: string } | undefined,
): void {
  if (agency?.status === 'blocked') throw new InboxError(409, 'agency_blocked');
  if (company?.status === 'archived') throw new InboxError(409, 'company_archived');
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
  const [a] = await tx.select().from(agencies).where(eq(agencies.id, i.agencyId));
  const [c] = i.companyId
    ? await tx.select().from(companies).where(eq(companies.id, i.companyId))
    : [];
  assertJoinable(a, c);
  const [u] = await tx
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = ${i.email}`);
  return {
    agencyId: i.agencyId,
    companyId: i.companyId,
    agencyName: a?.name ?? '',
    companyName: c?.name ?? null,
    role: i.role as InviteRole,
    email: i.email,
    accountExists: !!u,
    state,
    mode: await getMode(tx),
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
): Promise<{ userId: string; agencyId: string; created: boolean }> {
  const i = await invitationByToken(tx, token, true);
  const state = invitationState(i, now);
  if (state !== 'pending') throw new InboxError(410, GONE[state]);
  const agency = await lockAgency(tx, i.agencyId);
  // Locked like setCompanyStatus does, so an archive and an accept cannot cross (AD-048).
  const [company] = i.companyId
    ? await tx.select().from(companies).where(eq(companies.id, i.companyId)).for('update')
    : [];
  assertJoinable(agency, company);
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
  if (i.companyId) await assertPersonRoom(tx, i.agencyId, i.companyId, i.email, true);
  if (!existing) {
    const u = await createUser(tx, {
      email: i.email,
      name: userName,
      password: who.password ?? '',
    });
    userId = u.id;
    created = true;
  }
  if (i.role === 'master') {
    await tx.insert(agencyMembers).values({ agencyId: i.agencyId, userId }).onConflictDoNothing();
  } else {
    await tx
      .insert(companyMembers)
      .values({
        agencyId: i.agencyId,
        companyId: i.companyId as string,
        userId,
        role: i.role as 'admin' | 'agent',
      })
      .onConflictDoUpdate({
        target: [companyMembers.companyId, companyMembers.userId],
        set: { role: i.role as 'admin' | 'agent' },
        // An agent invitation never demotes an admin; only a master changes roles (PO Q6).
        setWhere: i.role === 'agent' ? sql`${companyMembers.role} <> 'admin'` : undefined,
      });
  }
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
  return { userId, agencyId: i.agencyId, created };
}

// ------------------------------------------------------------------ shared core (api and CLI)
// The api routes and the operator CLI (`pnpm accounts`) both call these, so account rules live
// in one place. Permission checks and limits stay with the callers: the CLI is the operator and
// bypasses limits on purpose (Settled mid-build, Renato 2026-12-20).

/** Creates an agency and records `agency.created`; 400 on a bad name or slug, 409 `slug_taken`. */
export async function insertAgency(
  tx: Tx,
  actor: AuditActor,
  input: { name: string; slug: string; limits?: Limits; isDefault?: boolean },
) {
  const name = input.name.trim();
  if (!name || name.length > 80 || !SLUG.test(input.slug)) {
    throw new InboxError(400, 'invalid_request');
  }
  const limits = parseLimits(input.limits ?? {});
  await assertModeTakesAgency(tx);
  const [a] = await tx
    .insert(agencies)
    .values({ name, slug: input.slug, limits, isDefault: input.isDefault ?? false })
    .onConflictDoNothing()
    .returning();
  if (!a) throw new InboxError(409, 'slug_taken');
  await audit(tx, actor, {
    agencyId: a.id,
    action: 'agency.created',
    targetType: 'agency',
    targetId: a.id,
    detail: { name, slug: a.slug, limits },
  });
  return a;
}

/**
 * Creates a company in an agency and records `company.created`; 404 for an unknown agency. The
 * agency's first company is its default (AD-106); the lock keeps two creates from both being it.
 */
export async function insertCompany(tx: Tx, actor: AuditActor, agencyId: string, name: string) {
  const n = companyName(name);
  await lockModeForCompany(tx);
  await lockAgency(tx, agencyId);
  await assertModeTakesCompany(tx, agencyId);
  const [found] = await tx
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.agencyId, agencyId), eq(companies.isDefault, true)));
  const [c] = await tx
    .insert(companies)
    .values({ agencyId, name: n, isDefault: !found })
    .returning();
  if (!c) throw new Error('company insert failed');
  await audit(tx, actor, {
    agencyId,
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
      set: { role: input.role },
    })
    .returning();
  if (!row) throw new Error('member upsert failed');
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: 'member.role_changed',
    targetType: 'user',
    targetId: u.id,
    detail: { name: u.name, email: u.email, role: input.role, companyName: c.name },
  });
  return row;
}

/** Makes someone master of an agency (idempotent); records `master.added` when new. */
export async function insertAgencyMaster(
  tx: Tx,
  actor: AuditActor,
  agencyId: string,
  userId: string,
) {
  const [a] = await tx.select({ id: agencies.id }).from(agencies).where(eq(agencies.id, agencyId));
  if (!a) throw new InboxError(404, 'not_found');
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw new InboxError(404, 'not_found');
  const [row] = await tx
    .insert(agencyMembers)
    .values({ agencyId, userId })
    .onConflictDoNothing()
    .returning();
  if (row) {
    await audit(tx, actor, {
      agencyId,
      action: 'master.added',
      targetType: 'user',
      targetId: userId,
      detail: { name: u.name, email: u.email },
    });
    return row;
  }
  const [existing] = await tx
    .select()
    .from(agencyMembers)
    .where(and(eq(agencyMembers.agencyId, agencyId), eq(agencyMembers.userId, userId)));
  if (!existing) throw new Error('master lookup failed');
  return existing;
}

// ------------------------------------------------------------------ companies (criteria 13, 17, 18)

export interface CompanyItem {
  id: string;
  name: string;
  status: 'active' | 'archived';
  timezone: string;
  members: number;
  /** The agency's first company (45-default-org criterion 7). */
  isDefault: boolean;
  /** Where its people sign in: its own domain, else the agency's (80-company-brand criterion 9). */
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

export async function createCompany(tx: Tx, m: Manager, name: string) {
  requireMaster(m);
  companyName(name);
  await lockModeForCompany(tx);
  await assertCompanyRoom(tx, m.agencyId);
  return insertCompany(tx, m, m.agencyId, name);
}

async function companyForUpdate(tx: Tx, id: string) {
  const [c] = await tx.select().from(companies).where(eq(companies.id, id)).for('update');
  if (!c) throw new InboxError(404, 'not_found');
  return c;
}

/** With the mode `individual` the agency takes the name too while both had the same one. */
export async function renameCompany(tx: Tx, m: Manager, id: string, name: string) {
  requireMaster(m);
  const n = companyName(name);
  const agency = (await getMode(tx)) === 'individual' ? await lockAgency(tx, m.agencyId) : null;
  const c = await companyForUpdate(tx, id);
  if (agency && agency.name === c.name && n !== c.name) {
    await tx
      .update(agencies)
      .set({ name: n, updatedAt: new Date() })
      .where(eq(agencies.id, agency.id));
    const limits = parseLimits(agency.limits);
    await audit(tx, m, {
      agencyId: agency.id,
      action: 'agency.updated',
      targetType: 'agency',
      targetId: agency.id,
      detail: { from: { name: agency.name, limits }, to: { name: n, limits } },
    });
  }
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

export async function setCompanyStatus(
  tx: Tx,
  m: Manager,
  id: string,
  status: 'active' | 'archived',
) {
  requireMaster(m);
  // Agency first, then the company: the order acceptInvitation takes, so an unarchive and an
  // accept never deadlock (29-accounts-security review finding 2).
  await lockModeForCompany(tx);
  await lockAgency(tx, m.agencyId);
  const c = await companyForUpdate(tx, id);
  if (c.status === status) return c;
  if (status === 'active') {
    await assertModeTakesCompany(tx, m.agencyId);
    await assertCompanyRoom(tx, m.agencyId);
  }
  const [row] = await tx
    .update(companies)
    .set({ status, updatedAt: new Date() })
    .where(eq(companies.id, id))
    .returning();
  await audit(tx, m, {
    agencyId: c.agencyId,
    companyId: c.id,
    action: status === 'archived' ? 'company.archived' : 'company.unarchived',
    targetType: 'company',
    targetId: c.id,
    detail: { name: c.name },
  });
  return row;
}

// ------------------------------------------------------------------ people (criteria 19-24)

export interface MemberItem {
  id: string;
  name: string;
  /** Null for masters when a company admin reads the list (criterion 22). */
  email: string | null;
  master: boolean;
  companies: { id: string; name: string; role: 'admin' | 'agent' }[];
}

export async function listMembers(tx: Tx, m: Manager): Promise<MemberItem[]> {
  const cms = await tx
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
  const masters = await tx
    .select({ userId: agencyMembers.userId, name: users.name, email: users.email })
    .from(agencyMembers)
    .innerJoin(users, eq(users.id, agencyMembers.userId))
    .where(eq(agencyMembers.agencyId, m.agencyId));
  const byId = new Map<string, MemberItem>();
  for (const r of masters) {
    byId.set(r.userId, {
      id: r.userId,
      name: r.name,
      email: m.isMaster ? r.email : null,
      master: true,
      companies: [],
    });
  }
  for (const r of cms) {
    const item = byId.get(r.userId) ?? {
      id: r.userId,
      name: r.name,
      email: r.email,
      master: false,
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

async function userInAgency(tx: Tx, agencyId: string, userId: string) {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw new InboxError(404, 'not_found');
  const usage = await agencyUsage(tx, agencyId, u.email);
  if (!usage.emailInAgency) throw new InboxError(422, 'not_in_agency');
  return u;
}

/**
 * A company admin's own step-down or leave (AD-048): only on themselves, only downwards, and only
 * while another admin of that company stays. The company row is locked first on every path that
 * changes a membership, so two admins stepping down at once are serialised, never deadlocked.
 */
export async function assertAnotherAdmin(tx: Tx, companyId: string, selfId: string): Promise<void> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(companyMembers)
    .where(
      and(
        eq(companyMembers.companyId, companyId),
        eq(companyMembers.role, 'admin'),
        ne(companyMembers.userId, selfId),
      ),
    );
  if ((row?.n ?? 0) < 1) throw new InboxError(409, 'last_admin');
}

/**
 * Master (PO Q6): sets a role, or adds someone already in the agency to a company. A company
 * admin may only step down to agent in a company they admin (AD-048).
 */
export async function setMemberRole(
  tx: Tx,
  m: Manager,
  companyId: string,
  userId: string,
  role: 'admin' | 'agent',
) {
  if (!m.isMaster) {
    requireAdminOf(m, companyId);
    if (userId !== m.id || role !== 'agent') throw new InboxError(403, 'forbidden');
    const c = await companyForUpdate(tx, companyId);
    await assertAnotherAdmin(tx, companyId, m.id);
    const [row] = await tx
      .update(companyMembers)
      .set({ role: 'agent' })
      .where(
        and(
          eq(companyMembers.companyId, companyId),
          eq(companyMembers.userId, m.id),
          eq(companyMembers.role, 'admin'),
        ),
      )
      .returning();
    if (!row) throw new InboxError(403, 'forbidden');
    const [u] = await tx.select().from(users).where(eq(users.id, m.id));
    await audit(tx, m, {
      agencyId: c.agencyId,
      companyId,
      action: 'member.role_changed',
      targetType: 'user',
      targetId: m.id,
      detail: { name: u?.name, email: u?.email, role: 'agent', companyName: c.name, self: true },
    });
    return row;
  }
  await lockAgency(tx, m.agencyId);
  await companyForUpdate(tx, companyId);
  const u = await userInAgency(tx, m.agencyId, userId);
  await assertPersonRoom(tx, m.agencyId, companyId, normEmail(u.email));
  return upsertCompanyMember(tx, m, { companyId, userId, role });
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
  const self = userId === m.id;
  if (!m.isMaster && cm.cm.role !== 'agent') {
    if (!self) throw new InboxError(403, 'forbidden');
    await assertAnotherAdmin(tx, companyId, m.id);
  }
  await tx.delete(companyMembers).where(eq(companyMembers.id, cm.cm.id));
  await leaveQueues(tx, m.agencyId, userId, companyId);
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
    agencyId: m.agencyId,
    companyId,
    action: 'member.removed',
    targetType: 'user',
    targetId: userId,
    detail: {
      name: cm.name,
      email: cm.email,
      companyName: cm.companyName,
      released: owned.length,
      ...(self ? { self: true } : {}),
    },
  });
  return owned.map((c) => ({ agencyId: c.agencyId, companyId: c.companyId, conversationId: c.id }));
}

/** Out of the queues of companies where the person no longer works (58-inbox-queues criterion 10). */
async function leaveQueues(tx: Tx, agencyId: string, userId: string, companyId?: string) {
  await tx
    .delete(queueMembers)
    .where(
      and(
        eq(queueMembers.userId, userId),
        eq(queueMembers.agencyId, agencyId),
        ...(companyId ? [eq(queueMembers.companyId, companyId)] : []),
        sql`not exists (select 1 from ${companyMembers} cm where cm.company_id = ${queueMembers.companyId} and cm.user_id = ${userId})`,
        sql`not exists (select 1 from ${agencyMembers} am where am.agency_id = ${queueMembers.agencyId} and am.user_id = ${userId})`,
      ),
    );
}

export async function addMaster(tx: Tx, m: Manager, userId: string) {
  requireMaster(m);
  await lockAgency(tx, m.agencyId);
  await userInAgency(tx, m.agencyId, userId);
  await insertAgencyMaster(tx, m, m.agencyId, userId);
}

/** Never the last master (criterion 23). */
export async function removeMaster(tx: Tx, m: Manager, userId: string) {
  requireMaster(m);
  await lockAgency(tx, m.agencyId);
  const rows = await tx
    .select({
      userId: agencyMembers.userId,
      id: agencyMembers.id,
      name: users.name,
      email: users.email,
    })
    .from(agencyMembers)
    .innerJoin(users, eq(users.id, agencyMembers.userId))
    .where(eq(agencyMembers.agencyId, m.agencyId));
  const target = rows.find((r) => r.userId === userId);
  if (!target) throw new InboxError(404, 'not_found');
  if (rows.length <= 1) throw new InboxError(409, 'last_master');
  await tx.delete(agencyMembers).where(eq(agencyMembers.id, target.id));
  await leaveQueues(tx, m.agencyId, userId);
  await audit(tx, m, {
    agencyId: m.agencyId,
    action: 'master.removed',
    targetType: 'user',
    targetId: userId,
    detail: { name: target.name, email: target.email },
  });
}

// ------------------------------------------------------------------ passwords (criteria 30, 31)

export async function insertReset(
  tx: Tx | Db,
  actor: AuditActor,
  userId: string,
  agencyId: string | null,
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
    agencyId,
    action: 'password_reset.created',
    targetType: 'user',
    targetId: userId,
    detail: { name: u.name, email: u.email },
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

/** A master resets only someone wholly inside the agency and not super-admin (criterion 30, C1). */
export async function createMemberReset(tx: Tx, m: Manager, userId: string) {
  requireMaster(m);
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw new InboxError(404, 'not_found');
  const usage = await agencyUsage(tx, m.agencyId, u.email);
  if (!usage.emailInAgency) throw new InboxError(404, 'not_found');
  const rows = (await tx.execute(
    sql`select user_outside_agency(${userId}::uuid, ${m.agencyId}::uuid) as outside`,
  )) as unknown as { outside: boolean }[];
  if (rows[0]?.outside !== false) throw new InboxError(403, 'forbidden');
  return insertReset(tx, m, userId, m.agencyId);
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

export interface AgencyItem {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'blocked';
  limits: Limits;
  usage: { companies: number; numbers: number; users: number };
  /** The agency's own host (06-white-label), or null. */
  domain: string | null;
  /** The installation's own agency (45-default-org criterion 7). */
  isDefault: boolean;
  createdAt: string;
}

const agencyItem = (a: typeof agencies.$inferSelect, u: Usage): AgencyItem => ({
  id: a.id,
  name: a.name,
  slug: a.slug,
  status: a.status,
  limits: parseLimits(a.limits),
  usage: { companies: u.companies, numbers: u.numbers, users: u.users },
  domain: a.domain ?? null,
  isDefault: a.isDefault,
  createdAt: a.createdAt.toISOString(),
});

/** One agency as the super-admin list shows it. */
export async function getAgencyItem(tx: Tx, id: string): Promise<AgencyItem> {
  const [a] = await tx.select().from(agencies).where(eq(agencies.id, id));
  if (!a) throw new InboxError(404, 'not_found');
  return agencyItem(a, await agencyUsage(tx, id));
}

/** Owner connection only. */
export async function listAgencies(tx: Tx): Promise<AgencyItem[]> {
  const rows = await tx
    .select()
    .from(agencies)
    .orderBy(desc(agencies.isDefault), asc(agencies.name), asc(agencies.id));
  const out: AgencyItem[] = [];
  for (const a of rows) out.push(agencyItem(a, await agencyUsage(tx, a.id)));
  return out;
}

export const SLUG = /^[a-z0-9-]{2,60}$/;

/** An agency slug from a name (45-default-org criterion 1): `principal` when too short. */
export function slugOf(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return s.length >= 2 ? s : 'principal';
}

/** The first of `<base>`, `<base>-2`, `<base>-3`... that no agency uses. */
export async function freeSlug(tx: Tx | Db, base: string): Promise<string> {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const candidate = `${base.slice(0, 60 - suffix.length).replace(/-+$/g, '')}${suffix}`;
    const [hit] = await tx
      .select({ id: agencies.id })
      .from(agencies)
      .where(eq(agencies.slug, candidate));
    if (!hit) return candidate;
  }
}

/** A new agency's default company, with the agency's name: every page of a company needs one. */
async function insertFirstCompany(tx: Tx, actor: AuditActor, a: { id: string; name: string }) {
  await assertCompanyRoom(tx, a.id);
  await insertCompany(tx, actor, a.id, a.name);
}

/**
 * Creates an agency with its first master (05-accounts criterion 4). With `masterSelf` the
 * super-admin becomes that master at once and no invitation is made (45-default-org criterion 8).
 */
export async function createAgency(
  tx: Tx,
  actor: AuditActor,
  input: { name: string; slug: string; limits: Limits; masterEmail?: string; masterSelf?: boolean },
) {
  if (input.masterSelf) {
    if (!actor.id) throw new InboxError(400, 'invalid_request');
    const a = await insertAgency(tx, actor, input);
    await insertFirstCompany(tx, actor, a);
    await insertAgencyMaster(tx, actor, a.id, actor.id);
    return { agency: agencyItem(a, await agencyUsage(tx, a.id)), invitation: null, master: true };
  }
  const masterEmail = input.masterEmail ?? '';
  if (!isEmail(normEmail(masterEmail))) throw new InboxError(400, 'invalid_request');
  const a = await insertAgency(tx, actor, input);
  await insertFirstCompany(tx, actor, a);
  const invitation = await insertInvitation(tx, actor, {
    agencyId: a.id,
    companyId: null,
    email: masterEmail,
    role: 'master',
  });
  return { agency: agencyItem(a, await agencyUsage(tx, a.id)), invitation, master: false };
}

export async function updateAgency(
  tx: Tx,
  actor: AuditActor,
  id: string,
  input: { name?: string; limits?: Limits },
) {
  const a = await lockAgency(tx, id);
  const set: Partial<typeof agencies.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 80) throw new InboxError(400, 'invalid_request');
    set.name = name;
  }
  // the limits of numbers and people are of each company; what v0.1.0 kept here stays for it
  if (input.limits !== undefined) {
    const { companies: _, ...rest } = parseLimits(a.limits);
    set.limits = { ...rest, ...parseLimits(input.limits) };
  }
  const [row] = await tx.update(agencies).set(set).where(eq(agencies.id, id)).returning();
  if (!row) throw new InboxError(404, 'not_found');
  await audit(tx, actor, {
    agencyId: id,
    action: 'agency.updated',
    targetType: 'agency',
    targetId: id,
    detail: {
      from: { name: a.name, limits: parseLimits(a.limits) },
      to: { name: row.name, limits: parseLimits(row.limits) },
    },
  });
  return agencyItem(row, await agencyUsage(tx, id));
}

/** A company as the super-admin sees it: never what is in its conversations. */
export interface WorkspaceItem {
  id: string;
  name: string;
  agencyId: string;
  agencyName: string;
  status: 'active' | 'archived';
  limits: Omit<Limits, 'companies'>;
  usage: CompanyUsage;
}

/** Every company of the installation, for the super-admin. Owner connection only. */
export async function listWorkspaces(tx: Tx, id?: string): Promise<WorkspaceItem[]> {
  const rows = await tx
    .select({ c: companies, agencyName: agencies.name })
    .from(companies)
    .innerJoin(agencies, eq(agencies.id, companies.agencyId))
    .where(id ? eq(companies.id, id) : undefined)
    .orderBy(asc(companies.name), asc(agencies.name), asc(companies.id));
  const out: WorkspaceItem[] = [];
  for (const { c, agencyName } of rows) {
    const { companies: _, ...limits } = parseLimits(c.limits);
    out.push({
      id: c.id,
      name: c.name,
      agencyId: c.agencyId,
      agencyName,
      status: c.status,
      limits,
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
  input: Omit<Limits, 'companies'>,
): Promise<WorkspaceItem> {
  const [found] = await tx
    .select({ agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, id));
  if (!found) throw new InboxError(404, 'not_found');
  await lockAgency(tx, found.agencyId);
  const c = await companyForUpdate(tx, id);
  const from = parseLimits(c.limits);
  const { companies: _, ...to } = parseLimits(input);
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

/** Block or unblock (criteria 10, 11): only the status flips; numbers follow `wa_numbers_to_run()`. */
export async function setAgencyStatus(
  tx: Tx,
  actor: AuditActor,
  id: string,
  status: 'active' | 'blocked',
) {
  // the mode's lock first, its check on the locked row: a block in between never skips it
  if (status === 'active') await lockMode(tx);
  const a = await lockAgency(tx, id);
  if (a.status !== status) {
    if (status === 'active') await assertModeTakesAgency(tx, id);
    await tx.update(agencies).set({ status, updatedAt: new Date() }).where(eq(agencies.id, id));
    await audit(tx, actor, {
      agencyId: id,
      action: status === 'blocked' ? 'agency.blocked' : 'agency.unblocked',
      targetType: 'agency',
      targetId: id,
      detail: { name: a.name },
    });
  }
  const [row] = await tx.select().from(agencies).where(eq(agencies.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  return agencyItem(row, await agencyUsage(tx, id));
}

export async function findUserForAdmin(tx: Tx, email: string) {
  const [u] = await tx
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${normEmail(email)}`);
  if (!u) throw new InboxError(404, 'not_found');
  const masters = await tx
    .select({ id: agencies.id, name: agencies.name })
    .from(agencyMembers)
    .innerJoin(agencies, eq(agencies.id, agencyMembers.agencyId))
    .where(eq(agencyMembers.userId, u.id));
  const cms = await tx
    .select({ id: agencies.id, name: agencies.name, role: companyMembers.role })
    .from(companyMembers)
    .innerJoin(agencies, eq(agencies.id, companyMembers.agencyId))
    .where(eq(companyMembers.userId, u.id));
  const map = new Map<string, { id: string; name: string; roles: string[] }>();
  for (const r of [...masters.map((x) => ({ ...x, role: 'master' })), ...cms]) {
    const it = map.get(r.id) ?? { id: r.id, name: r.name, roles: [] };
    if (!it.roles.includes(r.role)) it.roles.push(r.role);
    map.set(r.id, it);
  }
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    isSuperAdmin: u.isSuperAdmin,
    agencies: [...map.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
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
