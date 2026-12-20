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

  it('updates and inbound are retried and kept a week; status events are not retried (AD-014)', async () => {
    const ids = { numberId: randomUUID(), agencyId: randomUUID(), companyId: randomUUID() };
    await publisher.update({
      type: 'wa.message.update',
      ...ids,
      at: new Date().toISOString(),
      change: 'read',
      waMessageId: 'X',
    });
    await publisher.status({
      type: 'wa.session.status',
      ...ids,
      at: new Date().toISOString(),
      sessionToken: 'token-123456',
      sessionStart: true,
      gatewayId: 'gw',
      status: 'connecting',
    });
    const q = new Queue(WA_QUEUES.messageUpdate, { connection: redis, prefix });
    const [job] = await q.getJobs(['waiting']);
    expect(job?.opts.removeOnComplete).toBe(true);
    expect(job?.opts.removeOnFail).toEqual({ age: 7 * 86_400 });
    expect(job?.opts.attempts).toBe(8);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 2_000 });
    const sq = new Queue(WA_QUEUES.sessionStatus, { connection: redis, prefix });
    const [status] = await sq.getJobs(['waiting']);
    expect(status?.opts.removeOnFail).toEqual({ age: 86_400 });
    expect(status?.opts.attempts).toBe(1);
    await q.obliterate({ force: true });
    await sq.obliterate({ force: true });
    await Promise.all([q.close(), sq.close()]);
  });
});
