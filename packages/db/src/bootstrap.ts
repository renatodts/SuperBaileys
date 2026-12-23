import type { Currency } from '@superbaileys/bot-engine';
import { and, eq, sql } from 'drizzle-orm';
import {
  freeSlug,
  insertAgency,
  insertAgencyMaster,
  insertCompany,
  slugOf,
  upsertCompanyMember,
} from './accounts.js';
import type { Db } from './client.js';
import { setCurrency } from './currency.js';
import { InboxError } from './inbox.js';
import { lockMode, type Mode, setMode } from './mode.js';
import { hashPassword } from './password.js';
import { agencies, auditLog, companies, users } from './schema.js';

export const MIN_SUPERADMIN_PASSWORD = 12;

export type BootstrapResult = 'created' | 'exists' | 'skipped';

/**
 * Creates the first super-admin from env when none exists. Runs on the owner connection inside
 * one transaction holding an advisory lock, so concurrent boots create exactly one.
 * - a super-admin exists -> 'exists', nothing changes
 * - email or password unset -> 'skipped' (the caller logs a warning)
 * - password shorter than 12 characters -> throws
 */
export async function bootstrapSuperAdmin(
  ownerDb: Db,
  input: { email?: string | undefined; password?: string | undefined },
): Promise<BootstrapResult> {
  return ownerDb.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7302118003)`);
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.isSuperAdmin, true))
      .limit(1);
    if (existing.length > 0) return 'exists';
    const email = input.email?.trim().toLowerCase();
    const password = input.password;
    if (!email || !password) return 'skipped';
    if (password.length < MIN_SUPERADMIN_PASSWORD) {
      throw new Error(
        `SUPERADMIN_PASSWORD must have at least ${MIN_SUPERADMIN_PASSWORD} characters`,
      );
    }
    const passwordHash = await hashPassword(password);
    await tx.insert(users).values({ name: 'Super admin', email, passwordHash, isSuperAdmin: true });
    return 'created';
  });
}

export type SetupResult =
  | { status: 'created'; userId: string; agencyId: string }
  | { status: 'exists' }
  | { status: 'email_taken' };

/**
 * The first-install page (05-accounts criterion 2): creates the super-admin with a name, under the
 * same advisory lock as `bootstrapSuperAdmin`, and records `setup.completed`. Once any super-admin
 * exists it never creates another. In the same transaction (45-default-org criteria 1, 5) it makes
 * the super-admin master of the installation's default agency and admin of its default company:
 * both are created, named `companyName`, unless a default agency already exists (an install whose
 * agencies the CLI made before any super-admin), which is joined instead.
 */
export async function completeSetup(
  ownerDb: Db,
  input: {
    name: string;
    email: string;
    password: string;
    companyName: string;
    mode?: Mode;
    currency?: Currency;
  },
): Promise<SetupResult> {
  const companyName = input.companyName.trim();
  if (!companyName || companyName.length > 80) throw new InboxError(400, 'invalid_request');
  return ownerDb.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7302118003)`);
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.isSuperAdmin, true))
      .limit(1);
    if (existing.length > 0) return { status: 'exists' } as const;
    const email = input.email.trim().toLowerCase();
    const taken = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    if (taken.length > 0) return { status: 'email_taken' } as const;
    const passwordHash = await hashPassword(input.password);
    const [u] = await tx
      .insert(users)
      .values({ name: input.name, email, passwordHash, isSuperAdmin: true })
      .returning();
    if (!u) throw new Error('setup insert failed');
    await tx.insert(auditLog).values({
      agencyId: null,
      actorUserId: u.id,
      actorName: u.name,
      action: 'setup.completed',
      targetType: 'user',
      targetId: u.id,
      detail: { email: u.email },
    });
    const actor = { id: u.id, name: u.name };
    await lockMode(tx);
    const [found] = await tx.select().from(agencies).where(eq(agencies.isDefault, true));
    let agencyId: string;
    let companyId: string | null;
    if (found) {
      agencyId = found.id;
      const [c] = await tx
        .select({ id: companies.id })
        .from(companies)
        .where(and(eq(companies.agencyId, found.id), eq(companies.isDefault, true)));
      companyId = c?.id ?? null;
    } else {
      const slug = await freeSlug(tx, slugOf(companyName));
      const a = await insertAgency(tx, actor, { name: companyName, slug, isDefault: true });
      agencyId = a.id;
      companyId = (await insertCompany(tx, actor, a.id, companyName)).id;
    }
    await insertAgencyMaster(tx, actor, agencyId, u.id);
    if (companyId) await upsertCompanyMember(tx, actor, { companyId, userId: u.id, role: 'admin' });
    // 91-operation-mode criterion 2: agencies the CLI made before may not fit
    await setMode(tx, actor, input.mode ?? 'agencies');
    if (input.currency) await setCurrency(tx, actor, input.currency);
    return { status: 'created', userId: u.id, agencyId } as const;
  });
}

/** True while no super-admin exists (first-install page). */
export async function setupNeeded(db: Db): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.isSuperAdmin, true))
    .limit(1);
  return rows.length === 0;
}
