// 93-privacy criterion 13: the sweep deletes the files of who was erased, twice, and tries again.

import { createDb, type DbHandle, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { UnrecoverableError } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processPrivacy } from '../src/privacy.js';

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const cos = await tx
      .insert(schema.companies)
      .values(['X', 'Y'].map((name) => ({ agencyId: a.id, name })))
      .returning();
    await tx.insert(schema.fileDeletions).values([
      ...Array.from({ length: 250 }, (_, i) => ({
        key: `x${i}`,
        agencyId: a.id,
        companyId: cos[0]?.id as string,
      })),
      { key: 'y', agencyId: a.id, companyId: cos[1]?.id as string },
    ]);
  });
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const left = () => withSystem(owner.db, (tx) => tx.$count(schema.fileDeletions));
const later = () =>
  withSystem(owner.db, (tx) =>
    tx.execute(sql`update file_deletions set due_at = due_at - interval '2 hours'`),
  );

describe('the sweep', () => {
  it('deletes every file, in every company, again an hour later, and one that failed until it goes', async () => {
    const deleted: string[] = [];
    let broken = true;
    const errors: string[] = [];
    const sweep = () =>
      processPrivacy(
        app.db,
        { type: 'privacy.sweep' },
        {
          store: {
            delete: async (key) => {
              if (key === 'y' && broken) throw new Error('storage is down');
              deleted.push(key);
            },
          },
          onError: (companyId) => errors.push(companyId),
        },
      );
    expect(await sweep()).toEqual({ deleted: 250, failed: 1 });
    expect(errors).toHaveLength(1);
    expect(await sweep()).toEqual({ deleted: 0, failed: 0 });
    broken = false;
    await later();
    expect(await sweep()).toEqual({ deleted: 251, failed: 0 });
    // the first ones are done; the one that failed has its second pass ahead
    expect(await left()).toBe(1);
    await later();
    await sweep();
    expect(await left()).toBe(0);
    expect(deleted.filter((k) => k === 'x0')).toHaveLength(2);
    expect(deleted.filter((k) => k === 'y')).toHaveLength(2);
  });

  it('applies the time each company chose, with no storage too (25)', async () => {
    const old = new Date(Date.now() - 400 * 24 * 3_600_000);
    await withSystem(owner.db, async (tx) => {
      const [x] = await tx
        .update(schema.companies)
        .set({ retentionMonths: 12, retentionFrom: old })
        .where(eq(schema.companies.name, 'X'))
        .returning();
      const [y] = await tx.select().from(schema.companies).where(eq(schema.companies.name, 'Y'));
      for (const c of [x, y])
        await tx.insert(schema.contacts).values({
          agencyId: c?.agencyId as string,
          companyId: c?.id as string,
          name: c?.name as string,
          createdAt: old,
          updatedAt: old,
        });
    });
    const seen: unknown[] = [];
    const job = { type: 'privacy.sweep' };
    await processPrivacy(app.db, job, { store: null, onRetention: (_c, d) => seen.push(d) });
    expect(seen).toMatchObject([{ contacts: 1, finished: true }]);
    const left = await withSystem(owner.db, (tx) => tx.select().from(schema.contacts));
    expect(left.map((c) => c.name)).toEqual(['Y']);
  });

  it('refuses a job that is not its own', async () => {
    await expect(
      processPrivacy(app.db, { type: 'x' }, { store: { delete: async () => undefined } }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
