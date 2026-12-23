import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultMigrationsDir, runMigrations } from '../src/migrate.js';
import { findRlsGaps } from '../src/rls-coverage.js';
import { ensureAppRole } from '../src/roles.js';
import { createTestDatabase, TEST_APP_PASSWORD, type TestDatabase } from './helpers.js';

const dbs: TestDatabase[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) await db.drop();
});

async function tables(url: string): Promise<string[]> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await sql<{ name: string }[]>`
      select tablename as name from pg_tables where schemaname = 'public' order by 1
    `;
    return rows.map((r) => r.name);
  } finally {
    await sql.end();
  }
}

/** A copy of the real migrations plus one that fails half-way. */
function brokenMigrationsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sb-migrations-'));
  cpSync(defaultMigrationsDir, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const last = journal.entries[journal.entries.length - 1];
  journal.entries.push({ ...last, idx: last.idx + 1, tag: '9999_broken', when: last.when + 1 });
  writeFileSync(journalPath, JSON.stringify(journal));
  writeFileSync(
    join(dir, '9999_broken.sql'),
    'CREATE TABLE "half_applied" (id int);\n--> statement-breakpoint\nSELECT * FROM "missing_table";',
  );
  return dir;
}

describe('runMigrations (criterion 8)', () => {
  it('applies every migration to an empty database', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await runMigrations(db.ownerUrl);
    expect(await tables(db.ownerUrl)).toEqual([
      'agencies',
      'agency_ai_hidden',
      'agency_members',
      'ai_agent_mcp_tools',
      'ai_agent_skills',
      'ai_agents',
      'ai_connections',
      'ai_global_mcp_servers',
      'ai_global_skills',
      'ai_settings',
      'ai_skills',
      'ai_transcription',
      'ai_usage',
      'audit_log',
      'bot_agents',
      'bot_builder_applies',
      'bot_runs',
      'bot_webhook_calls',
      'bot_webhooks',
      'companies',
      'company_members',
      'contact_distinct',
      'contact_tags',
      'contact_wa_ids',
      'contacts',
      'conversations',
      'custom_fields',
      'deal_fields',
      'deal_items',
      'deal_sales',
      'deals',
      'erasures',
      'file_deletions',
      'http_credentials',
      'instance_settings',
      'invitations',
      'kb_chunks',
      'kb_documents',
      'mcp_servers',
      'merged_records',
      'messages',
      'password_resets',
      'pipelines',
      'privacy_requests',
      'queue_members',
      'queues',
      'quick_replies',
      'stages',
      'store_contacts',
      'store_events',
      'store_messages',
      'store_orders',
      'store_requests',
      'stores',
      'tag_merge_suggestions',
      'tag_suggestion_contacts',
      'tag_suggestions',
      'tags',
      'user_sessions',
      'users',
      'wa_auth_keys',
      'wa_contact_names',
      'wa_group_participants',
      'wa_groups',
      'wa_numbers',
    ]);
  });

  it('leaves nothing of a run applied when one migration fails', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await expect(runMigrations(db.ownerUrl, brokenMigrationsDir())).rejects.toThrow(
      /missing_table/,
    );
    expect(await tables(db.ownerUrl)).toEqual([]);
  });

  it('is a no-op when nothing is pending', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    await expect(runMigrations(db.ownerUrl)).resolves.toBeUndefined();
  });
});

describe('concurrent boots (criterion 24)', () => {
  it('two processes migrating at once both succeed and apply each migration once', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await Promise.all([runMigrations(db.ownerUrl), runMigrations(db.ownerUrl)]);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      const [row] = await sql<{ n: number }[]>`
        select count(*)::int as n from drizzle.__drizzle_migrations
      `;
      const journal = JSON.parse(
        readFileSync(join(defaultMigrationsDir, 'meta', '_journal.json'), 'utf8'),
      );
      expect(row?.n).toBe(journal.entries.length);
    } finally {
      await sql.end();
    }
  });
});

describe('panel language (65-i18n-web criterion 2a)', () => {
  it('keeps Portuguese for accounts that existed, and leaves new ones unset', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    const dir = mkdtempSync(join(tmpdir(), 'sb-migrations-'));
    cpSync(defaultMigrationsDir, dir, { recursive: true });
    const journalPath = join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 53);
    writeFileSync(journalPath, JSON.stringify(journal));
    await runMigrations(db.ownerUrl, dir);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      await sql`insert into users (name, email, password_hash) values ('Old', 'old@x.com', 'x')`;
      await runMigrations(db.ownerUrl);
      await sql`insert into users (name, email, password_hash) values ('New', 'new@x.com', 'x')`;
      const rows = await sql`select name, locale from users order by email desc`;
      expect(rows.map((r) => [r.name, r.locale])).toEqual([
        ['Old', 'pt-BR'],
        ['New', null],
      ]);
      await expect(sql`update users set locale = 'fr'`).rejects.toThrow('users_locale_check');
    } finally {
      await sql.end();
    }
  });
});

describe('rls coverage (criterion 22)', () => {
  it('the shipped schema has no gap', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      expect(await findRlsGaps(sql)).toEqual([]);
    } finally {
      await sql.end();
    }
  });

  it('reports a new tenant table without forced RLS, policy, company check or grants', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(`
        create table leaky (id int, agency_id uuid not null);
        create table half (id int, agency_id uuid not null, company_id uuid not null);
        alter table half enable row level security;
        alter table half force row level security;
        create policy half_tenant on half using (agency_id = app_current_agency());
        create table nogrant (id int, agency_id uuid not null);
        alter table nogrant enable row level security;
        alter table nogrant force row level security;
        create policy nogrant_tenant on nogrant using (agency_id = app_current_agency());
        revoke all on nogrant from superbaileys_app;
      `);
      const gaps = await findRlsGaps(sql);
      expect(gaps).toEqual([
        'half: has company_id but no policy checks app_company_visible',
        'leaky: row level security not enabled',
        'leaky: row level security not forced',
        'leaky: no policy',
        'nogrant: superbaileys_app lacks DML grants',
      ]);
    } finally {
      await sql.end();
    }
  });

  it('grants the app role DML on tables created after it (default privileges)', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    await ensureAppRole(db.ownerUrl, TEST_APP_PASSWORD);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(`create table later (id int)`);
      const [row] = await sql<{ ok: boolean }[]>`
        select has_table_privilege('superbaileys_app', 'public.later', 'INSERT') as ok
      `;
      expect(row?.ok).toBe(true);
    } finally {
      await sql.end();
    }
  });
});
