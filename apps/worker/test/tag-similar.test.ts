// 64-tag-suggestions criterion 11 in the worker: the daily sweep stores the similar tags of every
// company once, tells the browsers only when the list changed, and one bad company stops nobody.

import { randomBytes } from 'node:crypto';
import { createDb, type DbHandle, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { type RealtimeEvent, TAG_SIMILAR_QUEUE } from '@superbaileys/shared';
import { Queue, UnrecoverableError, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { processTagSimilar, startTagSimilarWorker } from '../src/tag-similar.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let worker: Worker | undefined;
const seen: RealtimeEvent[] = [];
const realtime = async (e: RealtimeEvent) => {
  seen.push(e);
};
const companies: { agencyId: string; companyId: string }[] = [];

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    for (const slug of ['a', 'b']) {
      const [a] = await tx.insert(schema.agencies).values({ name: slug, slug }).returning();
      if (!a) throw new Error('seed');
      const [x] = await tx
        .insert(schema.companies)
        .values({ agencyId: a.id, name: 'X' })
        .returning();
      if (!x) throw new Error('seed');
      const tenant = { agencyId: a.id, companyId: x.id };
      companies.push(tenant);
      await tx
        .insert(schema.tags)
        .values(['VIP', 'Cliente VIP'].map((name) => ({ ...tenant, name, color: 'gray' })));
    }
  });
});

afterAll(async () => {
  await worker?.close();
  const q = new Queue(TAG_SIMILAR_QUEUE, { connection: redis, prefix });
  await q.removeJobScheduler('sweep');
  await q.obliterate({ force: true });
  await q.close();
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
});

const pairs = () => withSystem(owner.db, (tx) => tx.select().from(schema.tagMergeSuggestions));

it('refuses a job it does not know', async () => {
  await expect(processTagSimilar(app.db, { type: 'x' }, { realtime })).rejects.toBeInstanceOf(
    UnrecoverableError,
  );
});

it('sweeps every agency when started, and again without a change', async () => {
  worker = await startTagSimilarWorker(app.db, { redis, realtime, prefix });
  for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  const byCompany = (a: { companyId: string }, b: { companyId: string }) =>
    a.companyId.localeCompare(b.companyId);
  expect([...seen].sort(byCompany)).toEqual(
    companies.map((t) => ({ ...t, kind: 'contact' as const })).sort(byCompany),
  );
  expect(await pairs()).toHaveLength(2);
  expect(await processTagSimilar(app.db, { type: 'tag.similar' }, { realtime })).toEqual({
    companies: 2,
    changed: 0,
    failed: 0,
  });
  expect(seen).toHaveLength(2);
  expect(await pairs()).toHaveLength(2);
});
