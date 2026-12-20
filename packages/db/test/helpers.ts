import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { runMigrations } from '../src/migrate.js';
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

/** Creates an empty database; `migrate` also applies migrations and creates the app role. */
export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const name = `sb_test_${randomBytes(6).toString('hex')}`;
  const admin = postgres(OWNER_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  await admin.end();
  const ownerUrl = withDatabase(OWNER_URL, name);
  const appUrl = withDatabase(OWNER_URL, name, APP_ROLE, TEST_APP_PASSWORD);
  if (options.migrate !== false) {
    await runMigrations(ownerUrl);
    await ensureAppRole(ownerUrl, TEST_APP_PASSWORD);
  }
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
