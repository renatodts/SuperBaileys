import { randomUUID } from 'node:crypto';
import { takeSlot } from '@superbaileys/shared';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { testSlotLifetimeMs } from '../src/ai-routes.js';

// 21-ai-review-fixes criteria 1-5: in-flight slots on a sorted set, Redis-clocked.

const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://:exampleredispassword@127.0.0.1:6379';
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const keys: string[] = [];
const newKey = () => {
  const k = `test:slots:${randomUUID()}`;
  keys.push(k);
  return k;
};

afterAll(async () => {
  if (keys.length > 0) await redis.del(...keys);
  await redis.quit();
});

describe('takeSlot', () => {
  it('6 concurrent takes with limit 3 admit exactly 3 (criterion 1)', async () => {
    const key = newKey();
    const taken = await Promise.all(
      Array.from({ length: 6 }, () => takeSlot(redis, key, 3, 60_000)),
    );
    expect(taken.filter(Boolean)).toHaveLength(3);
    expect(await redis.zcard(key)).toBe(3);
  });

  it('a refused take adds nothing; a release frees exactly its own slot (criteria 1, 2)', async () => {
    const key = newKey();
    const a = await takeSlot(redis, key, 2, 60_000);
    const b = await takeSlot(redis, key, 2, 60_000);
    expect(await takeSlot(redis, key, 2, 60_000)).toBeNull();
    expect(await redis.zcard(key)).toBe(2);
    await a?.();
    await a?.();
    expect(await redis.zcard(key)).toBe(1);
    const c = await takeSlot(redis, key, 2, 60_000);
    expect(c).not.toBeNull();
    expect(await takeSlot(redis, key, 2, 60_000)).toBeNull();
    await b?.();
    await c?.();
    expect(await redis.zcard(key)).toBe(0);
  });

  it('a leaked slot stops counting after its lifetime, even under retries (criterion 4)', async () => {
    const key = newKey();
    expect(await takeSlot(redis, key, 1, 300)).not.toBeNull(); // never released: a crash
    expect(await takeSlot(redis, key, 1, 300)).toBeNull();
    await new Promise((r) => setTimeout(r, 150));
    expect(await takeSlot(redis, key, 1, 300)).toBeNull(); // a retry does not extend it
    await new Promise((r) => setTimeout(r, 200));
    const next = await takeSlot(redis, key, 1, 300);
    expect(next).not.toBeNull();
    await next?.();
  });

  it('the key expires with its longest member', async () => {
    const key = newKey();
    await takeSlot(redis, key, 3, 5_000);
    await takeSlot(redis, key, 3, 60_000);
    const ttl = await redis.pttl(key);
    expect(ttl).toBeGreaterThan(55_000);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('a test slot outlives the loop deadline, the timeout and the check (criterion 3, AD-137)', () => {
    expect(testSlotLifetimeMs(60_000)).toBe(220_000);
    expect(testSlotLifetimeMs(300_000)).toBe(460_000);
  });
});
