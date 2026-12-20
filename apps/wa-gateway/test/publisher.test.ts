import { randomUUID } from 'node:crypto';
import { WA_QUEUES } from '@superbaileys/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { Publisher } from '../src/publisher.js';
import { REDIS_URL } from './harness.js';

const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const prefix = `test-${randomUUID().slice(0, 8)}`;
const publisher = new Publisher(redis, prefix);

afterAll(async () => {
  await publisher.close();
  redis.disconnect();
});

describe('Publisher (criterion 25)', () => {
  it('refuses an event that does not match its schema, before it reaches Redis', async () => {
    await expect(
      publisher.status({ type: 'wa.session.status', status: 'connected' } as never),
    ).rejects.toThrow();
  });

  it('adds jobs that are removed when completed and kept a day when failed', async () => {
    await publisher.update({
      type: 'wa.message.update',
      numberId: randomUUID(),
      agencyId: randomUUID(),
      companyId: randomUUID(),
      at: new Date().toISOString(),
      change: 'read',
      waMessageId: 'X',
    });
    const q = new Queue(WA_QUEUES.messageUpdate, { connection: redis, prefix });
    const [job] = await q.getJobs(['waiting']);
    expect(job?.opts.removeOnComplete).toBe(true);
    expect(job?.opts.removeOnFail).toEqual({ age: 86_400 });
    await q.obliterate({ force: true });
    await q.close();
  });
});
