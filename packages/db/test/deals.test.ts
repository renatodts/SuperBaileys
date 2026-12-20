import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/client.js';
import { canTransition, checkValue, cleanText, ensurePipeline } from '../src/deals.js';
import { agencies, companies, contacts, deals, pipelines, stages } from '../src/schema.js';
import { withSystem, withTenant } from '../src/tenant.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

// 09-sales: tenant isolation of the funnel tables (criterion 33), the schema's one-way constraints
// (door 1) and the pure rules of deals.ts.

let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
const ids = { agency: '', other: '', x: '', y: '', z: '', cx: '', cy: '' };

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
    if (!a || !b) throw new Error('seed');
    const [x, y, z] = await tx
      .insert(companies)
      .values([
        { agencyId: a.id, name: 'X' },
        { agencyId: a.id, name: 'Y' },
        { agencyId: b.id, name: 'Z' },
      ])
      .returning();
    if (!x || !y || !z) throw new Error('seed');
    const [cx, cy] = await tx
      .insert(contacts)
      .values([
        { agencyId: a.id, companyId: x.id, name: 'Cx' },
        { agencyId: a.id, companyId: y.id, name: 'Cy' },
      ])
      .returning();
    Object.assign(ids, {
      agency: a.id,
      other: b.id,
      x: x.id,
      y: y.id,
      z: z.id,
      cx: cx?.id,
      cy: cy?.id,
    });
  });
});

afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
});

const inX = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: ids.agency, companyIds: [ids.x] }, fn);
const inY = <T>(fn: Parameters<typeof withTenant<T>>[2]) =>
  withTenant(app.db, { agencyId: ids.agency, companyIds: [ids.y] }, fn);

describe('funnel tables', () => {
  it('a tenant scoped to company X reads no pipeline, stage or deal of company Y (33)', async () => {
    const py = await inY((tx) => ensurePipeline(tx, ids.y));
    await inY(async (tx) => {
      const [s] = await tx.select().from(stages).where(eq(stages.pipelineId, py.id));
      await tx.insert(deals).values({
        agencyId: ids.agency,
        companyId: ids.y,
        pipelineId: py.id,
        stageId: s?.id ?? '',
        contactId: ids.cy,
        title: 'Y',
      });
    });
    const seen = await inX(async (tx) => ({
      p: await tx.select().from(pipelines),
      s: await tx.select().from(stages),
      d: await tx.select().from(deals),
    }));
    expect(seen).toEqual({ p: [], s: [], d: [] });
    await expect(inX((tx) => ensurePipeline(tx, ids.y))).rejects.toThrow();
  });

  it('refuses a deal on a contact of another company or a stage of another funnel (door 1)', async () => {
    const px = await withSystem(owner.db, (tx) => ensurePipeline(tx, ids.x));
    const py = await withSystem(owner.db, (tx) => ensurePipeline(tx, ids.y));
    const [sx] = await withSystem(owner.db, (tx) =>
      tx.select().from(stages).where(eq(stages.pipelineId, px.id)),
    );
    const [sy] = await withSystem(owner.db, (tx) =>
      tx.select().from(stages).where(eq(stages.pipelineId, py.id)),
    );
    const base = { agencyId: ids.agency, companyId: ids.x, pipelineId: px.id, title: 'T' };
    const insert = (row: Partial<typeof deals.$inferInsert>) =>
      withSystem(owner.db, (tx) =>
        tx.insert(deals).values({ ...base, stageId: sx?.id ?? '', contactId: ids.cx, ...row }),
      );
    await expect(insert({ contactId: ids.cy })).rejects.toThrow();
    await expect(insert({ stageId: sy?.id ?? '' })).rejects.toThrow();
    await expect(insert({ valueCents: 100_000_000_000 })).rejects.toThrow();
    await expect(insert({ status: 'won' })).rejects.toThrow(); // closed_at must be set
    await expect(insert({ lostReason: 'x' })).rejects.toThrow(); // only on a lost deal
    await expect(insert({ valueCents: 99_999_999_999 })).resolves.toBeDefined();
    // a stage holding a deal cannot be deleted, nor its contact
    await expect(
      withSystem(owner.db, (tx) => tx.delete(stages).where(eq(stages.id, sx?.id ?? ''))),
    ).rejects.toThrow();
    await expect(
      withSystem(owner.db, (tx) => tx.delete(contacts).where(eq(contacts.id, ids.cx))),
    ).rejects.toThrow();
  });

  it('keeps one default funnel per company', async () => {
    await expect(
      withSystem(owner.db, (tx) =>
        tx
          .insert(pipelines)
          .values({ agencyId: ids.agency, companyId: ids.x, name: 'Dup', isDefault: true }),
      ),
    ).rejects.toThrow();
  });
});

describe('rules', () => {
  it('allows only open↔won and open↔lost (21b)', () => {
    expect(canTransition('open', 'won')).toBe(true);
    expect(canTransition('open', 'lost')).toBe(true);
    expect(canTransition('won', 'open')).toBe(true);
    expect(canTransition('lost', 'open')).toBe(true);
    expect(canTransition('won', 'lost')).toBe(false);
    expect(canTransition('lost', 'won')).toBe(false);
    expect(canTransition('open', 'open')).toBe(false);
    expect(canTransition('won', 'won')).toBe(false);
  });

  it('checks values and text (8, 12)', () => {
    expect(checkValue(0)).toBe(0);
    expect(checkValue(null)).toBeNull();
    expect(() => checkValue(1.5)).toThrow();
    expect(() => checkValue(-1)).toThrow();
    expect(() => checkValue(100_000_000_000)).toThrow();
    expect(cleanText('  a  ', 5)).toBe('a');
    expect(() => cleanText('', 5)).toThrow();
    expect(() => cleanText('abcdef', 5)).toThrow();
    expect(() => cleanText('a\u0007', 5)).toThrow();
  });
});
