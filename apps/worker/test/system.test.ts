import { randomBytes, randomUUID } from 'node:crypto';
import { PROCESSED_PINGS_KEY, QUEUES, type SystemPing } from '@superbaileys/shared';
import { Queue, QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { startSystemWorker } from '../src/system.js';

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const prefix = `test-${randomBytes(4).toString('hex')}`;
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const queue = new Queue(QUEUES.system, { connection: redis.duplicate(), prefix });
const events = new QueueEvents(QUEUES.system, { connection: redis.duplicate(), prefix });
const worker = startSystemWorker(redis, { prefix });

afterAll(async () => {
  await worker.close();
  await events.close();
  await queue.obliterate({ force: true });
  await queue.close();
  redis.disconnect();
});

describe('system queue (criterion 17)', () => {
  it('consumes a ping enqueued by the api and records its id', async () => {
    await events.waitUntilReady();
    const ping: SystemPing = {
      type: 'system.ping',
      id: randomUUID(),
      sentAt: new Date().toISOString(),
      from: 'api',
    };
    const job = await queue.add('system.ping', ping);
    await job.waitUntilFinished(events, 10_000);
    expect(await redis.sismember(PROCESSED_PINGS_KEY, ping.id)).toBe(1);
  });

  it('fails an invalid payload once, without retrying', async () => {
    await events.waitUntilReady();
    const job = await queue.add(
      'system.ping',
      { type: 'system.ping', id: 'nope' },
      { attempts: 3 },
    );
    await expect(job.waitUntilFinished(events, 10_000)).rejects.toThrow(/invalid system job/);
    const failed = await queue.getJob(job.id ?? '');
    expect(failed?.attemptsMade).toBe(1);
    expect(await failed?.getState()).toBe('failed');
  });
});
