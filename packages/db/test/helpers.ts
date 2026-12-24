import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type SQL, sql } from 'drizzle-orm';
import { jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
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

/** Lets every workspace use every AI connection, as the super-admin would. */
export const allowConnections = (tx: { execute: (q: SQL) => PromiseLike<unknown> }) =>
  tx.execute(sql`
    insert into workspace_ai_connections (workspace_id, connection_id)
    select c.id, x.id from workspaces c cross join ai_connections x
    on conflict do nothing`);

/** The organization of the workspaces made since the update (migration 0085). */
export const LATER_ORGANIZATION = '00000000-0000-4000-8000-0000000000ff';

/** What v0.1.0 has above a workspace; only its state in the database is of interest here. */
export const agencies = pgTable('agencies', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  status: text('status'),
  domain: text('domain'),
  domainSetup: jsonb('domain_setup'),
  branding: jsonb('branding'),
});
export const agencyMembers = pgTable('agency_members', {
  agencyId: uuid('agency_id').notNull(),
  userId: uuid('user_id').notNull(),
});

type Runs = { execute: (q: SQL) => PromiseLike<unknown> };
const list = (ids: (string | undefined)[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** Makes each person an admin of each workspace. */
export const makeAdmins = (
  tx: Runs,
  users: (string | undefined)[],
  ...of: (string | undefined)[]
) =>
  tx.execute(sql`
    insert into workspace_members (workspace_id, user_id, role)
    select c.id, u.id, 'admin' from workspaces c cross join users u
    where c.id in (${list(of)}) and u.id in (${list(users)})
    on conflict (workspace_id, user_id) do update set role = 'admin'`);

/** Workspaces, still empty, as v0.1.0 left them: inside an organization. Its id. */
export async function insideOrganization(
  tx: Runs,
  o: { name?: string; domain?: string | null; branding?: object },
  ...of: (string | undefined)[]
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`
    insert into agencies (id, name, slug, domain, branding) values
      (${id}::uuid, ${o.name ?? 'Old'}, ${id}, ${o.domain ?? null}, ${JSON.stringify(o.branding ?? {})}::jsonb)`);
  if (of.length > 0)
    await tx.execute(sql`update workspaces set agency_id = ${id}::uuid where id in (${list(of)})`);
  return id;
}

/** v0.1.0 blocks an organization, or opens it again. */
export const blockOrganization = async (tx: Runs, id: string, blocked = true) =>
  tx.execute(sql`
    update agencies set status = ${blocked ? 'blocked' : 'active'}::agency_status where id = ${id}::uuid`);
