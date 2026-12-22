import { describe, expect, it } from 'vitest';
import { readOrderEvent, signMessage, verifyMessage } from '../src/index.js';
import { SIM_RECEIVE_SECRET as SECRET, startSimStore } from '../src/sim.js';

// 71-store-orders criteria 1, 7, 27: what a store signs and says about an order.

describe('the signature of a store', () => {
  const NOW = 1_798_027_200;
  const sign = (body: string, at = NOW, secret = SECRET) => signMessage(secret, 'evt', at, body);
  const ok = (signature: string, over: { timestamp?: string; now?: number; body?: string } = {}) =>
    verifyMessage(
      SECRET,
      { id: 'evt', timestamp: over.timestamp ?? String(NOW), signature },
      Buffer.from(over.body ?? '{"é":1}'),
      (over.now ?? NOW) * 1000,
    );

  it('accepts the example every side was given', () => {
    const example = {
      id: 'evt_exemplo_1',
      timestamp: '1798027200',
      signature: 'v1,PdWp6ygRXElQNUDa/hJd2fOu68XM54ESHY9VF8iHcpY=',
    };
    const secret = 'whsec_Y2hhdmUtcHVibGljYS1kZS1leGVtcGxvLTMyYnl0ZXM=';
    const body =
      '{"type":"contact.deleted","timestamp":"2026-12-22T12:00:00Z","data":{"id":"ct_1","version":7}}';
    expect(verifyMessage(secret, example, body, NOW * 1000)).toBe(true);
    expect(verifyMessage(secret, example, `${body} `, NOW * 1000)).toBe(false);
  });
  it('accepts any of several, and refuses another secret, body or id', () => {
    const good = sign('{"é":1}');
    expect(ok(good)).toBe(true);
    expect(ok(`v1,${'A'.repeat(43)}= v1a,x ${good}`)).toBe(true);
    expect(ok(sign('{"é":1}', NOW, `whsec_${Buffer.alloc(32, 9).toString('base64')}`))).toBe(false);
    expect(ok(good, { body: '{"é":2}' })).toBe(false);
    for (const bad of ['', 'v1,', good.slice(3), `v2${good.slice(2)}`]) expect(ok(bad)).toBe(false);
  });
  it('expires after five minutes, both ways', () => {
    const good = sign('{"é":1}');
    for (const now of [NOW - 300, NOW + 300]) expect(ok(good, { now })).toBe(true);
    for (const now of [NOW - 301, NOW + 301]) expect(ok(good, { now })).toBe(false);
    for (const timestamp of ['', 'x', '1e9', `${NOW}.0`, `-${NOW}`]) {
      expect(ok(good, { timestamp })).toBe(false);
    }
  });
});

describe('an order event', () => {
  const base = {
    number: 1042,
    version: 981,
    test: true,
    status: 'paid',
    createdAt: '2026-12-22T12:00:00Z',
  };
  const read = (data: unknown, type = 'order.changed') => readOrderEvent({ type, data });
  const order = (over: object) => {
    const r = read({ ...base, ...over });
    if (!r.ok || !r.order) throw new Error(JSON.stringify(r));
    return r.order;
  };

  it('needs only what identifies the order', () => {
    expect(order({})).toMatchObject({ number: 1042, items: [], totalCents: null, tracking: null });
    for (const key of Object.keys(base)) {
      expect(read({ ...base, [key]: null })).toEqual({ ok: false, field: `data.${key}` });
    }
    expect(read(null)).toEqual({ ok: false, field: 'data' });
    expect(readOrderEvent('x')).toEqual({ ok: false, field: 'type' });
    expect(readOrderEvent({ type: 'other.event' })).toEqual({ ok: true, order: null });
  });
  it('empties or cuts any other odd field', () => {
    const got = order({
      saleId: { a: 1 },
      paidAt: 'yesterday',
      customer: { name: `${'n'.repeat(119)}\u{1f600}`, whatsapp: 5548999990000, email: null },
      items: [{ name: 'Mug\u0000\ud800', quantity: 'two', priceCents: 4250 }, 7],
      totalCents: -1,
      tracking: { carrier: 'C', code: null },
      refund: 'yes',
      shippingCents: '3',
      extra: true,
    });
    expect(got.saleId).toBeNull();
    expect(got.paidAt).toBeNull();
    // cut in the middle of a character: no half of it stays
    expect(got.customer).toEqual({
      name: 'n'.repeat(119),
      whatsapp: '5548999990000',
      email: null,
    });
    expect(got.items).toEqual([{ name: 'Mug', variant: null, quantity: null, priceCents: 4250 }]);
    expect(got.totalCents).toBeNull();
    expect(got.tracking).toEqual({ carrier: 'C', code: null, url: null });
    expect(got.refund).toBeNull();
    expect(got).not.toHaveProperty('extra');
    expect(order({ customer: 3, items: 'none' })).toMatchObject({
      customer: { name: null },
      items: [],
    });
  });
  it('drops an address the panel must not open', () => {
    const urls = (url: string, simHosts: string[] = []) => {
      const data = { ...base, panelUrl: url, tracking: { carrier: null, code: 'X', url } };
      const r = readOrderEvent({ type: 'order.changed', data }, simHosts);
      if (!r.ok || !r.order) throw new Error('no order');
      expect(r.order.tracking?.url).toBe(r.order.panelUrl);
      return r.order.panelUrl;
    };
    expect(urls('https://store.example/x')).toBe('https://store.example/x');
    expect(urls('http://127.0.0.1:1/x', ['127.0.0.1'])).toBe('http://127.0.0.1:1/x');
    for (const bad of [
      'javascript:alert(1)',
      'http://store.example',
      'https://a:b@x.example',
      '/x',
      // too long: a part of it would open something else
      `https://store.example/${'x'.repeat(2000)}`,
    ]) {
      expect(urls(bad)).toBeNull();
    }
  });
  it('takes no time that a database cannot hold', () => {
    for (const at of ['0000-01-01T00:00:00Z', '9999-12-31T23:59:59-10:00']) {
      expect(read({ ...base, createdAt: at })).toEqual({ ok: false, field: 'data.createdAt' });
      expect(order({ withdrawalAskedAt: at, paidAt: at })).toMatchObject({
        withdrawalAskedAt: null,
        paidAt: null,
      });
    }
  });
  it('keeps words it does not know', () => {
    expect(order({ status: 'returned', stage: 'lost', payment: 'boleto' })).toMatchObject({
      status: 'returned',
      stage: 'lost',
      payment: 'boleto',
    });
  });
  it('reads every order of the simulated store whole', async () => {
    const sim = await startSimStore();
    try {
      const made = sim.order();
      expect(order(made)).toMatchObject({ number: made.number, totalCents: 10_000 });
      expect(sim.order({ number: made.number, status: 'paid' })).toMatchObject({ version: 2 });
    } finally {
      await sim.close();
    }
  });
});
