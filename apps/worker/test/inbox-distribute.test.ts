// 58-inbox-queues S2 in the worker: the scheduled sweep hands a waiting conversation to who is
// using the panel and tells the browsers.

import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, type DbHandle, ingestInbound, schema, withSystem } from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import {
  BOT_QUEUE,
  INBOX_DISTRIBUTE_QUEUE,
  markPanelOnline,
  type RealtimeEvent,
  scheduleInboxDistribute,
} from '@superbaileys/shared';
import { Queue, UnrecoverableError, type Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processInboxDistribute, startInboxDistributeWorker } from '../src/inbox-distribute.js';
import { processBotJob } from '../src/wa.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let worker: Worker | undefined;
const id = { agency: '', company: '', number: '', ana: '' };
const seen: RealtimeEvent[] = [];
const realtime = async (e: RealtimeEvent) => {
  seen.push(e);
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    if (!a) throw new Error('seed');
    const [x] = await tx.insert(schema.companies).values({ agencyId: a.id, name: 'X' }).returning();
    const [ana] = await tx
      .insert(schema.users)
      .values({ name: 'Ana', email: 'ana@x.com', passwordHash: 'x' })
      .returning();
    if (!x || !ana) throw new Error('seed');
    const tenant = { agencyId: a.id, companyId: x.id };
    await tx.insert(schema.companyMembers).values({ ...tenant, userId: ana.id });
    const [q] = await tx
      .insert(schema.queues)
      .values({ ...tenant, name: 'Vendas', autoAssign: true })
      .returning();
    if (!q) throw new Error('seed');
    await tx.insert(schema.queueMembers).values({ ...tenant, queueId: q.id, userId: ana.id });
    const [n] = await tx
      .insert(schema.waNumbers)
      .values({ ...tenant, label: 'Balcão', queueId: q.id })
      .returning();
    Object.assign(id, { agency: a.id, company: x.id, number: n?.id, ana: ana.id });
  });
});

afterAll(async () => {
  await worker?.close();
  const q = new Queue(INBOX_DISTRIBUTE_QUEUE, { connection: redis, prefix });
  await q.removeJobScheduler('sweep');
  await q.obliterate({ force: true });
  await q.close();
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
});

async function waiting(phone: number) {
  const r = await ingestInbound(app.db, {
    agencyId: id.agency,
    companyId: id.company,
    numberId: id.number,
    waMessageId: randomUUID(),
    chatJid: `551190000000${phone}@s.whatsapp.net`,
    fromMe: false,
    pushName: 'Cliente',
    timestamp: Math.floor(Date.now() / 1000),
    kind: 'text',
    text: 'oi',
  });
  return r?.conversationId as string;
}
const ownerOf = async (c: string) =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.conversations).where(eq(schema.conversations.id, c)),
    )
  )[0]?.ownerUserId;
const sweep = () =>
  processInboxDistribute(app.db, { type: 'inbox.distribute' }, { redis, realtime, prefix });

describe('inbox-distribute', () => {
  it('nobody using the panel: it waits; then the person gets it and the browsers hear', async () => {
    const c = await waiting(1);
    expect(await sweep()).toEqual({ assigned: 0, returned: 0, failed: 0, bots: 0 });
    // seen too long ago
    await markPanelOnline(redis, id.agency, id.ana, Date.now() - 61_000);
    expect((await sweep()).assigned).toBe(0);
    await markPanelOnline(redis, id.agency, id.ana);
    expect(await sweep()).toEqual({ assigned: 1, returned: 0, failed: 0, bots: 0 });
    expect(await ownerOf(c)).toBe(id.ana);
    expect(seen).toEqual([
      { agencyId: id.agency, companyId: id.company, conversationId: c, kind: 'conversation' },
    ]);
  });

  it('runs by itself on its schedule, once however many workers start', async () => {
    await markPanelOnline(redis, id.agency, id.ana);
    const c = await waiting(2);
    await scheduleInboxDistribute(redis, { prefix, everyMs: 200 });
    worker = await startInboxDistributeWorker(app.db, { redis, realtime, prefix, everyMs: 200 });
    await expect.poll(() => ownerOf(c), { timeout: 10_000 }).toBe(id.ana);
    const q = new Queue(INBOX_DISTRIBUTE_QUEUE, { connection: redis, prefix });
    expect(await q.getJobSchedulersCount()).toBe(1);
    await q.close();
  });

  it('asks the bot of a queue to start, once, and the job starts it (75-queue-bot 5, 9)', async () => {
    const c = await waiting(3);
    const [bot] = await withSystem(owner.db, async (tx) => {
      const made = await tx
        .insert(schema.botAgents)
        .values({
          agencyId: id.agency,
          companyId: id.company,
          name: 'Vendedor',
          active: true,
          flow: {
            version: 2,
            start: 'q',
            steps: {
              q: { type: 'question', text: 'Qual?', save: { to: 'var', name: 'v' }, next: 'f' },
              f: { type: 'handoff' },
            },
          },
        })
        .returning();
      await tx
        .update(schema.queues)
        .set({ botAgentId: made[0]?.id as string, botLinkedAt: new Date(Date.now() - 3_600_000) });
      await tx
        .update(schema.conversations)
        .set({ status: 'waiting', ownerType: 'none', ownerUserId: null, queueBotAt: new Date() })
        .where(eq(schema.conversations.id, c));
      return made;
    });
    // two sweeps before the job runs: still one job
    expect((await sweep()).bots).toBe(1);
    expect((await sweep()).bots).toBe(1);
    const q = new Queue(BOT_QUEUE, { connection: redis, prefix });
    try {
      const jobs = await q.getJobs();
      expect(jobs.map((j) => j.data)).toMatchObject([{ type: 'bot.enter', conversationId: c }]);
      const run = () =>
        processBotJob(app.db, jobs[0]?.data, { connection: redis, prefix, realtime });
      expect(await run()).toMatchObject({ sends: [{ text: 'Qual?' }] });
      expect(await run()).toMatchObject({ sends: [] });
      const [r] = await withSystem(owner.db, (tx) => tx.select().from(schema.botRuns));
      expect(r).toMatchObject({ agentId: bot?.id, conversationId: c, endedAt: null });
      expect((await sweep()).bots).toBe(0);
    } finally {
      await q.close();
      // the message it sent, and the next jobs of the run
      const keys = await redis.keys(`${prefix}:*`);
      if (keys.length) await redis.del(keys.filter((k) => !k.includes(INBOX_DISTRIBUTE_QUEUE)));
    }
  });

  it('refuses another payload', async () => {
    await expect(
      processInboxDistribute(app.db, { type: 'x' }, { redis, realtime }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
