import { randomBytes, randomUUID } from 'node:crypto';
import {
  createDb,
  createWaNumber,
  type DbHandle,
  schema,
  type WaNumber,
  withSystem,
} from '@superbaileys/db';
import { createTestDatabase, type TestDatabase } from '@superbaileys/db/testing';
import { enqueueSend, WA_QUEUES, waSendQueueName } from '@superbaileys/shared';
import { Queue, QueueEvents } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processWaUpdate, startWaWorkers } from '../src/wa.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
let tdb: TestDatabase;
let owner: DbHandle;
let app: DbHandle;
let workers: ReturnType<typeof startWaWorkers>;
let number: WaNumber;
const queues: Queue[] = [];
const queue = (name: string) => {
  const q = new Queue(name, { connection: redis, prefix });
  queues.push(q);
  return q;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDb(tdb.ownerUrl, { max: 2 });
  app = createDb(tdb.appUrl, { max: 2 });
  const companyId = await withSystem(owner.db, async (tx) => {
    const [a] = await tx.insert(schema.agencies).values({ name: 'A', slug: 'a' }).returning();
    const [c] = await tx
      .insert(schema.companies)
      .values({ agencyId: a?.id as string, name: 'X' })
      .returning();
    return c?.id as string;
  });
  number = (await createWaNumber(owner.db, { companyId, label: 'n' })) as WaNumber;
  workers = startWaWorkers(redis, app.db, { prefix });
});

afterAll(async () => {
  await Promise.all(workers.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true }).catch(() => undefined);
    await q.close();
  }
  redis.disconnect();
  await app.close();
  await owner.close();
  await tdb.drop();
});

const row = async () =>
  (
    await withSystem(owner.db, (tx) =>
      tx.select().from(schema.waNumbers).where(eq(schema.waNumbers.id, number.id)),
    )
  )[0];
const tenant = () => ({
  numberId: number.id,
  agencyId: number.agencyId,
  companyId: number.companyId,
});

async function waitFor(check: () => Promise<boolean>, ms = 5000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

describe('worker consumers of gateway events', () => {
  it('applies session status events to the number (criterion 4)', async () => {
    const q = queue(WA_QUEUES.sessionStatus);
    const at = new Date();
    const base = {
      type: 'wa.session.status',
      ...tenant(),
      sessionToken: 'token-123',
      gatewayId: 'gw-1',
    };
    await q.add('s', { ...base, at: at.toISOString(), sessionStart: true, status: 'connecting' });
    await q.add('s', {
      ...base,
      at: new Date(at.getTime() + 1).toISOString(),
      sessionStart: false,
      status: 'connected',
      phone: '5511999998888',
    });
    await waitFor(async () => (await row())?.status === 'connected');
    expect(await row()).toMatchObject({
      phone: '5511999998888',
      ownerGateway: 'gw-1',
      sessionToken: 'token-123',
    });
  });

  it('sets last_message_at on inbound messages (criterion 22)', async () => {
    const q = queue(WA_QUEUES.inbound);
    const at = new Date();
    await q.add('i', {
      type: 'wa.message.inbound',
      ...tenant(),
      at: at.toISOString(),
      waMessageId: 'IN1',
      chatJid: '5511888887777@s.whatsapp.net',
      fromMe: false,
      timestamp: 1_800_000_000,
      kind: 'text',
      text: 'oi',
      offline: false,
    });
    await waitFor(async () => (await row())?.lastMessageAt?.getTime() === at.getTime());
  });

  it('fails an invalid payload once, without retrying (criterion 25)', async () => {
    const q = queue(WA_QUEUES.inbound);
    const events = new QueueEvents(WA_QUEUES.inbound, { connection: redis.duplicate(), prefix });
    await events.waitUntilReady();
    const job = await q.add('i', { type: 'wa.message.inbound', numberId: 'nope' }, { attempts: 3 });
    await expect(job.waitUntilFinished(events, 5000)).rejects.toThrow(/invalid wa.message.inbound/);
    const failed = await q.getJob(job.id as string);
    expect(failed?.attemptsMade).toBe(1);
    await events.close();
  });

  it('a sent update counts as the last message', async () => {
    const at = new Date(Date.now() + 60_000);
    await processWaUpdate(app.db, {
      type: 'wa.message.update',
      ...tenant(),
      at: at.toISOString(),
      change: 'sent',
      waMessageId: 'W1',
      clientMessageId: randomUUID(),
    });
    expect((await row())?.lastMessageAt?.getTime()).toBe(at.getTime());
  });

  it('expires a send still waiting at expiresAt, with no gateway holding the number (criterion 21)', async () => {
    const send = queue(waSendQueueName(number.id));
    // the worker's own update consumer completes the `failed` update and returns it
    const seen: string[] = [];
    const events = new QueueEvents(WA_QUEUES.messageUpdate, {
      connection: redis.duplicate(),
      prefix,
    });
    await events.waitUntilReady();
    events.on('completed', ({ returnvalue }) => {
      const u = (typeof returnvalue === 'string' ? JSON.parse(returnvalue) : returnvalue) as {
        reason?: string;
        change?: string;
        clientMessageId?: string;
      };
      if (u?.change === 'failed' && u.reason === 'expired' && u.clientMessageId)
        seen.push(u.clientMessageId);
    });
    const job = await enqueueSend(
      redis,
      { ...tenant(), to: '5511888887777', text: 'olá', expiresAt: new Date(Date.now() + 300) },
      { prefix },
    );
    expect(await send.getJob(job.clientMessageId)).toBeTruthy();
    await waitFor(async () => seen.includes(job.clientMessageId));
    expect(await send.getJob(job.clientMessageId)).toBeUndefined();
    await events.close();
  });
});
