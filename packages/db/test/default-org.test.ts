import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { insertCompany, LATER_AGENCY, listCompanies } from '../src/accounts.js';
import { loadAccess } from '../src/auth.js';
import { completeSetup } from '../src/bootstrap.js';
import { createDb, type DbHandle } from '../src/client.js';
import { InboxError } from '../src/inbox.js';
import {
  agencies,
  agencyMembers,
  auditLog,
  companies,
  companyMembers,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 45-default-org: the installation's default company, and what older migrations marked. Each test gets a fresh database.

let tdb: TestDatabase | undefined;
let owner: DbHandle;
let app: DbHandle;

beforeEach(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 3 });
  app = createDb(tdb.appUrl, { max: 3 });
});

afterAll(async () => {
  await owner?.close();
  await app?.close();
  await tdb?.drop();
});

const setup = (over: Partial<Parameters<typeof completeSetup>[1]> = {}) =>
  completeSetup(owner.db, {
    name: 'Renato',
    email: 'Renato@X.com',
    password: 'longenoughpass',
    companyName: 'Riviera Ltda',
    ...over,
  });

async function err(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof InboxError) return `${e.status} ${e.code}`;
    const x = e as Error & { cause?: Error };
    return x.cause?.message ?? x.message;
  }
  return 'ok';
}

/** The statements of a migration without their comments. */
function statements(name: string) {
  return readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8')
    .split('--> statement-breakpoint')
    .map((s) =>
      s
        .split('\n')
        .filter((l) => !l.startsWith('--'))
        .join('\n')
        .trim(),
    );
}

/** The data-only statements of migration 0038, run again on the current data. */
async function markDefaults() {
  const updates = statements('0038_default_org').filter((s) => s.startsWith('UPDATE'));
  expect(updates).toHaveLength(2);
  for (const u of updates) await owner.db.execute(sql.raw(u));
}

const flags = async () => ({
  agencies: (await owner.db.select().from(agencies)).map((a) => [a.slug, a.isDefault]).sort(),
  companies: (await owner.db.select().from(companies)).map((c) => [c.name, c.isDefault]).sort(),
});

describe('setup creates the default company (criteria 1-4)', () => {
  it('creates the super-admin, an admin of the default company', async () => {
    const r = await setup();
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    // for v0.1.0 alone: no default, and no master
    const as = await owner.db.select().from(agencies);
    expect(as).toMatchObject([{ id: LATER_AGENCY, isDefault: false, status: 'active' }]);
    expect(await owner.db.select().from(agencyMembers)).toHaveLength(0);
    const cs = await owner.db.select().from(companies);
    expect(cs).toMatchObject([{ name: 'Riviera Ltda', isDefault: true, agencyId: LATER_AGENCY }]);
    const members = await owner.db.select().from(companyMembers);
    expect(members.map((m) => [m.userId, m.role])).toEqual([[r.userId, 'admin']]);
    const actions = (await owner.db.select().from(auditLog)).map((l) => l.action).sort();
    expect(actions).toEqual(['company.created', 'member.role_changed', 'setup.completed']);
    // criterion 4: the session opens on it
    const access = await loadAccess(app.db, r.userId);
    expect(access.companies.map((c) => [c.name, c.role])).toEqual([['Riviera Ltda', 'admin']]);
  });

  it('refuses a blank company name and creates nothing', async () => {
    expect(await err(setup({ companyName: '   ' }))).toBe('400 invalid_request');
    expect(await err(setup({ companyName: 'x'.repeat(81) }))).toBe('400 invalid_request');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect(await owner.db.select().from(agencies)).toHaveLength(0);
  });

  it('rolls everything back when a later insert fails (criterion 3)', async () => {
    // a trigger makes the company insert fail after the user and agency were written
    await owner.db.execute(
      sql.raw(`create function fail_company() returns trigger language plpgsql as $f$
        begin raise exception 'boom'; end $f$;
        create trigger fail_company before insert on companies
        for each row execute function fail_company();`),
    );
    expect(await err(setup())).toContain('boom');
    expect(await owner.db.select().from(users)).toHaveLength(0);
    expect(await owner.db.select().from(agencies)).toHaveLength(0);
    expect(await owner.db.select().from(agencyMembers)).toHaveLength(0);
  });

  it('allows at most one default agency, and one default company per agency (criterion 2)', async () => {
    await owner.db.insert(agencies).values({ name: 'A', slug: 'a', isDefault: true });
    expect(
      await err(owner.db.insert(agencies).values({ name: 'B', slug: 'b', isDefault: true })),
    ).toMatch(/agencies_default_key|duplicate key/);
    const [a] = await owner.db.select().from(agencies);
    const [b] = await owner.db.insert(agencies).values({ name: 'B', slug: 'b' }).returning();
    if (!a || !b) throw new Error('seed');
    await owner.db.insert(companies).values({ agencyId: a.id, name: 'X', isDefault: true });
    expect(
      await err(owner.db.insert(companies).values({ agencyId: a.id, name: 'Y', isDefault: true })),
    ).toMatch(/companies_default_key|duplicate key/);
    // another agency may have its own default company
    expect(
      await err(owner.db.insert(companies).values({ agencyId: b.id, name: 'Z', isDefault: true })),
    ).toBe('ok');
  });
});

describe('setup on an install whose companies came first (criterion 5)', () => {
  it('joins the default company, creating nothing', async () => {
    const [a] = await owner.db
      .insert(agencies)
      .values({ name: 'Cliente', slug: 'cliente' })
      .returning();
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values([
      { agencyId: a.id, name: 'Antiga', createdAt: new Date(0) },
      { agencyId: a.id, name: 'Loja', isDefault: true },
    ]);
    const r = await setup();
    if (r.status !== 'created') throw new Error('setup');
    expect(await owner.db.select().from(agencies)).toHaveLength(1);
    expect(await owner.db.select().from(companies)).toHaveLength(2);
    const access = await loadAccess(app.db, r.userId);
    expect(access.companies.map((c) => [c.name, c.role])).toEqual([['Loja', 'admin']]);
  });
});

describe('migration 0038 marks existing defaults only (criterion 6)', () => {
  it('one agency with one company: both marked', async () => {
    const [a] = await owner.db.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values({ agencyId: a.id, name: 'X', status: 'archived' });
    await markDefaults();
    expect(await flags()).toEqual({ agencies: [['a', true]], companies: [['X', true]] });
  });

  it('one agency with two companies: only the agency', async () => {
    const [a] = await owner.db.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values([
      { agencyId: a.id, name: 'X' },
      { agencyId: a.id, name: 'Y' },
    ]);
    await markDefaults();
    expect(await flags()).toEqual({
      agencies: [['a', true]],
      companies: [
        ['X', false],
        ['Y', false],
      ],
    });
  });

  it('two agencies or none: nothing marked, nothing inserted', async () => {
    await markDefaults();
    expect(await flags()).toEqual({ agencies: [], companies: [] });
    const [a] = await owner.db.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    await owner.db.insert(agencies).values({ name: 'B', slug: 'b' });
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values({ agencyId: a.id, name: 'X' });
    await markDefaults();
    expect(await flags()).toEqual({
      agencies: [
        ['a', false],
        ['b', false],
      ],
      companies: [['X', false]],
    });
  });
});

describe('the default company', () => {
  const actor = { id: null, name: 'Platform' };
  const add = (name: string) => withSystem(owner.db, (tx) => insertCompany(tx, actor, name));

  it('is listed first (criterion 7)', async () => {
    const zeta = await add('Zeta');
    const beta = await add('Beta');
    const cs = await withTenant(app.db, { companyIds: [zeta.id, beta.id] }, (tx) =>
      listCompanies(tx),
    );
    expect(cs.map((c) => [c.name, c.isDefault])).toEqual([
      ['Zeta', true],
      ['Beta', false],
    ]);
  });

  it('is the first one made, also at once (86-agency-first-company criterion 2)', async () => {
    await Promise.all(['X', 'Y', 'Z'].map(add));
    const cs = await owner.db.select().from(companies);
    expect(cs).toHaveLength(3);
    expect(cs.filter((c) => c.isDefault)).toHaveLength(1);
  });

  it('migration 0068 fills what is missing and changes nothing else (criteria 3, 4)', async () => {
    const made = await owner.db
      .insert(agencies)
      .values(
        ['kept', 'active', 'archived', 'empty'].map((slug) => ({
          name: slug,
          slug,
          limits: { companies: 0 },
        })),
      )
      .returning();
    const id = (slug: string) => made.find((a) => a.slug === slug)?.id as string;
    const day = (n: number) => new Date(Date.UTC(2026, 0, n));
    await owner.db.insert(companies).values([
      { agencyId: id('kept'), name: 'K1', createdAt: day(1) },
      { agencyId: id('kept'), name: 'K2', createdAt: day(2), isDefault: true },
      { agencyId: id('active'), name: 'A1', createdAt: day(1), status: 'archived' },
      { agencyId: id('active'), name: 'A2', createdAt: day(3) },
      { agencyId: id('active'), name: 'A3', createdAt: day(2) },
      { agencyId: id('archived'), name: 'R1', createdAt: day(2), status: 'archived' },
      { agencyId: id('archived'), name: 'R2', createdAt: day(1), status: 'archived' },
    ]);
    // twice: the second run finds nothing to do
    for (let i = 0; i < 2; i++) {
      for (const s of statements('0068_agency_default_company')) await owner.db.execute(sql.raw(s));
    }
    const cs = await owner.db.select().from(companies);
    expect(cs).toHaveLength(8);
    expect(
      cs
        .filter((c) => c.isDefault)
        .map((c) => [c.name, c.status])
        .sort(),
    ).toEqual([
      ['A3', 'active'],
      ['K2', 'active'],
      ['R2', 'archived'],
      ['empty', 'active'],
    ]);
    const log = await owner.db.select().from(auditLog);
    const made0 = cs.find((c) => c.name === 'empty')?.id;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      action: 'company.created',
      agencyId: id('empty'),
      companyId: made0,
      targetId: made0,
      actorUserId: null,
      detail: { name: 'empty' },
    });
  });
});
