import { describe, expect, it } from 'vitest';
import { readRequest } from '../src/contract.js';
import { newMessage, newSale } from '../src/sim.js';

// 78-store-messages criterion 1: what the store's panel asks, and the place of what is wrong.

const at = '2026-12-22T12:00:00.000-03:00';
const read = (over: Record<string, unknown> = {}, timestamp: unknown = at) =>
  readRequest({ type: 'message.requested', timestamp, data: newMessage(over) });

describe('message.requested', () => {
  it('keeps the text as it came and the time of the click', () => {
    const text = '  *Oi*\n\nlinha  ';
    const r = read({
      text,
      extra: 1,
      requestId: 'ABCDEF00-0000-4000-8000-000000000001',
      saleId: 'ABC',
    });
    expect(r).toMatchObject({
      ok: true,
      request: {
        askedAt: new Date('2026-12-22T15:00:00Z'),
        data: { text, requestId: 'abcdef00-0000-4000-8000-000000000001', saleId: 'abc' },
      },
    });
    expect(read({ text: 'a'.repeat(4096) }).ok).toBe(true);
  });

  it('takes what may be missing as missing', () => {
    const contact = { whatsapp: '5548988887777' };
    const r = read({ contact, saleId: undefined, orderNumber: null, requestedById: undefined });
    expect(r).toMatchObject({
      request: {
        data: {
          contact: { id: null, name: null },
          saleId: null,
          orderNumber: null,
          requestedById: null,
        },
      },
    });
  });

  it.each([
    [{ requestId: '1' }, 'data.requestId'],
    [{ text: '' }, 'data.text'],
    [{ text: ' \n' }, 'data.text'],
    [{ text: 'a'.repeat(4097) }, 'data.text'],
    [{ text: 'a\u0000' }, 'data.text'],
    [{ purpose: 'offer' }, 'data.purpose'],
    [{ requestedBy: ' ' }, 'data.requestedBy'],
    [{ requestedById: 'a'.repeat(101) }, 'data.requestedById'],
    [{ contact: null }, 'data.contact'],
    [{ contact: { id: 5 } }, 'data.contact.id'],
  ])('names what is wrong: %j', (over, field) => {
    expect(read(over)).toEqual({ ok: false, type: 'message.requested', field });
  });

  it('needs the time of the click, and leaves other messages alone', () => {
    expect(read({}, 'now')).toMatchObject({ field: 'timestamp' });
    expect(readRequest({ type: 'order.changed', data: {} })).toEqual({ ok: true, request: null });
    expect(readRequest(undefined)).toEqual({ ok: true, request: null });
  });
});

describe('a sale of the store (79-store-sales)', () => {
  const at = '2026-12-22T19:30:00Z';
  const of = (over: Record<string, unknown> = {}, type = 'sale.requested') =>
    readRequest({ type, timestamp: at, data: { ...newSale(), ...over } });
  const wrong = (over: Record<string, unknown>) => {
    const r = of(over);
    return r.ok ? null : r.field;
  };

  it('is read, and an amount without `received` is nothing', () => {
    expect(of({ receivedCents: 5, saleVersion: null, more: 1 })).toMatchObject({
      ok: true,
      request: {
        type: 'sale.requested',
        askedAt: new Date(at),
        data: { saleId: null, received: false, receivedCents: null, shippingCents: null },
      },
    });
  });

  it('names the first field that is wrong', () => {
    const item = { variantId: 'a', quantity: 1 };
    expect(wrong({ requestId: 'x' })).toBe('data.requestId');
    expect(wrong({ items: [] })).toBe('data.items');
    expect(wrong({ items: [item, item] })).toBe('data.items.1.variantId');
    expect(wrong({ items: [{ ...item, quantity: 0 }] })).toBe('data.items.0.quantity');
    expect(wrong({ discountCents: -1 })).toBe('data.discountCents');
    expect(wrong({ received: true })).toBe('data.receivedCents');
    expect(wrong({ saleId: 'b' })).toBe('data.saleVersion');
    expect(wrong({ requestedBy: ' ' })).toBe('data.requestedBy');
  });

  it('ends by its id', () => {
    const data = { requestId: crypto.randomUUID(), saleId: 'ABC', requestedBy: 'Bia' };
    const type = 'sale.loss_requested';
    expect(readRequest({ type, timestamp: at, data })).toMatchObject({
      ok: true,
      request: { type, data: { saleId: 'abc', requestedById: null } },
    });
    expect(readRequest({ type, timestamp: at, data: { ...data, saleId: '' } })).toMatchObject({
      ok: false,
      field: 'data.saleId',
    });
  });
});
