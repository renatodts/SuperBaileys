import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceFlowReads, workerReadsDealData } from '../src/flow-reads.js';

// 87-bot-deal-fields criterion 17: the api saves a flow with the new keys only while the worker says
// it reads them.

function fakeRedis() {
  const keys = new Map<string, number>();
  return {
    keys,
    set: vi.fn(async (key: string, _v: string, _ex: 'EX', s: number) => {
      keys.set(key, Date.now() + s * 1000);
    }),
    get: vi.fn(async (key: string) => ((keys.get(key) ?? 0) > Date.now() ? '1' : null)),
    del: vi.fn(async (key: string) => keys.delete(key)),
  };
}

afterEach(() => vi.useRealTimers());

describe('the worker says what it reads', () => {
  it('while it runs, and takes it back on a clean stop', async () => {
    vi.useFakeTimers();
    const redis = fakeRedis();
    expect(await workerReadsDealData(redis)).toBe(false);
    const stop = await announceFlowReads(redis);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await workerReadsDealData(redis)).toBe(true);
    await stop();
    expect(await workerReadsDealData(redis)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(redis.keys.size).toBe(0);
  });

  it('a worker that died is forgotten within 90 seconds', async () => {
    vi.useFakeTimers();
    const redis = fakeRedis();
    await announceFlowReads(redis);
    vi.clearAllTimers();
    vi.setSystemTime(Date.now() + 91_000);
    expect(await workerReadsDealData(redis)).toBe(false);
  });

  it('an error or no answer from Redis is a no, and never stops the worker', async () => {
    const down = {
      set: () => Promise.reject(new Error('down')),
      get: () => Promise.reject(new Error('down')),
      del: () => Promise.reject(new Error('down')),
    };
    expect(await workerReadsDealData(down)).toBe(false);
    await expect((await announceFlowReads(down))()).resolves.toBeUndefined();
    vi.useFakeTimers();
    const mute = workerReadsDealData({ ...down, get: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await mute).toBe(false);
    const stop = await announceFlowReads({ ...fakeRedis(), del: () => new Promise(() => {}) });
    const stopped = stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await stopped;
  });
});
