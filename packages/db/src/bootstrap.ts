import { eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { hashPassword } from './password.js';
import { users } from './schema.js';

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
