import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnlineKeeper } from '../src/online.js';

// AD-068: the number is online only around bot typing: one state and one pair of timers per
// number, offline after 30 s idle or 2 min in a row, fail closed.

function keeper(opts: { fail?: () => boolean } = {}) {
  const wire: string[] = [];
  const logs: string[] = [];
  const k = new OnlineKeeper({
    send: async (s) => {
      if (opts.fail?.()) throw new Error('boom');
      wire.push(s);
    },
    log: (msg) => logs.push(msg),
  });
  return { k, wire, logs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('OnlineKeeper (AD-068)', () => {
  it('marks available once for concurrent chats and offline 30 s after the last typing', async () => {
    vi.useFakeTimers();
    const { k, wire, logs } = keeper();
    expect(await Promise.all([k.touch(), k.touch()])).toEqual([true, true]);
    expect(wire).toEqual(['available']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await k.touch()).toBe(true);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(k.isOnline).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(wire).toEqual(['available', 'unavailable']);
    expect(k.isOnline).toBe(false);
    expect(logs).toEqual(['presence online', 'presence offline']);
  });

  it('goes offline after 2 min online in a row and comes back only on new typing', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper();
    for (let t = 0; t < 120_000; t += 10_000) {
      await k.touch();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(wire).toEqual(['available', 'unavailable']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wire).toHaveLength(2);
    await k.touch();
    expect(wire).toEqual(['available', 'unavailable', 'available']);
  });

  it('keeps the number offline for 30 s after the cap even while typing goes on', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper();
    for (let t = 0; t < 120_000; t += 8_000) {
      await k.touch();
      await vi.advanceTimersByTimeAsync(8_000);
    }
    expect(wire).toEqual(['available', 'unavailable']);
    expect(await k.touch()).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await k.touch()).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await k.touch()).toBe(true);
    expect(wire).toEqual(['available', 'unavailable', 'available']);
  });

  it('tries unavailable again after a failed one, once per idle period', async () => {
    vi.useFakeTimers();
    let fail = false;
    const { k, wire, logs } = keeper({ fail: () => fail });
    await k.touch();
    fail = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(k.isOnline).toBe(true);
    expect(logs).toContain('presence offline failed');
    fail = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(k.isOnline).toBe(false);
    expect(wire).toEqual(['available', 'unavailable']);
  });

  it('fails closed: a failed available skips typing for a minute, no retry loop', async () => {
    vi.useFakeTimers();
    let fail = true;
    const { k, wire, logs } = keeper({ fail: () => fail });
    expect(await k.touch()).toBe(false);
    fail = false;
    expect(await k.touch()).toBe(false);
    expect(wire).toEqual([]);
    expect(logs).toEqual(['presence online failed']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await k.touch()).toBe(true);
    expect(wire).toEqual(['available']);
  });

  it('close sends unavailable when online and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper();
    await k.touch();
    await k.close(true);
    expect(wire).toEqual(['available', 'unavailable']);
    expect(vi.getTimerCount()).toBe(0);
    expect(await k.touch()).toBe(false);
    expect(wire).toHaveLength(2);
  });

  // 57-inbox-replies criteria 20-22, 24
  it('a hold keeps it online past the idle time and the cap, then ends offline', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper();
    for (let t = 0; t < 300_000; t += 20_000) {
      expect(await k.hold(45_000)).toBe(true);
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(wire).toEqual(['available']);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(wire).toEqual(['available', 'unavailable']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bot typing during a hold keeps its idle time, and its cap, after the hold ends', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper();
    await k.hold(45_000);
    await vi.advanceTimersByTimeAsync(40_000);
    await k.touch();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(k.isOnline).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(wire).toEqual(['available', 'unavailable']);
    await k.hold(1_000);
    for (let t = 0; t < 121_000; t += 10_000) {
      await k.touch();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(wire).toEqual(['available', 'unavailable', 'available', 'unavailable']);
  });

  it('a hold that cannot go online answers false and does not retry by itself', async () => {
    vi.useFakeTimers();
    const { k, wire } = keeper({ fail: () => true });
    expect(await k.hold(45_000)).toBe(false);
    expect(wire).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
