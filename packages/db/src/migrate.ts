import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { type MigrationMeta, readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { SEARCH_PATH } from './client.js';

/** Migrations shipped with this package (used in dev and tests; images set MIGRATIONS_DIR). */
export const defaultMigrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));

/** Arbitrary constant shared by every process that migrates this database. */
const MIGRATION_LOCK_KEY = 7_302_118_001;

/** Another process held a table for too long, or waited for one of ours in a circle. */
const BUSY = ['55P03', '40P01'];
const ATTEMPTS = 3;
const PAUSE_MS = 2_000;

/**
 * First statement of the run: the version before still works while this one migrates, so every table
 * is taken at once, in one order. The WhatsApp keys go first: a gateway that waits for them holds
 * nothing yet, and so loses no write (118-workspaces-only criterion 20).
 */
const LOCK_TABLES = `DO $lock$
DECLARE stmt text;
BEGIN
  SET LOCAL lock_timeout = '10s';
  SELECT 'LOCK TABLE ' || string_agg(format('public.%I', relname), ', '
      ORDER BY relname <> 'wa_auth_keys', relname) || ' IN ACCESS EXCLUSIVE MODE'
    INTO stmt FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
      AND pg_has_role(relowner, 'USAGE');
  IF stmt IS NOT NULL THEN EXECUTE stmt; END IF;
END $lock$`;

/** When the last migration that ran was made, or 0 on an empty database. */
async function lastApplied(sql: postgres.Sql): Promise<number> {
  const [t] = await sql`select to_regclass('drizzle.__drizzle_migrations') as name`;
  if (!t?.name) return 0;
  const [m] = await sql`select max(created_at) as at from drizzle.__drizzle_migrations`;
  return Number(m?.at ?? 0);
}

/** What drizzle's own `migrate` calls, which takes a folder and so leaves no place for the lock. */
interface Migrator {
  dialect: {
    migrate(
      m: MigrationMeta[],
      session: unknown,
      config: { migrationsFolder: string },
    ): Promise<void>;
  };
  session: unknown;
}

/**
 * Applies every pending migration over the owner connection. Holds a session advisory lock so
 * that replicas booting together migrate one after the other; drizzle applies the pending set
 * in a single transaction, so a failure leaves nothing of that run applied. A table that stays
 * busy is tried again.
 */
export async function runMigrations(
  ownerUrl: string,
  migrationsFolder: string = defaultMigrationsDir,
): Promise<void> {
  const sql = postgres(ownerUrl, {
    max: 1,
    onnotice: () => {},
    connection: { search_path: SEARCH_PATH },
  });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    try {
      const last = await lastApplied(sql);
      const migrations = readMigrationFiles({ migrationsFolder });
      migrations.find((m) => m.folderMillis > last)?.sql.unshift(LOCK_TABLES);
      const { dialect, session } = drizzle(sql) as unknown as Migrator;
      for (let attempt = 1; ; attempt++) {
        try {
          await dialect.migrate(migrations, session, { migrationsFolder });
          break;
        } catch (err) {
          const e = err as { code?: string; cause?: { code?: string } };
          const code = e.code ?? e.cause?.code ?? '';
          if (attempt === ATTEMPTS || !BUSY.includes(code)) throw err;
          await setTimeout(PAUSE_MS);
        }
      }
    } finally {
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
