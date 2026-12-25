import { randomUUID } from 'node:crypto';
import { publishRealtime, SUBSCRIBER_REDIS } from '@superbaileys/shared';
import { Redis } from 'ioredis';
import { afterAll, expect, it } from 'vitest';
import { RealtimeHub } from '../src/realtime.js';

const URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(URL, { maxRetriesPerRequest: null });
// connects when the test listens: made at once, on a busy machine it was connected before that and the test waited for ever
const subscriber = new Redis(URL, { ...SUBSCRIBER_REDIS, lazyConnect: true });

afterAll(() => {
  subscriber.disconnect();
  redis.disconnect();
});

it('hears events when it subscribes before the connection is ready, and after a drop', async () => {
  const hub = new RealtimeHub(subscriber);
  // the worst moment: connected, not ready yet
  const connected = new Promise<void>((done) => subscriber.once('connect', () => done()));
  subscriber.connect().catch(() => undefined);
  await connected;
  await hub.start();
  // subscribed and not ready yet, a drop here would leave it deaf for good
  expect(subscriber.status).toBe('ready');
  const workspaceId = randomUUID();
  let heard = 0;
  hub.add({
    ctx: { workspaceIds: [workspaceId] },
    send: () => {
      heard += 1;
    },
    close: () => undefined,
  });
  // published again on each try: what is sent while the connection is down is lost
  const hears = async (from: number) => {
    await publishRealtime(redis, { workspaceId, kind: 'conversation' });
    return heard > from;
  };
  await expect.poll(() => hears(0), { timeout: 5000 }).toBe(true);
  await redis.client('KILL', 'TYPE', 'pubsub');
  const before = heard;
  await expect.poll(() => hears(before), { timeout: 5000 }).toBe(true);
});
