import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type SQL, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { defaultMigrationsDir, runMigrations } from '../src/migrate.js';
import { APP_ROLE, ensureAppRole } from '../src/roles.js';

/** Owner connection to an existing database of the test server (dev compose by default). */
export const OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ??
  'postgres://superbaileys:examplepgpassword@127.0.0.1:5432/superbaileys';
export const TEST_APP_PASSWORD = 'testAppPassword1';

export interface TestDatabase {
  name: string;
  ownerUrl: string;
  appUrl: string;
  drop: () => Promise<void>;
}

function withDatabase(url: string, database: string, user?: string, password?: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
}

/** Arbitrary constant: one process at a time builds the template and touches the cluster-wide role. */
const TEMPLATE_LOCK_KEY = 7_302_118_003;

/** Names the template after everything that shapes it, so a changed migration makes a new one. */
function templateName(): string {
  const hash = createHash('sha256');
  const add = (label: string, file: string) => hash.update(label).update(readFileSync(file));
  for (const f of readdirSync(defaultMigrationsDir).sort()) {
    if (f.endsWith('.sql')) add(f, join(defaultMigrationsDir, f));
  }
  add('journal', join(defaultMigrationsDir, 'meta', '_journal.json'));
  add('roles', fileURLToPath(new URL('../src/roles.ts', import.meta.url)));
  return `sb_template_${hash.digest('hex').slice(0, 16)}`;
}

async function appRoleSignsIn(database: string): Promise<boolean> {
  const url = withDatabase(OWNER_URL, database, APP_ROLE, TEST_APP_PASSWORD);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select 1`;
    return true;
  } catch {
    return false;
  } finally {
    await sql.end();
  }
}

/**
 * Runs `use` with the migrated database that every test database is copied from: applying all
 * migrations again took most of a small file's time. The lock covers the copy too, so no other run
 * can drop the template meanwhile. It is built under another name and renamed when complete, so a
 * killed run leaves no half template.
 */
async function withTemplate(
  admin: postgres.Sql,
  use: (template: string) => Promise<unknown>,
): Promise<void> {
  const name = templateName();
  await admin`select pg_advisory_lock(${TEMPLATE_LOCK_KEY})`;
  try {
    const old = await admin<{ datname: string }[]>`
      select datname from pg_database where datname like 'sb\\_template\\_%'
    `;
    if (!old.some((d) => d.datname === name)) {
      for (const d of old) await admin.unsafe(`DROP DATABASE IF EXISTS ${d.datname} WITH (FORCE)`);
      const building = `${name}_building`;
      await admin.unsafe(`CREATE DATABASE ${building}`);
      await runMigrations(withDatabase(OWNER_URL, building));
      await ensureAppRole(withDatabase(OWNER_URL, building), TEST_APP_PASSWORD);
      await admin.unsafe(`ALTER DATABASE ${building} RENAME TO ${name}`);
    }
    // The role belongs to the whole server: a dev api on it may have given it another password.
    if (!(await appRoleSignsIn(new URL(OWNER_URL).pathname.slice(1)))) {
      await admin.unsafe(`ALTER ROLE ${APP_ROLE} PASSWORD '${TEST_APP_PASSWORD}'`);
    }
    await use(name);
  } finally {
    await admin`select pg_advisory_unlock(${TEMPLATE_LOCK_KEY})`;
  }
}

/** Builds the template before the first file, so no file races a process that sets up the role. */
export async function prepareTemplate(): Promise<void> {
  const admin = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  try {
    await withTemplate(admin, async () => {});
  } finally {
    await admin.end();
  }
}

/** Creates a database with every migration and the app role; `migrate: false` leaves it empty. */
export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const name = `sb_test_${randomBytes(6).toString('hex')}`;
  const admin = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  try {
    if (options.migrate === false) await admin.unsafe(`CREATE DATABASE ${name}`);
    else {
      await withTemplate(admin, (template) =>
        admin.unsafe(`CREATE DATABASE ${name} TEMPLATE ${template}`),
      );
    }
  } finally {
    await admin.end();
  }
  const ownerUrl = withDatabase(OWNER_URL, name);
  const appUrl = withDatabase(OWNER_URL, name, APP_ROLE, TEST_APP_PASSWORD);
  return {
    name,
    ownerUrl,
    appUrl,
    drop: async () => {
      const sql = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
      await sql.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await sql.end();
    },
  };
}

/** Lets every workspace use the AI connections of its organization, as the super-admin would. */
export const allowConnections = (tx: { execute: (q: SQL) => PromiseLike<unknown> }) =>
  tx.execute(sql`
    insert into workspace_ai_connections (workspace_id, connection_id)
    select c.id, x.id from companies c join ai_connections x on x.agency_id = c.agency_id
    on conflict do nothing`);
