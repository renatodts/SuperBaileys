import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  readSale,
  readStoreInfo,
  type SaleEvent,
  type SaleWon,
  type StoreSale,
  sendSaleEvent,
  signMessage,
} from '../src/index.js';
import { SIM_READ_KEY, SIM_SEND_SECRET, type SimStore, startSimStore } from '../src/sim.js';

// 70-store-sale-link criteria 11, 13-17: telling the simulated store about sales.

let sim: SimStore;
beforeAll(async () => {
  sim = await startSimStore();
});
afterAll(() => sim.close());
beforeEach(() => sim.reset());

const o = { mode: 'test' as const, simHosts: ['127.0.0.1'], timeoutMs: 1000 };
const SHIRT = '11111111-1111-4111-8111-111111111111';
const MUG = '33333333-3333-4333-8333-333333333333';
const won = (over: Partial<SaleWon> = {}): SaleEvent => ({
  type: 'sale.won',
  data: {
    renewedAt: null,
    linkSentAt: null,
    id: 'deal-1',
    version: 1,
    contact: {
      id: 'c1',
      name: 'Ana',
      whatsapp: '5548999990000',
      email: null,
      conversationUrl: null,
    },
    items: [{ variantId: SHIRT, quantity: 2 }],
    discountCents: 1000,
    received: false,
    ...over,
  },
});
const lost = (version: number, id = 'deal-1'): SaleEvent => ({
  type: 'sale.lost',
  data: { id, version },
});
let n = 0;
const send = (event: SaleEvent, over: { sendSecret?: string } = {}, now?: Date) =>
  sendSaleEvent(
    { baseUrl: sim.baseUrl, sendSecret: SIM_SEND_SECRET, ...over },
    `msg-${++n}`,
    event,
    o,
    now,
  );
const sold = async (event: SaleEvent): Promise<StoreSale> => {
  const r = await send(event);
  if (!r.ok || !r.sale) throw new Error(`not accepted: ${JSON.stringify(r)}`);
  return r.sale;
};
const price = (cents: number) => {
  const p = sim.state.products[0];
  if (p) p.priceCents = cents;
};

describe('the signature', () => {
  it('is the one of the contract example', () => {
    const body =
      '{"type":"contact.deleted","timestamp":"2026-12-22T12:00:00Z","data":{"id":"ct_1","version":7}}';
    expect(
      signMessage(
        'whsec_Y2hhdmUtcHVibGljYS1kZS1leGVtcGxvLTMyYnl0ZXM=',
        'evt_exemplo_1',
        1798027200,
        body,
      ),
    ).toBe('v1,PdWp6ygRXElQNUDa/hJd2fOu68XM54ESHY9VF8iHcpY=');
  });

  it('is refused with another secret or an old clock, and the whole store waits (14, 17)', async () => {
    const other = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
    const refused = { ok: false, refused: false, code: 'bad_signature', store: true };
    expect(await send(won(), { sendSecret: other })).toEqual(refused);
    expect(await send(won(), {}, new Date(Date.now() - 6 * 60_000))).toEqual(refused);
    expect(sim.events).toEqual([]);
    expect((await send(won(), {}, new Date(Date.now() - 4 * 60_000))).ok).toBe(true);
  });
});

describe('sendSaleEvent', () => {
  it('gives the link and the sum of the store (11, 18)', async () => {
    const sale = await sold(won({ shippingCents: 0 }));
    expect(sale).toMatchObject({
      id: 'deal-1',
      version: 1,
      state: 'waiting',
      pending: false,
      order: null,
      itemsCents: 13000,
      discountCents: 1000,
      problem: null,
    });
    expect(sale.link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/venda\/deal-1#/);
    expect(sim.events[0]).toMatchObject({ type: 'sale.won', data: { shippingCents: 0 } });
  });

  it('names the field of a refusal and never repeats it (15)', async () => {
    const field = async (over: Partial<SaleWon>) => {
      const r = await send(won(over));
      return !r.ok && r.refused ? r.field : r;
    };
    expect(await field({ items: [{ variantId: 'nope', quantity: 1 }] })).toBe(
      'data.items.0.variantId',
    );
    expect(await field({ items: [{ variantId: SHIRT, quantity: 11 }] })).toBe(
      'data.items.0.quantity',
    );
    expect(await field({ discountCents: 6501 })).toBe('data.discountCents');
    expect(await field({ received: true, receivedCents: 1 })).toBe('data.receivedCents');
    sim.state.saleFaults = { 'deal-1': 413 };
    expect(await send(won())).toEqual({
      ok: false,
      refused: true,
      code: 'message_too_large',
      field: null,
    });
  });

  it.each([
    [429, 'rate_limited', true],
    [500, 'busy', false],
    [404, 'not_found', false],
    [409, 'refused', false],
    ['garbage', 'invalid_answer', false],
    ['silent', 'timeout', false],
  ] as const)('a sale answered with %s is repeated as %s (14)', async (fault, code, store) => {
    sim.state.saleFaults = { 'deal-1': fault };
    expect(await send(won())).toEqual({ ok: false, refused: false, code, store });
    expect((await send(won({ id: 'deal-2' }))).ok).toBe(true);
  });

  it('refuses an answer about another sale or with a link nobody may open', async () => {
    await sold(won());
    const s = sim.sales.get('deal-1');
    if (!s) throw new Error('no sale');
    for (const link of [
      'javascript:alert(1)',
      'http://store.example/x',
      'https://a:b@store.example/x',
      'https://store.example/a b',
    ]) {
      s.link = link;
      expect(await send(won())).toMatchObject({ code: 'invalid_answer' });
    }
    s.link = 'https://store.example/x';
    s.id = 'deal-9';
    expect(await send(won())).toMatchObject({ code: 'invalid_answer' });
  });

  it('takes a lost sale the store never saw (11)', async () => {
    expect(await send(lost(2))).toEqual({ ok: true, applied: false, sale: null });
  });
});

describe('the rules of the simulated store (17)', () => {
  it('ignores an equal or older version, also when it comes twice at once', async () => {
    const [a, b] = await Promise.all([send(won({ version: 5 })), send(won({ version: 5 }))]);
    expect([a, b].map((r) => r.ok && r.applied).sort()).toEqual([false, true]);
    expect(await send(won({ version: 4, discountCents: 0 }))).toMatchObject({
      applied: false,
      sale: { version: 5, discountCents: 1000 },
    });
  });

  it('keeps price and link for another contact alone, renews them for the same one expired', async () => {
    const first = await sold(won());
    price(7000);
    const contact = { id: 'c2', name: null, whatsapp: null, email: null, conversationUrl: null };
    expect(await sold(won({ version: 2, contact }))).toMatchObject({ itemsCents: 13000 });
    sim.expire('deal-1');
    expect((await sold(won({ version: 2, contact }))).problem).toBe('link_expired');
    // another version alone renews nothing; somebody's click does (79-store-sales criterion 6)
    expect((await sold(won({ version: 3, contact }))).problem).toBe('link_expired');
    // nor does a send of the link renew it (81-store-link-sent)
    const linkSentAt = '2026-12-22T18:00:00.000Z';
    const sent = await sold(won({ version: 4, contact, linkSentAt }));
    expect(sent).toMatchObject({ version: 4, problem: 'link_expired', pending: false });
    const renewedAt = '2026-12-22T19:00:00.000Z';
    const again = await sold(won({ version: 5, contact, renewedAt }));
    expect(again).toMatchObject({ itemsCents: 14000, problem: null, link: first.link });
  });

  it('takes new prices when the terms change, and the old ones when it was received', async () => {
    await sold(won());
    price(7000);
    expect((await sold(won({ version: 2, discountCents: 0 }))).itemsCents).toBe(14000);
    price(8000);
    const received = won({
      version: 3,
      discountCents: 0,
      items: [
        { variantId: MUG, quantity: 1 },
        { variantId: SHIRT, quantity: 3 },
      ],
      received: true,
      receivedCents: 3 * 7000 + 4250,
    });
    expect((await sold(received)).itemsCents).toBe(25250);
  });

  it('a lost sale is won again on the same link; a paid one keeps its order', async () => {
    const first = await sold(won());
    expect(await sold(lost(2))).toMatchObject({ state: 'canceled', problem: null });
    expect(await sold(won({ version: 3 }))).toMatchObject({ state: 'waiting', link: first.link });
    sim.pay('deal-1');
    expect(await sold(won({ version: 4, discountCents: 0 }))).toMatchObject({
      state: 'ordered',
      problem: 'changed_after_order',
    });
    expect(await sold(won({ version: 5 }))).toMatchObject({ state: 'ordered', problem: null });
    expect((await sold(lost(6))).problem).toBe('changed_after_order');
  });

  it('keeps a change waiting while the customer pays', async () => {
    await sold(won());
    Object.assign(sim.sales.get('deal-1') ?? {}, { paying: true });
    expect(await sold(won({ version: 2, discountCents: 0 }))).toMatchObject({
      pending: true,
      version: 1,
      state: 'paying',
      discountCents: 1000,
    });
  });
});

describe('reading', () => {
  it('gives the sale as it is now, or not found (21)', async () => {
    const access = { baseUrl: sim.baseUrl, readKey: SIM_READ_KEY, currency: 'BRL' };
    expect(await readSale(access, 'deal-1', o)).toEqual({ ok: false, code: 'not_found' });
    await sold(won());
    sim.pay('deal-1');
    expect(await readSale(access, 'deal-1', o)).toMatchObject({
      ok: true,
      sale: { state: 'ordered', order: '1001' },
    });
    sim.state.info.currency = 'USD';
    expect(await readSale(access, 'deal-1', o)).toEqual({ ok: false, code: 'other_currency' });
  });

  it('says whether this install may talk to the store before anything is sent (13)', async () => {
    const access = { baseUrl: sim.baseUrl, readKey: SIM_READ_KEY, currency: 'BRL' };
    expect((await readStoreInfo(access, o)).ok).toBe(true);
    expect(await readStoreInfo(access, { ...o, mode: 'production' })).toEqual({
      ok: false,
      code: 'other_environment',
    });
    sim.state.info.currency = 'USD';
    expect(await readStoreInfo(access, o)).toEqual({ ok: false, code: 'other_currency' });
  });
});
