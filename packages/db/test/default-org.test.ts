import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAgency,
  freeSlug,
  insertCompany,
  listAgencies,
  listCompanies,
  manageCtx,
  managerOf,
  slugOf,
} from '../src/accounts.js';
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
  invitations,
  users,
} from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 45-default-org: the installation's default agency and company. Each test gets a fresh database.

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
    companyName: 'Romantize Ltda',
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

describe('setup creates the default agency and company (criteria 1-4)', () => {
  it('creates the super-admin, master of the default agency and admin of its default company', async () => {
    const r = await setup();
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    const [a] = await owner.db.select().from(agencies);
    expect(a).toMatchObject({ name: 'Romantize Ltda', slug: 'romantize-ltda', isDefault: true });
    expect(r.agencyId).toBe(a?.id);
    const cs = await owner.db.select().from(companies);
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ name: 'Romantize Ltda', isDefault: true, agencyId: a?.id });
    const masters = await owner.db.select().from(agencyMembers);
    expect(masters.map((m) => m.userId)).toEqual([r.userId]);
    const members = await owner.db.select().from(companyMembers);
    expect(members.map((m) => [m.userId, m.role])).toEqual([[r.userId, 'admin']]);
    const actions = (await owner.db.select().from(auditLog)).map((l) => l.action).sort();
    expect(actions).toEqual(
      [
        'agency.created',
        'company.created',
        'master.added',
        'member.role_changed',
        'setup.completed',
      ].sort(),
    );
    // criterion 4: the session's agency is the default one, with its company
    const access = await loadAccess(app.db, r.userId, r.agencyId);
    expect(access.activeAgencyId).toBe(a?.id);
    expect(access.isMaster).toBe(true);
    expect(access.companies.map((c) => c.name)).toEqual(['Romantize Ltda']);
  });

  it('derives the slug: too short gives the default one, a taken slug gets a suffix', async () => {
    expect(slugOf('!!')).toBe('principal');
    expect(slugOf('Ação & Cia')).toBe('acao-cia');
    await owner.db.insert(agencies).values([
      { name: 'Old', slug: 'romantize-ltda' },
      { name: 'Old2', slug: 'romantize-ltda-2' },
      { name: 'Other', slug: 'other' },
    ]);
    expect(await freeSlug(owner.db, 'romantize-ltda')).toBe('romantize-ltda-3');
    expect(await freeSlug(owner.db, 'fresh')).toBe('fresh');
    // three agencies, none default: setup creates its own with a free slug
    const r = await setup();
    expect(r.status).toBe('created');
    const [d] = await owner.db.select().from(agencies).where(eq(agencies.isDefault, true));
    expect(d?.slug).toBe('romantize-ltda-3');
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

describe('setup on an install whose agencies came first (criterion 5)', () => {
  it('joins the default agency and its default company, creating nothing', async () => {
    const [a] = await owner.db
      .insert(agencies)
      .values({ name: 'Cliente', slug: 'cliente' })
      .returning();
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values({ agencyId: a.id, name: 'Loja' });
    await markDefaults();
    const r = await setup();
    expect(r.status).toBe('created');
    if (r.status !== 'created') return;
    expect(r.agencyId).toBe(a.id);
    expect(await owner.db.select().from(agencies)).toHaveLength(1);
    expect(await owner.db.select().from(companies)).toHaveLength(1);
    const members = await owner.db.select().from(companyMembers);
    expect(members.map((m) => [m.userId, m.role])).toEqual([[r.userId, 'admin']]);
    expect((await owner.db.select().from(agencyMembers)).map((m) => m.userId)).toEqual([r.userId]);
  });

  it('joins a default agency with no default company as master only', async () => {
    const [a] = await owner.db
      .insert(agencies)
      .values({ name: 'Cliente', slug: 'cliente' })
      .returning();
    if (!a) throw new Error('seed');
    await owner.db.insert(companies).values([
      { agencyId: a.id, name: 'L1' },
      { agencyId: a.id, name: 'L2' },
    ]);
    await markDefaults();
    const r = await setup();
    expect(r.status).toBe('created');
    expect(await owner.db.select().from(companies)).toHaveLength(2);
    expect(await owner.db.select().from(companyMembers)).toHaveLength(0);
    expect(await owner.db.select().from(agencyMembers)).toHaveLength(1);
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

describe('defaults first, self as master (criteria 7, 8)', () => {
  it('lists the default agency and company first, with isDefault', async () => {
    const r = await setup({ companyName: 'Zeta' });
    if (r.status !== 'created') throw new Error('setup');
    await owner.db.insert(agencies).values({ name: 'Alfa', slug: 'alfa' });
    await owner.db.insert(companies).values({ agencyId: r.agencyId, name: 'Beta' });
    const list = await withSystem(owner.db, (tx) => listAgencies(tx));
    expect(list.map((a) => [a.name, a.isDefault])).toEqual([
      ['Zeta', true],
      ['Alfa', false],
    ]);
    const access = await loadAccess(app.db, r.userId, r.agencyId);
    const m = managerOf(access, { id: r.userId, name: 'Renato' });
    if (!m) throw new Error('manager');
    const cs = await withTenant(app.db, manageCtx(m), (tx) => listCompanies(tx));
    expect(cs.map((c) => [c.name, c.isDefault])).toEqual([
      ['Zeta', true],
      ['Beta', false],
    ]);
  });

  it('masterSelf makes the super-admin master with no invitation', async () => {
    const r = await setup();
    if (r.status !== 'created') throw new Error('setup');
    const actor = { id: r.userId, name: 'Renato' };
    const out = await withSystem(owner.db, (tx) =>
      createAgency(tx, actor, { name: 'Cliente', slug: 'cliente', limits: {}, masterSelf: true }),
    );
    expect(out.master).toBe(true);
    expect(out.invitation).toBeNull();
    expect(out.agency.usage.users).toBe(1);
    // 86-agency-first-company criterion 1: with its default company here too
    expect(out.agency.usage.companies).toBe(1);
    const rows = await owner.db
      .select()
      .from(agencyMembers)
      .where(eq(agencyMembers.agencyId, out.agency.id));
    expect(rows.map((m) => m.userId)).toEqual([r.userId]);
    expect(await owner.db.select().from(invitations)).toHaveLength(0);
    const added = await owner.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.action} = 'master.added' and ${auditLog.agencyId} = ${out.agency.id}`);
    expect(added).toHaveLength(1);
    // the e-mail never triggers it: the own e-mail without masterSelf is an invitation
    const inv = await withSystem(owner.db, (tx) =>
      createAgency(tx, actor, {
        name: 'Outra',
        slug: 'outra',
        limits: {},
        masterEmail: 'renato@x.com',
      }),
    );
    expect(inv.master).toBe(false);
    expect(inv.invitation?.role).toBe('master');
  });

  it('masterSelf with no room for a user is refused and creates nothing', async () => {
    const r = await setup();
    if (r.status !== 'created') throw new Error('setup');
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          createAgency(
            tx,
            { id: r.userId, name: 'Renato' },
            { name: 'Cheia', slug: 'cheia', limits: { users: 0 }, masterSelf: true },
          ),
        ),
      ),
    ).toBe('422 limit_reached');
    expect(await owner.db.select().from(agencies).where(eq(agencies.slug, 'cheia'))).toHaveLength(
      0,
    );
  });

  it('without masterSelf a master e-mail is still required', async () => {
    expect(
      await err(
        withSystem(owner.db, (tx) =>
          createAgency(tx, { id: null, name: 'Plataforma' }, { name: 'X', slug: 'xx', limits: {} }),
        ),
      ),
    ).toBe('400 invalid_request');
  });
});

describe('every agency has a default company (86-agency-first-company)', () => {
  const actor = { id: null, name: 'Plataforma' };
  const create = (slug: string, limits = {}) =>
    withSystem(owner.db, (tx) =>
      createAgency(tx, actor, { name: 'CT Labs', slug, limits, masterEmail: 'm@x.com' }),
    );

  it('a new agency is born with it, audited (criterion 1)', async () => {
    const { agency } = await create('ct');
    expect(agency.usage.companies).toBe(1);
    const cs = await owner.db.select().from(companies);
    expect(cs.map((c) => [c.agencyId, c.name, c.isDefault, c.status])).toEqual([
      [agency.id, 'CT Labs', true, 'active'],
    ]);
    const log = await owner.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'company.created'));
    expect(log.map((l) => [l.agencyId, l.companyId, l.detail])).toEqual([
      [agency.id, cs[0]?.id, { name: 'CT Labs' }],
    ]);
  });

  it('no room for one company refuses the agency; room for one is enough (criterion 1)', async () => {
    expect(await err(create('zero', { companies: 0 }))).toBe('422 limit_reached');
    expect(await owner.db.select().from(agencies)).toHaveLength(0);
    expect((await create('one', { companies: 1 })).agency.usage.companies).toBe(1);
  });

  it('only the first company of an agency is the default, also at once (criterion 2)', async () => {
    const [a] = await owner.db.insert(agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const add = (name: string) =>
      withSystem(owner.db, (tx) => insertCompany(tx, actor, a.id, name));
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
