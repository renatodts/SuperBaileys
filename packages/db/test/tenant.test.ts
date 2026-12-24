import { eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { assertRestrictedRole } from '../src/roles.js';
import { users, workspaceMembers, workspaces } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import {
  agencies,
  agencyMembers,
  createTestDatabase,
  insideOrganization,
  LATER_ORGANIZATION,
  type TestDatabase,
} from './helpers.js';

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
  workspaceX: '',
  workspaceY: '',
  workspaceZ: '',
  user1: '',
  user2: '',
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const [u1, u2] = await tx
      .insert(users)
      .values([
        { name: 'One', email: 'one@example.com', passwordHash: 'x' },
        { name: 'Two', email: 'two@example.com', passwordHash: 'x' },
      ])
      .returning();
    if (!u1 || !u2) throw new Error('seed failed');
    const [x, y, z] = await tx
      .insert(workspaces)
      .values([{ name: 'X' }, { name: 'Y' }, { name: 'Z' }])
      .returning();
    if (!x || !y || !z) throw new Error('seed failed');
    const agencyA = await insideOrganization(tx, { name: 'A' }, x.id, y.id);
    await insideOrganization(tx, { name: 'B' }, z.id);
    await tx.insert(workspaceMembers).values([
      { workspaceId: x.id, userId: u1.id },
      { workspaceId: y.id, userId: u2.id },
      { workspaceId: z.id, userId: u2.id },
    ]);
    Object.assign(ids, {
      agencyA,
      workspaceX: x.id,
      workspaceY: y.id,
      workspaceZ: z.id,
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

describe('isolation by workspace (criterion 9, 118 criterion 3)', () => {
  it('returns only the rows of the workspaces in context, of two former organizations too', async () => {
    const read = (...workspaceIds: string[]) =>
      withTenant(app.db, { workspaceIds }, async (tx) => ({
        workspaces: (await tx.select().from(workspaces)).map((c) => c.name).sort(),
        agencies: (await tx.select().from(agencies)).map((a) => a.name).sort(),
        members: (await tx.select().from(workspaceMembers)).map((m) => m.workspaceId).sort(),
        masters: (await tx.select().from(agencyMembers)).length,
      }));
    const { workspaceX, workspaceZ } = ids;
    expect(await read(workspaceX)).toEqual({
      workspaces: ['X'],
      agencies: ['A'],
      members: [workspaceX],
      masters: 0,
    });
    expect(await read(workspaceX, workspaceZ)).toEqual({
      workspaces: ['X', 'Z'],
      agencies: ['A', 'B'],
      members: [workspaceX, workspaceZ].sort(),
      masters: 0,
    });
    expect(await read()).toEqual({ workspaces: [], agencies: [], members: [], masters: 0 });
  });

  it("v0.1.0's scope and this one never add up", async () => {
    const names = (settings: Record<string, string>) =>
      app.db.transaction(async (tx) => {
        for (const [k, v] of Object.entries(settings))
          await tx.execute(sql`select set_config(${k}, ${v}, true)`);
        return (await tx.select().from(workspaces)).map((c) => c.name).sort();
      });
    expect(await names({ 'app.agency_id': ids.agencyA, 'app.company_ids': '*' })).toEqual([
      'X',
      'Y',
    ]);
    expect(
      await names({ 'app.agency_id': ids.agencyA, 'app.company_ids': ids.workspaceZ }),
    ).toEqual([]);
    expect(await names({ 'app.company_ids': '*' })).toEqual([]);
    expect(await names({ 'app.workspace_ids': ids.workspaceZ })).toEqual(['Z']);
  });

  it('v0.1.0 finds the organization filled in what this version writes (118 criterion 23)', async () => {
    const [later] = await withSystem(owner.db, (tx) =>
      tx.insert(workspaces).values({ name: 'Later' }).returning(),
    );
    const of = async (workspaceId: string | undefined) =>
      withTenant(app.db, { workspaceIds: [workspaceId ?? ''] }, async (tx) => {
        const [row] = await tx.execute<{ filled: string; expected: string }>(sql`
          with made as (
            insert into tags (workspace_id, name, color) values (${workspaceId}, 'filled', 'gray')
            returning agency_id, workspace_id)
          select made.agency_id as filled, c.agency_id as expected
          from made join workspaces c on c.id = made.workspace_id`);
        return row;
      });
    expect(await of(ids.workspaceX)).toEqual({ filled: ids.agencyA, expected: ids.agencyA });
    expect(await of(later?.id)).toEqual({
      filled: LATER_ORGANIZATION,
      expected: LATER_ORGANIZATION,
    });
    // going back to v0.1.0 opens them to nobody
    expect(
      await owner.db
        .select()
        .from(agencyMembers)
        .where(eq(agencyMembers.agencyId, LATER_ORGANIZATION)),
    ).toEqual([]);
  });

  it('does not leak the tenant setting to the next query on the pooled connection', async () => {
    const single = createDb(tdb.appUrl, { max: 1 });
    try {
      await withTenant(single.db, { workspaceIds: [ids.workspaceX] }, (tx) =>
        tx.select().from(workspaces),
      );
      expect(await single.db.select().from(workspaces)).toHaveLength(0);
    } finally {
      await single.close();
    }
  });
});

describe('no tenant set (criterion 10)', () => {
  it('returns 0 rows from every tenant table', async () => {
    expect(await app.db.select().from(workspaces)).toHaveLength(0);
    expect(await app.db.select().from(agencyMembers)).toHaveLength(0);
    expect(await app.db.select().from(workspaceMembers)).toHaveLength(0);
    expect(await app.db.select().from(agencies)).toHaveLength(0);
  });

  it('rejects inserts', async () => {
    expect(await pgError(app.db.insert(workspaces).values({ name: 'sneaky' }))).toMatch(
      /row-level security/,
    );
  });
});

describe('writes outside the scope (criterion 11)', () => {
  it('rejects a new workspace', async () => {
    expect(
      await pgError(
        withTenant(app.db, { workspaceIds: [ids.workspaceX] }, (tx) =>
          tx.insert(workspaces).values({ name: 'sneaky' }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('rejects moving a row to another workspace', async () => {
    expect(
      await pgError(
        withTenant(app.db, { workspaceIds: [ids.workspaceX] }, (tx) =>
          tx
            .update(workspaceMembers)
            .set({ workspaceId: ids.workspaceY })
            .where(eq(workspaceMembers.workspaceId, ids.workspaceX)),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('rejects a write to a workspace outside the context', async () => {
    expect(
      await pgError(
        withTenant(app.db, { workspaceIds: [ids.workspaceX] }, (tx) =>
          tx.insert(workspaceMembers).values({ workspaceId: ids.workspaceY, userId: ids.user1 }),
        ),
      ),
    ).toMatch(/row-level security/);
  });

  it('refuses ids that are not uuids', async () => {
    expect(
      await pgError(withTenant(app.db, { workspaceIds: ["x') or true --"] }, async () => 1)),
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
      await expect(sql`alter table workspaces disable row level security`).rejects.toThrow(
        /must be owner/,
      );
    } finally {
      await sql.end();
    }
  });
});
