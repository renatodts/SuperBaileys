import { WA_KEYS } from '@superbaileys/shared';
import type { Redis } from 'ioredis';

export const LOCK_TTL_MS = 30_000;
export const LOCK_RENEW_MS = 10_000;
/** A lock not confirmed for this long is treated as lost, even if no renewal failed (stall). */
export const LOCK_STALE_MS = 20_000;

/** Resolves once a connection without an offline queue can take commands. */
export function redisReady(redis: Redis): Promise<void> {
  if (redis.status === 'ready') return Promise.resolve();
  return new Promise((resolve) => redis.once('ready', () => resolve()));
}

const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export interface LockTimings {
  ttlMs: number;
  renewMs: number;
  staleMs: number;
}

const DEFAULT_TIMINGS: LockTimings = {
  ttlMs: LOCK_TTL_MS,
  renewMs: LOCK_RENEW_MS,
  staleMs: LOCK_STALE_MS,
};

/**
 * The one-owner lock of a number's session (AD-009). `redis` must be a dedicated connection with
 * a command timeout and no offline queue, so a stalled Redis fails a renewal instead of hanging.
 */
export class SessionLock {
  private timer: NodeJS.Timeout | undefined;
  private lastConfirmed = 0;
  private lost = false;
  private readonly key: string;
  private readonly timings: LockTimings;

  constructor(
    private readonly redis: Redis,
    numberId: string,
    readonly value: string,
    private readonly onLost: () => void,
    timings: Partial<LockTimings> = {},
    private readonly now: () => number = Date.now,
  ) {
    this.key = WA_KEYS.lock(numberId);
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
  }

  /** Takes the lock if free. Starts renewing on success. */
  async acquire(): Promise<boolean> {
    const ok = await this.redis.set(this.key, this.value, 'PX', this.timings.ttlMs, 'NX');
    if (ok !== 'OK') return false;
    this.lastConfirmed = this.now();
    this.timer = setInterval(() => void this.renew(), this.timings.renewMs);
    this.timer.unref();
    return true;
  }

  /** True while the last confirmed renewal is recent enough to trust. */
  isHeld(): boolean {
    if (this.lost || this.timer === undefined) return false;
    if (this.now() - this.lastConfirmed > this.timings.staleMs) {
      this.markLost();
      return false;
    }
    return true;
  }

  /** Checks with Redis that the lock is still ours (before a write that must be owner-only). */
  async confirm(): Promise<boolean> {
    if (!this.isHeld()) return false;
    try {
      return (await this.redis.get(this.key)) === this.value;
    } catch {
      return false;
    }
  }

  async renew(): Promise<void> {
    if (this.lost || this.timer === undefined) return;
    // A stall longer than the stale window (event loop paused, container frozen): another gateway
    // may already hold the number, so do not even try to extend.
    if (this.now() - this.lastConfirmed > this.timings.staleMs) {
      this.markLost();
      return;
    }
    try {
      const ok = await this.redis.eval(RENEW, 1, this.key, this.value, this.timings.ttlMs);
      if (ok === 1) {
        this.lastConfirmed = this.now();
        return;
      }
    } catch {
      // timeout or connection error: fall through
    }
    this.markLost();
  }

  async release(): Promise<void> {
    this.stopTimer();
    if (this.lost) return;
    this.lost = true;
    try {
      await this.redis.eval(RELEASE, 1, this.key, this.value);
    } catch {
      // the lock expires by itself
    }
  }

  private markLost(): void {
    if (this.lost) return;
    this.lost = true;
    this.stopTimer();
    this.onLost();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
