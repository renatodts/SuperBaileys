import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type Db, setupNeeded } from '@superbaileys/db';
import type { Redis } from 'ioredis';

/** First-install code (05-accounts criteria 1, 2): only its SHA-256 is kept, in Redis. */
export const SETUP_KEY = 'setup:code';
export const SETUP_THROTTLE = { windowS: 15 * 60, perIp: 10 } as const;

const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function newSetupCode(): string {
  return [...randomBytes(20)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

/**
 * At boot: while no super-admin exists, store a fresh code and return it for the one boot log
 * line; once one exists, drop any code and return null.
 */
export async function prepareSetup(appDb: Db, redis: Redis): Promise<string | null> {
  if (!(await setupNeeded(appDb))) {
    await redis.del(SETUP_KEY);
    return null;
  }
  const code = newSetupCode();
  await redis.set(SETUP_KEY, sha(code));
  return code;
}

export async function checkSetupCode(redis: Redis, code: string): Promise<boolean> {
  const stored = await redis.get(SETUP_KEY);
  if (!stored || !code || code.length > 200) return false;
  const a = Buffer.from(stored, 'hex');
  const b = Buffer.from(sha(code), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

const failKey = (ip: string) => `setup:fail:${ip}`;

export async function setupThrottled(redis: Redis, ip: string): Promise<boolean> {
  return Number((await redis.get(failKey(ip))) ?? 0) >= SETUP_THROTTLE.perIp;
}

export async function recordSetupFailure(redis: Redis, ip: string): Promise<void> {
  await redis.multi().incr(failKey(ip)).expire(failKey(ip), SETUP_THROTTLE.windowS, 'NX').exec();
}
