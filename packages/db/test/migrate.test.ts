import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/client.js';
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

/** The real migrations that come before the one with this number. */
function migrationsBefore(idx: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'sb-migrations-'));
  cpSync(defaultMigrationsDir, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

/** A copy of the real migrations plus one more. */
function extraMigrationsDir(statements: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sb-migrations-'));
  cpSync(defaultMigrationsDir, dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const last = journal.entries[journal.entries.length - 1];
  journal.entries.push({ ...last, idx: last.idx + 1, tag: '9999_extra', when: last.when + 1 });
  writeFileSync(journalPath, JSON.stringify(journal));
  writeFileSync(join(dir, '9999_extra.sql'), statements);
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
      'workspace_ai_connections',
      'workspace_ai_hidden',
    ]);
  });

  it('leaves nothing of a run applied when one migration fails', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    const dir = extraMigrationsDir(
      'CREATE TABLE "half_applied" (id int);\n--> statement-breakpoint\nSELECT * FROM "missing_table";',
    );
    await expect(runMigrations(db.ownerUrl, dir)).rejects.toThrow(/missing_table/);
    expect(await tables(db.ownerUrl)).toEqual([]);
  });

  it('is a no-op when nothing is pending', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    await expect(runMigrations(db.ownerUrl)).resolves.toBeUndefined();
  });
});

describe('an update beside the version before (118-workspaces-only criterion 20)', () => {
  it('takes the WhatsApp keys first, then every table, before the first change', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    const dir =
      extraMigrationsDir(`CREATE TABLE seen AS SELECT c.relname::text AS name, current_setting('search_path') AS path FROM pg_locks l
      JOIN pg_class c ON c.oid = l.relation WHERE l.pid = pg_backend_pid() AND l.granted
        AND l.mode = 'AccessExclusiveLock' AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace`);
    const sql = postgres(db.ownerUrl, { max: 2, onnotice: () => {} });
    try {
      const before = await tables(db.ownerUrl);
      const busy = await sql.reserve();
      await busy`begin`;
      await busy`lock table agencies in row exclusive mode`;
      const run = runMigrations(db.ownerUrl, dir);
      await expect
        .poll(async () => {
          const rows = await sql`select granted, relation::regclass::text as name from pg_locks
            where mode = 'AccessExclusiveLock' and database = (select oid from pg_database
              where datname = current_database()) order by granted desc`;
          return rows.map((r) => [r.name, r.granted]);
        })
        .toEqual([
          ['wa_auth_keys', true],
          ['agencies', false],
        ]);
      await busy`commit`;
      busy.release();
      await run;
      const seen = await sql`select name, path from seen where name <> 'seen' order by 1`;
      expect(seen.map((r) => r.name)).toEqual(before);
      expect(seen[0]?.path).toBe('public');
    } finally {
      await sql.end();
    }
  });

  it('reads the tables, not the old names kept in the schema of the role', async () => {
    const db = await createTestDatabase();
    dbs.push(db);
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    await sql.unsafe(`create schema superbaileys_app;
      create view superbaileys_app.users as select 'old'::text as name;
      grant usage on schema superbaileys_app to superbaileys_app;
      grant select on superbaileys_app.users to superbaileys_app`);
    await sql.end();
    const old = postgres(db.appUrl, { max: 1 });
    const current = createDb(db.appUrl, { max: 1 });
    try {
      expect(await old`select name from users`).toEqual([{ name: 'old' }]);
      expect(await current.sql`select name from users`).toEqual([]);
    } finally {
      await old.end();
      await current.close();
    }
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
    await runMigrations(db.ownerUrl, migrationsBefore(53));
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

describe('from organizations to workspaces (118-workspaces-only)', () => {
  it('hides in each workspace what its organization hid, also when v0.1.0 changes it later', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await runMigrations(db.ownerUrl, migrationsBefore(80));
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    const hidden = async () =>
      (
        await sql`select c.name, h.ref from workspace_ai_hidden h
          join companies c on c.id = h.workspace_id order by 1, 2`
      ).map((r) => `${r.name} ${r.ref}`);
    try {
      await sql`with a as (insert into agencies (name, slug) values ('A', 'a'), ('B', 'b') returning id, name)
        insert into companies (agency_id, name)
          select id, name || n from a, generate_series(1, 2) n`;
      await sql`insert into agency_ai_hidden (agency_id, kind, ref)
        select id, 'tool', 'calculadora' from agencies where name = 'A'`;
      await runMigrations(db.ownerUrl);
      expect(await hidden()).toEqual(['A1 calculadora', 'A2 calculadora']);
      await sql`delete from agency_ai_hidden`;
      await sql`insert into agency_ai_hidden (agency_id, kind, ref)
        select id, 'tool', 'ler_pagina' from agencies where name = 'B'`;
      await sql`insert into companies (agency_id, name) select id, 'B3' from agencies where name = 'B'`;
      expect(await hidden()).toEqual(['B1 ler_pagina', 'B2 ler_pagina', 'B3 ler_pagina']);
    } finally {
      await sql.end();
    }
  });

  it('allows each AI connection only where it was used, also what v0.1.0 saves later (6, 8)', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await runMigrations(db.ownerUrl, migrationsBefore(81));
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    const allowed = async () =>
      (
        await sql`select c.name, x.name as conn from workspace_ai_connections w
          join companies c on c.id = w.workspace_id
          join ai_connections x on x.id = w.connection_id order by 1, 2`
      ).map((r) => `${r.name}: ${r.conn}`);
    try {
      await sql`with a as (insert into agencies (name, slug) values ('A', 'a'), ('B', 'b') returning id, name)
        insert into companies (agency_id, name)
          select id, name || n from a, generate_series(1, 2) n`;
      // the same name in both, and one that nobody uses
      await sql`insert into ai_connections (agency_id, name, preset, base_url)
        select id, n, 'openai', 'https://o.ai/v1'
        from agencies, unnest(array['OpenAI', 'OpenAI (A)', 'Spare']) n
        where n = 'OpenAI' or name = 'A'`;
      await sql`insert into ai_agents (agency_id, company_id, name, connection_id, model, max_tokens)
        select c.agency_id, c.id, 'Vendas', x.id, 'm', 10 from companies c
          join ai_connections x on x.agency_id = c.agency_id and x.name = 'OpenAI' where c.name = 'A1'`;
      await sql`insert into ai_transcription (agency_id, company_id, enabled, connection_id, model)
        select c.agency_id, c.id, false, x.id, 'm' from companies c
          join ai_connections x on x.agency_id = c.agency_id and x.name = 'OpenAI' where c.name = 'B2'`;
      await runMigrations(db.ownerUrl);
      expect(await allowed()).toEqual(['A1: OpenAI (A) 2', 'B2: OpenAI (B)']);
      await sql`update ai_agents set connection_id = (select id from ai_connections where name = 'Spare')`;
      expect(await allowed()).toEqual(['A1: OpenAI (A) 2', 'A1: Spare', 'B2: OpenAI (B)']);
      // an organization goes and its connection stays; a company goes with what it uses
      await sql`delete from agencies where name = 'A'`;
      expect(await allowed()).toEqual(['B2: OpenAI (B)']);
      expect((await sql`select 1 from ai_connections`).length).toBe(4);
    } finally {
      await sql.end();
    }
  });
});

/** What each workspace shows and opens after `seed` met migration 0082 (118 criteria 9, 10, 11). */
async function brandsAfter(seed: string) {
  const db = await createTestDatabase({ migrate: false });
  dbs.push(db);
  await runMigrations(db.ownerUrl, migrationsBefore(82));
  const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(seed);
    await runMigrations(db.ownerUrl);
    const [p] = await sql`select branding from instance_settings`;
    const all = (rows: Record<string, unknown>[]): Record<string, unknown[]> =>
      Object.fromEntries(rows.map((r) => [r.name, [r.branding, r.domain, r.domain_setup]]));
    return {
      platform: p?.branding,
      agencies: all(await sql`select name, branding, domain, domain_setup from agencies`),
      companies: all(await sql`select name, branding, domain, domain_setup from companies`),
    };
  } finally {
    await sql.end();
  }
}
const SOL = `insert into agencies (name, slug, branding, domain, domain_setup) values
  ('Sol', 'sol', '{"color": "#112233", "logo": {"key": "k", "type": "image/png"}}', 'sol.com', '{"live": {"domain": "sol.com"}}');
  insert into companies (agency_id, name, status) select id, n, s::company_status from agencies, (values ('S1', 'active'), ('S2', 'archived')) v (n, s);`;
const LOGO = { key: 'k', type: 'image/png' };

describe('the brand and the domain of an organization (118-workspaces-only)', () => {
  it('one: its brand is the default, and its domain goes to the one active workspace', async () => {
    const r = await brandsAfter(SOL);
    expect(r).toEqual({
      platform: { color: '#112233', logo: LOGO },
      agencies: { Sol: [{ color: '#112233', logo: LOGO }, null, null] },
      companies: { S1: [{}, 'sol.com', { live: { domain: 'sol.com' } }], S2: [{}, null, null] },
    });
  });
  it('in Personal the workspace keeps the brand as its own', async () => {
    const r =
      await brandsAfter(`${SOL} insert into instance_settings (id, mode) values (1, 'individual')
      on conflict (id) do update set mode = 'individual'`);
    expect(r.platform).toEqual({});
    // it had a logo and no name, so it showed the product's
    expect(r.companies.S1?.[0]).toEqual({ color: '#112233', logo: LOGO, appName: 'SuperBaileys' });
  });
  it('several: each workspace has its copy, and a domain with no one place waits', async () => {
    const claim = (domain: string, ago: string) => `jsonb_build_object('claim', jsonb_build_object(
      'domain', '${domain}', 'token', 't', 'at', to_char(now() - interval '${ago}', 'YYYY-MM-DD"T"HH24:MI:SS')))`;
    const r = await brandsAfter(`${SOL}
      insert into agencies (name, slug, branding, domain, domain_setup, status) values
        ('Two', 'two', '{"appName": "Two", "color": "#aa0000"}', 'two.com', null, 'active'),
        ('Own', 'own', '{}', 'own.com', null, 'active'),
        ('Off', 'off', '{}', 'off.com', null, 'blocked'),
        ('Old', 'old', '{}', null, ${claim('late.com', '9 days')}, 'active'),
        ('Many', 'many', '{}', null, ${claim('many.com', '1 day')}, 'active');
      insert into companies (agency_id, name, branding, domain) select id, n, b::jsonb, d from agencies
        join (values ('Two', 'T1', '{"appName": "Shop"}', null), ('Two', 'T2', '{"color": "#00aa00"}', null),
          ('Own', 'O1', '{}', 'shop.com'), ('Off', 'F1', '{}', null), ('Old', 'L1', '{}', null),
          ('Many', 'M1', '{}', null), ('Many', 'M2', '{}', null), ('Many', 'M3', '{}', null)) v (a, n, b, d) on v.a = agencies.name;
      -- somebody else registered the same host since
      update companies set domain_setup = ${claim('late.com', '1 day')} where name = 'M1';
      -- and one that went live before the later registration of its host ended
      update companies set domain_setup = ${claim('sun.com', '1 day')} where name = 'M3';
      alter table agencies disable trigger agencies_panel_domain;
      update agencies set domain = 'sun.com', domain_setup = null where name = 'Sol';
      alter table agencies enable trigger agencies_panel_domain`);
    expect(r.platform).toEqual({});
    expect(r.companies.S1?.slice(0, 2)).toEqual([
      { color: '#112233', logo: LOGO, appName: 'SuperBaileys' },
      'sun.com',
    ]);
    expect(r.companies.M3).toEqual([{}, null, null]);
    expect(r.companies.T1?.[0]).toEqual({ appName: 'Shop', color: '#aa0000' });
    expect(r.companies.T2?.[0]).toEqual({ appName: 'Two', color: '#00aa00' });
    expect(r.companies.O1?.[1]).toBe('shop.com');
    expect(r.companies.L1).toEqual([{}, null, null]);
    const domains = Object.fromEntries(Object.entries(r.agencies).map(([k, v]) => [k, v[1]]));
    expect(domains).toEqual({
      Sol: null,
      Two: 'two.com',
      Own: 'own.com',
      Off: 'off.com',
      Old: null,
      Many: null,
    });
    // a registration that was not finished holds no host
    expect(r.agencies.Many?.[2]).toBeNull();
  });
});

describe('the limits of an organization (118-workspaces-only criterion 12)', () => {
  it.each([
    ['business', { users: 3 }],
    ['individual', {}],
  ])('in %s each workspace gets %o', async (mode, limits) => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await runMigrations(db.ownerUrl, migrationsBefore(83));
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(`insert into agencies (name, slug, limits) values ('A', 'a', '{"companies": 2, "users": 3}');
        insert into companies (agency_id, name, status) select id, n, s::company_status from agencies, (values ('X', 'active'), ('Y', 'archived')) v (n, s);
        insert into instance_settings (id, mode) values (1, '${mode}') on conflict (id) do update set mode = excluded.mode`);
      await runMigrations(db.ownerUrl);
      const rows = await sql`select limits from companies`;
      expect(rows.map((r) => r.limits)).toEqual([limits, limits]);
    } finally {
      await sql.end();
    }
  });
});

describe('access by workspace alone (118-workspaces-only criteria 1, 3, 4)', () => {
  it('makes masters admins of what they saw, and takes in what v0.1.0 still writes', async () => {
    const db = await createTestDatabase({ migrate: false });
    dbs.push(db);
    await runMigrations(db.ownerUrl, migrationsBefore(84));
    const sql = postgres(db.ownerUrl, { max: 1, onnotice: () => {} });
    const members = async () =>
      Object.fromEntries(
        (
          await sql`select u.name || ' ' || c.name as k, m.role || coalesce(' ' || m.before_master, '') as v
            from company_members m join users u on u.id = m.user_id join companies c on c.id = m.company_id`
        ).map((r) => [r.k, r.v]),
      );
    const master = (agency: string, user: string) =>
      sql`insert into agency_members (agency_id, user_id) select a.id, u.id from agencies a, users u
        where a.name = ${agency} and u.name = ${user}`;
    try {
      await sql`insert into agencies (name, slug, status) values ('A', 'a', 'active'), ('B', 'b', 'active'), ('Off', 'off', 'blocked')`;
      await sql`insert into companies (agency_id, name, status) select a.id, c, s::company_status
        from (values ('A', 'A1', 'active'), ('A', 'A2', 'archived'), ('B', 'B1', 'active'), ('Off', 'O1', 'active')) v (a_name, c, s)
        join agencies a on a.name = a_name`;
      await sql`insert into users (name, email, password_hash) select n, n || '@x.com', 'x' from unnest(array['mara', 'ana', 'nina']) n`;
      await sql`insert into company_members (agency_id, company_id, user_id, role)
        select c.agency_id, c.id, u.id, r::company_role from (values ('mara', 'A1', 'agent'), ('ana', 'A1', 'admin'), ('ana', 'B1', 'agent')) v (u_name, c_name, r)
        join companies c on c.name = c_name join users u on u.name = u_name`;
      await master('A', 'mara');
      await master('Off', 'mara');
      await sql`insert into invitations (agency_id, email, role, token_hash, expires_at)
        select id, 'n@x.com', 'master', 'h', now() + interval '1 day' from agencies where name = 'A'`;

      await runMigrations(db.ownerUrl);
      const migrated = {
        'mara A1': 'admin agent',
        'mara A2': 'admin none',
        'mara O1': 'admin none',
        'ana A1': 'admin',
        'ana B1': 'agent',
      };
      expect(await members()).toEqual(migrated);
      expect([...(await sql`select name, status from companies order by name`)]).toEqual([
        { name: 'A1', status: 'active' },
        { name: 'A2', status: 'archived' },
        { name: 'B1', status: 'active' },
        { name: 'O1', status: 'archived' },
      ]);
      expect([...(await sql`select action from audit_log`)]).toEqual([
        { action: 'company.archived' },
      ]);
      expect((await sql`select 1 from invitations where revoked_at is null`).length).toBe(0);

      // v0.1.0, still up: a new master, a new company, and both masters gone
      await master('B', 'ana');
      await master('B', 'nina');
      await sql`insert into companies (agency_id, name) select id, 'B2' from agencies where name = 'B'`;
      expect(await members()).toEqual({
        ...migrated,
        'ana B1': 'admin agent',
        'ana B2': 'admin none',
        'nina B1': 'admin none',
        'nina B2': 'admin none',
      });
      await sql`delete from agency_members m using agencies a where a.id = m.agency_id and a.name = 'B'`;
      expect(await members()).toEqual(migrated);
      // a role that was set while they were a master is theirs
      await master('B', 'nina');
      await sql`update company_members m set role = 'agent' from companies c, users u
        where c.id = m.company_id and u.id = m.user_id and c.name = 'B1' and u.name = 'nina'`;
      await sql`delete from agency_members m using agencies a where a.id = m.agency_id and a.name = 'B'`;
      expect(await members()).toEqual({ ...migrated, 'nina B1': 'agent' });
      // and who is taken out of that company by this version is no master any more
      await master('B', 'nina');
      await sql`update company_members m set role = 'agent' from companies c, users u
        where c.id = m.company_id and u.id = m.user_id and c.name = 'B1' and u.name = 'nina'`;
      await sql`set search_path = public`;
      await sql`delete from company_members m using companies c, users u
        where c.id = m.company_id and u.id = m.user_id and c.name = 'B1' and u.name = 'nina'`;
      await sql`reset search_path`;
      expect((await members())['nina B1']).toBeUndefined();
      expect(
        (
          await sql`select 1 from agency_members m join agencies a on a.id = m.agency_id and a.name = 'B'`
        ).length,
      ).toBe(0);

      // this version: who is no admin of one of them is no master for v0.1.0, and keeps the others
      await sql`set search_path = public`;
      await sql`update company_members m set role = 'agent' from companies c, users u
        where c.id = m.company_id and u.id = m.user_id and c.name = 'A1' and u.name = 'mara'`;
      const left =
        await sql`select a.name from agency_members m join agencies a on a.id = m.agency_id`;
      expect(left.map((r) => r.name)).toEqual(['Off']);
      expect(await members()).toMatchObject({ 'mara A2': 'admin none' });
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
        create table fresh (id int, company_id uuid not null);
        create table nogrant (id int, agency_id uuid not null);
        alter table nogrant enable row level security;
        alter table nogrant force row level security;
        create policy nogrant_tenant on nogrant using (agency_id = app_current_agency());
        revoke all on nogrant from superbaileys_app;
      `);
      const gaps = await findRlsGaps(sql);
      expect(gaps).toEqual([
        'fresh: row level security not enabled',
        'fresh: row level security not forced',
        'fresh: no policy',
        'fresh: has a company but no policy checks app_workspace_visible',
        'half: has a company but no policy checks app_company_visible',
        'half: has a company but no policy checks app_workspace_visible',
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
