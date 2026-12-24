import { randomUUID } from 'node:crypto';
import { WA_HISTORY_INBOUND_QUEUE, WA_QUEUES } from '@superbaileys/shared';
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

  it('names the organization in a history batch and in each message, as v0.1.0 asks (118 criterion 23)', async () => {
    const ids = { numberId: randomUUID(), workspaceId: randomUUID() };
    const message = {
      type: 'wa.message.inbound' as const,
      ...ids,
      waMessageId: 'H1',
      chatJid: '5511988887777@s.whatsapp.net',
      fromMe: false,
      timestamp: 1,
      kind: 'text' as const,
      text: 'oi',
      offline: true,
      at: new Date().toISOString(),
    };
    await publisher.history({
      type: 'wa.history.batch',
      ...ids,
      at: message.at,
      chatJid: message.chatJid,
      messages: [message],
    } as never);
    const q = new Queue(WA_HISTORY_INBOUND_QUEUE, { connection: redis, prefix });
    const [job] = await q.getJobs(['waiting']);
    const agencyId = '00000000-0000-4000-8000-0000000000ff';
    expect(job?.data).toMatchObject({ agencyId, messages: [{ agencyId, waMessageId: 'H1' }] });
    await q.obliterate({ force: true });
    await q.close();
  });

  it('updates and inbound are retried and kept a week; status events are not retried (AD-014)', async () => {
    const ids = { numberId: randomUUID(), workspaceId: randomUUID() };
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
