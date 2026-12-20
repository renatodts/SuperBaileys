import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { assertRestrictedRole } from '../src/roles.js';
import { agencies, agencyMembers, companies, companyMembers, users } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

/** Postgres' own message, which drizzle wraps in a `cause`. */
async function pgError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    const e = err as Error & { cause?: Error };
    return e.cause?.message ?? e.message;
  }
  return 'no error';
}

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const ids = {
  agencyA: '',
  agencyB: '',
  companyX: '',
  companyY: '',
  companyZ: '',
  user1: '',
  user2: '',
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const [a, b] = await tx
      .insert(agencies)
      .values([
        { name: 'A', slug: 'a' },
        { name: 'B', slug: 'b' },
      ])
      .returning();
    const [u1, u2] = await tx
      .insert(users)
      .values([
        { name: 'One', email: 'one@example.com', passwordHash: 'x' },
        { name: 'Two', email: 'two@example.com', passwordHash: 'x' },
      ])
      .returning();
    if (!a || !b || !u1 || !u2) throw new Error('seed failed');
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !y || !z) throw new Error('seed failed');
    await tx.insert(agencyMembers).values([
      { agencyId: a.id, userId: u1.id },
      { agencyId: b.id, userId: u2.id },
    ]);
    await tx.insert(companyMembers).values([
      { agencyId: a.id, companyId: x.id, userId: u1.id },
      { agencyId: a.id, companyId: y.id, userId: u2.id },
      { agencyId: b.id, companyId: z.id, userId: u2.id },
    ]);
    Object.assign(ids, {
      agencyA: a.id,
      agencyB: b.id,
      companyX: x.id,
      companyY: y.id,
      companyZ: z.id,
      user1: u1.id,
      user2: u2.id,
    });
  });
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
  await tdb?.drop();
});

describe('agency isolation (criterion 9)', () => {
  it('returns only the rows of the agency in context', async () => {
    const a = await withTenant(app.db, { agencyId: ids.agencyA, companyIds: '*' }, async (tx) => ({
      companies: await tx.select().from(companies),
      agencyMembers: await tx.select().from(agencyMembers),
      companyMembers: await tx.select().from(companyMembers),
    }));
    expect(a.companies.map((c) => c.name).sort()).toEqual(['X', 'Y']);
    expect(a.agencyMembers).toHaveLength(1);
    expect(a.companyMembers).toHaveLength(2);

    const b = await withTenant(app.db, { agencyId: ids.agencyB, companyIds: '*' }, (tx) =>
      tx.select().from(companies),
    );
    expect(b.map((c) => c.name)).toEqual(['Z']);
  });

  it('does not leak the tenant setting to the next query on the pooled connection', async () => {
    const single = createDb(tdb.appUrl, { max: 1 });
    try {
      await withTenant(single.db, { agencyId: ids.agencyA, companyIds: '*' }, (tx) =>
        tx.select().from(companies),
      );
      expect(await single.db.select().from(companies)).toHaveLength(0);
    } finally {
      await single.close();
    }
  });
});

describe('no tenant set (criterion 10)', () => {
  it('returns 0 rows from every tenant table', async () => {
    expect(await app.db.select().from(companies)).toHaveLength(0);
    expect(await app.db.select().from(agencyMembers)).toHaveLength(0);
    expect(await app.db.select().from(companyMembers)).toHaveLength(0);
    expect(await app.db.select().from(agencies)).toHaveLength(0);
  });

  it('rejects inserts', async () => {
    expect(
      await pgError(app.db.insert(companies).values({ agencyId: ids.agencyA, name: 'sneaky' })),
    ).toMatch(/row-level security/);
  });
});

describe('cross-agency writes (criterion 11)', () => {
  it('rejects an insert for another agency', async () => {
    expect(
      await pgError(
        withTenant(app.db, { agencyId: ids.agencyA, companyIds: '*' }, (tx) =>
          tx.insert(companies).values({ agencyId: ids.agencyB, name: 'sneaky' }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('rejects moving a row to another agency', async () => {
    expect(
      await pgError(
        withTenant(app.db, { agencyId: ids.agencyA, companyIds: '*' }, (tx) =>
          tx.update(companies).set({ agencyId: ids.agencyB }).where(eq(companies.id, ids.companyX)),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('rejects a member row pointing at a company of another agency', async () => {
    expect(
      await pgError(
        withTenant(app.db, { agencyId: ids.agencyA, companyIds: '*' }, (tx) =>
          tx
            .insert(companyMembers)
            .values({ agencyId: ids.agencyA, companyId: ids.companyZ, userId: ids.user1 }),
        ),
      ),
    ).toMatch(/foreign key/);
  });
});

describe('company isolation (criterion 21)', () => {
  it('returns only the companies in context', async () => {
    const onlyX = await withTenant(
      app.db,
      { agencyId: ids.agencyA, companyIds: [ids.companyX] },
      async (tx) => ({
        members: await tx.select().from(companyMembers),
        companies: await tx.select().from(companies),
      }),
    );
    expect(onlyX.members.map((m) => m.companyId)).toEqual([ids.companyX]);
    expect(onlyX.companies.map((c) => c.name)).toEqual(['X']);

    const all = await withTenant(app.db, { agencyId: ids.agencyA, companyIds: '*' }, (tx) =>
      tx.select().from(companyMembers),
    );
    expect(all).toHaveLength(2);

    const none = await withTenant(app.db, { agencyId: ids.agencyA, companyIds: [] }, (tx) =>
      tx.select().from(companyMembers),
    );
    expect(none).toHaveLength(0);
  });

  it('rejects a write to a company outside the context', async () => {
    expect(
      await pgError(
        withTenant(app.db, { agencyId: ids.agencyA, companyIds: [ids.companyX] }, (tx) =>
          tx
            .insert(companyMembers)
            .values({ agencyId: ids.agencyA, companyId: ids.companyY, userId: ids.user1 }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('refuses ids that are not uuids', async () => {
    expect(
      await pgError(
        withTenant(
          app.db,
          { agencyId: ids.agencyA, companyIds: ["x') or true --"] },
          async () => 1,
        ),
      ),
    ).toMatch(/uuids/);
  });
});

describe('runtime role (criterion 12, 20)', () => {
  it('the app role is neither superuser nor BYPASSRLS', async () => {
    await expect(assertRestrictedRole(app.sql)).resolves.toBeUndefined();
  });

  it('the owner (superuser) connection is refused as a runtime role', async () => {
    await expect(assertRestrictedRole(owner.sql)).rejects.toThrow(/row level security/);
  });

  it('the app role cannot turn row level security off', async () => {
    const sql = postgres(tdb.appUrl, { max: 1, onnotice: () => {} });
    try {
      await expect(sql`alter table companies disable row level security`).rejects.toThrow(
        /must be owner/,
      );
    } finally {
      await sql.end();
    }
  });
});
