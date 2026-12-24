// 93-privacy criterion 13: the sweep deletes the files of who was erased, twice, and tries again. And it empties and
// deletes the numbers somebody removed (127-remove-number criteria 6 to 9).
import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, type DbHandle, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  enqueueSend,
  REALTIME_CHANNEL,
  realtimeEventSchema,
  SUBSCRIBER_REDIS,
  WA_KEYS,
  WA_QUEUES,
  waSendQueueName,
} from '@superbaileys/shared';
import { Queue, UnrecoverableError } from 'bullmq';
import { eq, sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processPrivacy } from '../src/privacy.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const cos = await tx
      .insert(schema.workspaces)
      .values(['X', 'Y'].map((name) => ({ name })))
      .returning();
    await tx.insert(schema.fileDeletions).values([
      ...Array.from({ length: 250 }, (_, i) => ({
        key: `x${i}`,
        workspaceId: cos[0]?.id as string,
      })),
      { key: 'y', workspaceId: cos[1]?.id as string },
    ]);
  });
});
afterAll(async () => {
  await app.close();
  await owner.close();
  await tdb.drop();
  const keys = await redis.keys(`${prefix}:*`);
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
});

const left = () => withSystem(owner.db, (tx) => tx.$count(schema.fileDeletions));
const later = () =>
  withSystem(owner.db, (tx) =>
    tx.execute(sql`update file_deletions set due_at = due_at - interval '2 hours'`),
  );

describe('the sweep', () => {
  it('deletes every file, in every workspace, again an hour later, and one that failed until it goes', async () => {
    const deleted: string[] = [];
    let broken = true;
    const errors: string[] = [];
    const sweep = () =>
      processPrivacy(
        app.db,
        { type: 'privacy.sweep' },
        {
          redis,
          prefix,
          store: {
            delete: async (key) => {
              if (key === 'y' && broken) throw new Error('storage is down');
              deleted.push(key);
            },
          },
          onError: (workspaceId) => errors.push(workspaceId),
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

  it('applies the time each workspace chose, with no storage too (25)', async () => {
    const old = new Date(Date.now() - 400 * 24 * 3_600_000);
    await withSystem(owner.db, async (tx) => {
      const [x] = await tx
        .update(schema.workspaces)
        .set({ retentionMonths: 12, retentionFrom: old })
        .where(eq(schema.workspaces.name, 'X'))
        .returning();
      const [y] = await tx.select().from(schema.workspaces).where(eq(schema.workspaces.name, 'Y'));
      for (const c of [x, y])
        await tx.insert(schema.contacts).values({
          workspaceId: c?.id as string,
          name: c?.name as string,
          createdAt: old,
          updatedAt: old,
        });
    });
    const seen: unknown[] = [];
    const job = { type: 'privacy.sweep' };
    await processPrivacy(app.db, job, {
      redis,
      prefix,
      store: null,
      onRetention: (_c, d) => seen.push(d),
    });
    expect(seen).toMatchObject([{ contacts: 1, finished: true }]);
    const left = await withSystem(owner.db, (tx) => tx.select().from(schema.contacts));
    expect(left.map((c) => c.name)).toEqual(['Y']);
  });

  it('empties a removed number and forgets it, unless WhatsApp may still be told (127)', async () => {
    const [x] = await withSystem(owner.db, (tx) =>
      tx.select().from(schema.workspaces).where(eq(schema.workspaces.name, 'X')),
    );
    const workspaceId = x?.id as string;
    const sent = randomUUID();
    const rows = await withSystem(owner.db, async (tx) => {
      const numbers = await tx
        .insert(schema.waNumbers)
        .values(
          ['Gone', 'Waits', 'Kept'].map((label) => ({
            workspaceId,
            label,
            desiredState: label === 'Waits' ? ('logout' as const) : ('stopped' as const),
            status: 'logged_out' as const,
            removingAt: label === 'Kept' ? null : new Date(),
          })),
        )
        .returning();
      for (const n of numbers) {
        const [c] = await tx
          .insert(schema.contacts)
          .values({ workspaceId, name: n.label })
          .returning();
        const [chat] = await tx
          .insert(schema.conversations)
          .values({ workspaceId, waNumberId: n.id, contactId: c?.id })
          .returning();
        await tx.insert(schema.messages).values({
          workspaceId,
          waNumberId: n.id,
          conversationId: chat?.id as string,
          direction: 'out',
          kind: 'text',
          text: 'bye',
          authorType: 'system',
          status: 'pending',
          clientMessageId: n.label === 'Gone' ? sent : randomUUID(),
        });
      }
      return numbers;
    });
    const number = (label: string) => rows.find((n) => n.label === label)?.id as string;
    await enqueueSend(
      redis,
      {
        numberId: number('Gone'),
        workspaceId,
        clientMessageId: sent,
        to: '5511911112222@s.whatsapp.net',
        text: 'bye',
      },
      { prefix },
    );
    await redis.set(WA_KEYS.qr(number('Gone')), 'x', 'EX', 60);
    const sub = new Redis(REDIS_URL, SUBSCRIBER_REDIS);
    await sub.subscribe(REALTIME_CHANNEL);
    const told: string[] = [];
    sub.on('message', (_c, m) => {
      const e = realtimeEventSchema.parse(JSON.parse(m));
      if (e.workspaceId === workspaceId) told.push(e.kind);
    });

    const done: unknown[] = [];
    await processPrivacy(
      app.db,
      { type: 'privacy.sweep' },
      { redis, prefix, store: null, onRemoval: (of, d) => done.push([of.numberId, d]) },
    );
    expect(done).toHaveLength(2);
    expect(done).toEqual(
      expect.arrayContaining([
        [number('Gone'), { messages: 1, conversations: 1, gone: true, told: true }],
        [number('Waits'), { messages: 1, conversations: 1, gone: false, told: false }],
      ]),
    );
    const left = await withSystem(owner.db, async (tx) => ({
      numbers: (await tx.select().from(schema.waNumbers)).map((n) => n.label).sort(),
      messages: await tx.$count(schema.messages),
    }));
    expect(left).toEqual({ numbers: ['Kept', 'Waits'], messages: 1 });
    for (const name of [waSendQueueName(number('Gone')), WA_QUEUES.sendExpiry]) {
      const q = new Queue(name, { connection: redis, prefix });
      expect(await q.getJobCountByTypes('waiting', 'delayed', 'prioritized')).toBe(0);
      await q.close();
    }
    expect(await redis.exists(WA_KEYS.qr(number('Gone')))).toBe(0);
    await expect.poll(() => told.sort()).toEqual(['conversation', 'conversation', 'number']);
    sub.disconnect();
  });

  it('refuses a job that is not its own', async () => {
    await expect(
      processPrivacy(app.db, { type: 'x' }, { redis, prefix, store: null }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
