import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STORE_LOOKS_PER_MINUTE, storeLook } from '../src/index.js';
import { SIM_READ_KEY, type SimStore, startSimStore } from '../src/sim.js';

// 119-store-product-search criterion 6: the store as one answer of an agent reads it.

let sim: SimStore;
let counted = 0;
let failed: string[] = [];
beforeAll(async () => {
  sim = await startSimStore();
});
afterAll(() => sim.close());
beforeEach(() => {
  sim.reset();
  counted = 0;
  failed = [];
});

const look = (readKey: string | null = SIM_READ_KEY, on = true) =>
  storeLook({
    open: async () =>
      on ? { id: 's1', workspaceId: 'w1', baseUrl: sim.baseUrl, readKey, currency: 'BRL' } : null,
    redis: { incr: async () => ++counted, expire: async () => 1 },
    client: { mode: 'test', simHosts: ['127.0.0.1'], timeoutMs: 200 },
    onFail: (id, code) => failed.push(`${id} ${code}`),
  });

describe('storeLook', () => {
  it('reads the store once a turn, only the two routes of the panel (5)', async () => {
    const turn = look();
    const [a, b] = await Promise.all([turn(), turn()]);
    expect(a.ok && a.products).toHaveLength(5);
    expect(b).toBe(a);
    await turn();
    expect([...sim.requests].sort()).toEqual([
      '/api/integration/info',
      '/api/integration/products',
    ]);
    expect(counted).toBe(1);
  });

  it('keeps a failure for the turn and tells its code', async () => {
    sim.state.fault = 'silent';
    const turn = look();
    expect(await turn()).toEqual({ ok: false, code: 'timeout' });
    sim.reset();
    expect(await turn()).toEqual({ ok: false, code: 'timeout' });
    expect(failed).toEqual(['s1 timeout']);
  });

  it('stops at the count, without a readable key and with the store off', async () => {
    counted = STORE_LOOKS_PER_MINUTE;
    expect(await look()()).toEqual({ ok: false, code: 'rate_limited' });
    expect(await look(null)()).toEqual({ ok: false, code: 'key_unreadable' });
    expect(await look(SIM_READ_KEY, false)()).toEqual({ ok: false, code: 'off' });
    expect(sim.requests).toEqual([]);
    expect(failed).toEqual(['s1 rate_limited', 's1 key_unreadable']);
  });
});
