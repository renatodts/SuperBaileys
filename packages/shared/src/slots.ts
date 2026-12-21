import { randomUUID } from 'node:crypto';

// In-flight slots (21-ai-review-fixes criteria 1-5): at most `limit` calls of one key at a time,
// each slot freeing itself after `lifetimeMs` even if its process died. One sorted-set member per
// call, scored with its expiry on Redis' own clock, so a crash leaks one member for one lifetime
// only and no counter can go below 0.

/** The Redis commands the helper needs (ioredis' `Redis` fits). */
export interface SlotRedis {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  zrem(key: string, ...members: string[]): Promise<number>;
}

// Prunes expired members, then adds one only when fewer than ARGV[1] remain; the key lives as
// long as its longest member. Atomic, and `now` comes from Redis `TIME`, not the caller's clock.
const TAKE = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[1]) then return 0 end
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[2]), ARGV[3])
local top = redis.call('ZRANGE', KEYS[1], -1, -1, 'WITHSCORES')
redis.call('PEXPIRE', KEYS[1], math.max(1, math.ceil(tonumber(top[2]) - now)))
return 1
`;

/**
 * Takes one of `key`'s `limit` slots for at most `lifetimeMs`. Returns the release function, or
 * null when every slot is taken. Releasing twice is harmless and never frees another call's slot.
 */
export async function takeSlot(
  redis: SlotRedis,
  key: string,
  limit: number,
  lifetimeMs: number,
): Promise<(() => Promise<void>) | null> {
  const member = randomUUID();
  const taken = await redis.eval(TAKE, 1, key, limit, Math.ceil(lifetimeMs), member);
  if (Number(taken) !== 1) return null;
  return async () => {
    await redis.zrem(key, member).catch(() => undefined);
  };
}
