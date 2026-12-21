import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnlineKeeper, onlineVisible } from '../src/online.js';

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

describe('online only when everyone sees it (AD-068)', () => {
  it('a watch works with a hidden online, but bot typing meanwhile is still skipped', async () => {
    vi.useFakeTimers();
    const wire: string[] = [];
    let online = 'match_last_seen';
    const k = new OnlineKeeper({
      send: async (state) => {
        wire.push(state);
      },
      log: () => undefined,
      privacy: async () => ({ online, last: 'contacts' }),
    });
    expect(await k.hold(45_000)).toBe(true);
    expect(await k.touch()).toBe(false);
    online = 'all';
    expect(await k.touch()).toBe(true);
    expect(wire).toEqual(['available']);
    await k.close(false);
  });

  it('reads the privacy: online for all, or same as a last seen for all', () => {
    expect(onlineVisible({ online: 'all', last: 'none' })).toBe(true);
    expect(onlineVisible({ online: 'match_last_seen', last: 'all' })).toBe(true);
    expect(onlineVisible({ online: 'match_last_seen', last: 'contacts' })).toBe(false);
    expect(onlineVisible({ online: 'match_last_seen', last: 'none' })).toBe(false);
    expect(onlineVisible({})).toBe(false);
    expect(onlineVisible(null)).toBe(false);
  });

  it('skips typing while hidden, logs it once, and types again once visible', async () => {
    let p: { online?: string; last?: string } = { online: 'match_last_seen', last: 'none' };
    const wire: string[] = [];
    const logs: string[] = [];
    const k = new OnlineKeeper({
      send: async (s) => {
        wire.push(s);
      },
      log: (msg, reason) => logs.push(`${msg} ${reason}`),
      privacy: async () => p,
    });
    expect(await k.touch()).toBe(false);
    expect(await k.touch()).toBe(false);
    expect(wire).toEqual([]);
    expect(logs).toEqual(['presence typing skipped online_match_last_seen_last_none']);
    p = { online: 'all', last: 'none' };
    expect(await k.touch()).toBe(true);
    expect(wire).toEqual(['available']);
    await k.close(false);
  });
});
