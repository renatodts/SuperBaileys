import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readStore, STORE_ANSWER_MAX } from '../src/index.js';
import { SIM_READ_KEY, type SimStore, simProducts, startSimStore } from '../src/sim.js';

// 69-store-products criteria 1, 9, 11: the client against the simulated store.

let sim: SimStore;
beforeAll(async () => {
  sim = await startSimStore();
});
afterAll(() => sim.close());
beforeEach(() => sim.reset());

const read = (
  over: { readKey?: string; baseUrl?: string; currency?: string } = {},
  timeoutMs = 2000,
) =>
  readStore(
    { baseUrl: sim.baseUrl, readKey: SIM_READ_KEY, currency: 'BRL', ...over },
    { mode: 'test', simHosts: ['127.0.0.1'], timeoutMs },
  );

describe('readStore', () => {
  it('reads the data and the products under a base address with a path (1)', async () => {
    const r = await read();
    expect(r).toMatchObject({
      ok: true,
      info: { name: 'Loja Simulada', limits: { maxItems: 20 } },
    });
    expect(r.ok && r.products).toEqual(simProducts());
    expect([...sim.requests].sort()).toEqual([
      '/api/integration/info',
      '/api/integration/products',
    ]);
  });

  it('drops what it does not know and refuses what is missing or repeated (1)', async () => {
    Object.assign(sim.state.info, { extra: 1 });
    Object.assign(sim.state.products[0] as object, { photo: 'x' });
    const r = await read();
    expect(r.ok && 'photo' in (r.products[0] ?? {})).toBe(false);
    Reflect.deleteProperty(sim.state.products[1] as object, 'available');
    expect(await read()).toEqual({ ok: false, code: 'invalid_answer' });
    sim.state.products = [...simProducts(), simProducts()[0] as never];
    expect(await read()).toEqual({ ok: false, code: 'invalid_answer' });
    sim.reset();
    Reflect.deleteProperty(sim.state.info, 'limits');
    expect(await read()).toEqual({ ok: false, code: 'invalid_answer' });
  });

  it('keeps a product whose description or addresses are missing or wrong (119 criterion 1)', async () => {
    const texts = async (over: Record<string, unknown>) => {
      sim.reset();
      const p = sim.state.products[0] as object;
      for (const key of ['description', 'imageUrl', 'productUrl']) Reflect.deleteProperty(p, key);
      Object.assign(p, over);
      const r = await read();
      const got = r.ok ? r.products[0] : undefined;
      return [got?.description, got?.imageUrl, got?.productUrl];
    };
    expect(await texts({})).toEqual([null, null, null]);
    expect(await texts({ description: 7, imageUrl: {}, productUrl: null })).toEqual([
      null,
      null,
      null,
    ]);
    const page = 'https://loja.example.com/velas/calma?tamanho=100-g';
    expect(
      await texts({
        description: ' Aroma: x.\nCera\u0000y ',
        imageUrl: 'javascript:a',
        productUrl: page,
      }),
    ).toEqual(['Aroma: x. Cera y', null, page]);
    expect((await texts({ description: 'a'.repeat(1500) }))[0]).toHaveLength(1000);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [404, 'not_found'],
    [429, 'busy'],
    [503, 'busy'],
    [400, 'refused'],
    ['garbage', 'invalid_answer'],
    ['redirect', 'redirect'],
  ] as const)('a store that answers %s gives %s (1)', async (fault, code) => {
    sim.state.fault = fault;
    expect(await read()).toEqual({ ok: false, code });
  });

  it('a wrong key, silence, a large answer and nobody there (1)', async () => {
    expect(await read({ readKey: 'another-key-of-the-store' })).toMatchObject({
      code: 'unauthorized',
    });
    sim.state.fault = 'silent';
    expect(await read({}, 100)).toEqual({ ok: false, code: 'timeout' });
    sim.state.fault = 'none';
    const [p] = simProducts();
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...(p as object), variantId: `v${i}` }) as never);
    // over the 256 KB of an HTTP step, under the store's own limit
    sim.state.products = many(4000);
    expect(JSON.stringify(sim.state.products).length).toBeGreaterThan(300 * 1024);
    expect((await read()).ok).toBe(true);
    sim.state.products = many(Math.ceil(STORE_ANSWER_MAX / 100));
    expect(await read()).toEqual({ ok: false, code: 'too_large' });
    expect(await read({ baseUrl: 'http://127.0.0.1:1/api' })).toMatchObject({
      code: 'unreachable',
    });
  });

  it('another environment, contract or currency is refused on every read (9)', async () => {
    sim.state.info.test = false;
    expect(await read()).toEqual({ ok: false, code: 'other_environment' });
    sim.reset();
    const live = await readStore(
      { baseUrl: sim.baseUrl, readKey: SIM_READ_KEY, currency: 'BRL' },
      { mode: 'production', simHosts: ['127.0.0.1'] },
    );
    expect(live).toEqual({ ok: false, code: 'other_environment' });
    sim.state.info.contract = '2';
    expect(await read()).toEqual({ ok: false, code: 'other_contract' });
    // also when that version writes the rest in another way
    sim.state.info = { contract: '2', shop: 'x' } as unknown as typeof sim.state.info;
    expect(await read()).toEqual({ ok: false, code: 'other_contract' });
    sim.reset();
    // what a database text cannot hold
    sim.state.info.name = 'a\u0000b';
    expect(await read()).toEqual({ ok: false, code: 'invalid_answer' });
    sim.reset();
    sim.state.info.currency = 'USD';
    expect(await read()).toEqual({ ok: false, code: 'other_currency' });
    expect((await read({ currency: 'USD' })).ok).toBe(true);
    // any text is a currency, so what is wrong is said for one that is not accepted at all
    sim.state.info.currency = 'JPY';
    expect(await read()).toEqual({ ok: false, code: 'other_currency' });
  });

  it('a local address is refused unless the operator named it (11)', async () => {
    const r = await readStore(
      { baseUrl: sim.baseUrl, readKey: SIM_READ_KEY, currency: 'BRL' },
      { mode: 'test' },
    );
    expect(r).toEqual({ ok: false, code: 'blocked_address' });
    expect(sim.requests).toEqual([]);
  });
});
