import { describe, expect, it } from 'vitest';
import { readRequest } from '../src/contract.js';
import { newMessage } from '../src/sim.js';

// 78-store-messages criterion 1: what the store's panel asks, and the place of what is wrong.

const at = '2026-12-22T12:00:00.000-03:00';
const read = (over: Record<string, unknown> = {}, timestamp: unknown = at) =>
  readRequest({ type: 'message.requested', timestamp, data: newMessage(over) });

describe('message.requested', () => {
  it('keeps the text as it came and the time of the click', () => {
    const text = '  *Oi*\n\nlinha  ';
    const r = read({ text, extra: 1, requestId: 'ABCDEF00-0000-4000-8000-000000000001' });
    expect(r).toMatchObject({
      ok: true,
      request: {
        askedAt: new Date('2026-12-22T15:00:00Z'),
        data: { text, requestId: 'abcdef00-0000-4000-8000-000000000001' },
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
