import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

/** Migrations shipped with this package (used in dev and tests; images set MIGRATIONS_DIR). */
export const defaultMigrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

/** Arbitrary constant shared by every process that migrates this database. */
const MIGRATION_LOCK_KEY = 7_302_118_001;

/**
 * Applies every pending migration over the owner connection. Holds a session advisory lock so
 * that replicas booting together migrate one after the other; drizzle applies the pending set
 * in a single transaction, so a failure leaves nothing of that run applied.
 */
export async function runMigrations(
  ownerUrl: string,
  migrationsFolder: string = defaultMigrationsDir,
): Promise<void> {
  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    try {
      await migrate(drizzle(sql), { migrationsFolder });
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
