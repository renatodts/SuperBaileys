import { randomUUID } from 'node:crypto';
import { WA_KEYS } from '@superbaileys/shared';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { redisReady, SessionLock } from '../src/lock.js';
import { REDIS_URL, waitFor } from './harness.js';

const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const lockRedis = new Redis(REDIS_URL, {
  commandTimeout: 2000,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

beforeAll(() => redisReady(lockRedis));

afterAll(() => {
  redis.disconnect();
  lockRedis.disconnect();
});

describe('SessionLock (criteria 12, 13)', () => {
  it('only one of two contenders gets the lock', async () => {
    const id = randomUUID();
    const a = new SessionLock(lockRedis, id, 'gw-a:1', () => {});
    const b = new SessionLock(lockRedis, id, 'gw-b:2', () => {});
    const results = await Promise.all([a.acquire(), b.acquire()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await a.release();
    await b.release();
  });

  it('release deletes only its own value', async () => {
    const id = randomUUID();
    const a = new SessionLock(lockRedis, id, 'gw-a:1', () => {});
    await a.acquire();
    await redis.set(WA_KEYS.lock(id), 'gw-b:2');
    await a.release();
    expect(await redis.get(WA_KEYS.lock(id))).toBe('gw-b:2');
    await redis.del(WA_KEYS.lock(id));
  });

  it('reports the lock lost when its value changes', async () => {
    const id = randomUUID();
    let lost = false;
    const a = new SessionLock(
      lockRedis,
      id,
      'gw-a:1',
      () => {
        lost = true;
      },
      { renewMs: 50 },
    );
    await a.acquire();
    await redis.set(WA_KEYS.lock(id), 'gw-b:2');
    await waitFor(() => lost, 1000);
    await redis.del(WA_KEYS.lock(id));
  });

  it('reports the lock lost when Redis does not answer a renewal, without hanging', async () => {
    const id = randomUUID();
    let lostAt = 0;
    const a = new SessionLock(
      lockRedis,
      id,
      'gw-a:1',
      () => {
        lostAt = Date.now();
      },
      { renewMs: 100 },
    );
    await a.acquire();
    const pausedAt = Date.now();
    await redis.call('CLIENT', 'PAUSE', '4000', 'WRITE');
    await waitFor(() => lostAt > 0, 4000);
    expect(lostAt - pausedAt).toBeLessThan(3000);
    await redis.call('CLIENT', 'UNPAUSE');
    await a.release();
  });

  it('treats a lock not confirmed within the stale window as lost (event-loop stall)', async () => {
    const id = randomUUID();
    let clock = 1_000_000;
    let lost = false;
    const a = new SessionLock(
      lockRedis,
      id,
      'gw-a:1',
      () => {
        lost = true;
      },
      { renewMs: 60_000, staleMs: 20_000 },
      () => clock,
    );
    await a.acquire();
    expect(a.isHeld()).toBe(true);
    clock += 21_000;
    expect(a.isHeld()).toBe(false);
    expect(lost).toBe(true);
    await redis.del(WA_KEYS.lock(id));
  });
});
