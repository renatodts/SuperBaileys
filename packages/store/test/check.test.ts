import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readOrders } from '../src/index.js';
import { SIM_READ_KEY, startSimStore } from '../src/sim.js';

// 73-store-check criteria 5, 6 and 17: what a reading of the orders understands, and what the simulated
// store answers to it.

const sim = await startSimStore();
afterAll(() => sim.close());
beforeEach(() => sim.reset());
const o = { mode: 'test' as const, simHosts: ['127.0.0.1'], timeoutMs: 1000 };
const read = (after: string | null, readKey = SIM_READ_KEY) =>
  readOrders({ baseUrl: sim.baseUrl, readKey, currency: 'BRL' }, after, o);

const numbers = (r: Awaited<ReturnType<typeof read>>) => {
  if (!r.ok) throw new Error(r.code);
  return r.orders.map((x) => (x.ok ? x.order.number : [x.number, x.field]));
};

describe('GET /orders', () => {
  it('gives a hundred at a time, by last change, and nothing after the end', async () => {
    for (let i = 1; i <= 101; i++) sim.order({ number: i });
    sim.order({ number: 1 });
    const first = await read(null);
    expect(numbers(first)).toEqual(Array.from({ length: 100 }, (_, i) => i + 2));
    const second = await read(first.ok ? first.next : null);
    expect(numbers(second)).toEqual([1]);
    const end = await read(second.ok ? second.next : null);
    expect(end).toEqual({ ok: true, orders: [], next: second.ok ? second.next : null });
  });
  it('says which one is no order, and drops an address nobody may open', async () => {
    sim.order({ number: 7, panelUrl: 'javascript:alert(1)' });
    sim.order({ number: 8 });
    sim.orders.set(8, { number: 8, version: 0 } as never);
    sim.order({ number: 9 });
    sim.orders.set(9, 'x' as never);
    const r = await read(null);
    expect(numbers(r)).toEqual([7, [8, 'data.version'], [null, 'data']]);
    expect(r.ok && r.orders[0]?.ok && r.orders[0].order.panelUrl).toBeNull();
  });
  it('fails by code: key, unknown point, no such route, no point to go on from', async () => {
    expect(await read(null, 'another-key-of-somebody')).toEqual({
      ok: false,
      code: 'unauthorized',
    });
    expect(await read('no point')).toEqual({ ok: false, code: 'refused' });
    sim.state.fault = 404;
    expect(await read(null)).toEqual({ ok: false, code: 'not_found' });
    sim.state.fault = 'garbage';
    expect(await read(null)).toEqual({ ok: false, code: 'invalid_answer' });
  });
});
