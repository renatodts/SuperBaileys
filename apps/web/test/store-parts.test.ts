import { describe, expect, it } from 'vitest';
import type { StoreView } from '../lib/store';
import type { StoreContacts } from '../lib/store-contacts';
import { type StorePart, storeParts } from '../lib/store-parts';
import { en, pt } from './tr';

// 92-sales-tabs criterion 12: the store as a list, each part with its state and its problem.

const store = (over: Partial<StoreView> = {}) =>
  ({
    active: true,
    check: null,
    sales: { sending: true },
    secrets: { readKey: true, sendSecret: true, receiveSecret: true, feedKey: true },
    ...over,
  }) as StoreView;
const CONTACTS: StoreContacts = {
  told: 3,
  waiting: 0,
  givenUp: 0,
  refused: 0,
  refusedContacts: [],
  hold: null,
  readAt: null,
};
const AT = '2026-12-22T12:00:00.000Z';
const parts = (over: Partial<Parameters<typeof storeParts>[1]> = {}, tr = en) => {
  const rows = storeParts(tr, {
    store: store(),
    queue: { hold: null, waiting: 0, givenUp: 0 } as never,
    orders: { receivedAt: AT, refused: null },
    contacts: CONTACTS,
    check: null,
    number: 'Shop',
    ...over,
  });
  return Object.fromEntries(rows.map((r) => [r.id, r])) as Record<StorePart, (typeof rows)[0]>;
};

describe('storeParts', () => {
  it('says what each part is like when all is well', () => {
    const all = parts();
    expect(Object.values(all).filter((r) => r.alert)).toEqual([]);
    expect(all.connection.text).toBe('On');
    expect(all.sales.text).toBe('Sent to the store');
    expect(all.messages.text).toBe('Shop');
    expect(all.contacts.text).toMatch(/3 contacts/);
    expect(all.orders.text).toMatch(/^Last order/);
    expect(all.events.text).toBeNull();
    expect(parts({}, pt).messages.name).toBe('Mensagens da loja');
  });

  it('shows the problem instead', () => {
    const hold = { until: AT, code: 'timeout' };
    const bad = parts({
      store: store({ check: { at: AT, code: 'unauthorized', name: null } as never }),
      queue: { hold, waiting: 2, givenUp: 0 } as never,
      contacts: { ...CONTACTS, refused: 1, refusedContacts: [{ id: 'c', name: 'Zé' }] },
      orders: { receivedAt: AT, refused: { at: AT, code: 'bad_signature' } },
    });
    for (const id of ['connection', 'sales', 'contacts', 'orders'] as const) {
      expect(bad[id].alert, id).toBe(true);
    }
    expect(parts({ store: store({ sales: { sending: false } as never }) }).sales).toMatchObject({
      text: 'Not sent to the store',
      alert: false,
    });
    const unsigned = { ...store().secrets, sendSecret: false };
    expect(parts({ store: store({ secrets: unsigned }) }).sales.alert).toBe(true);
    const off = { ...store().secrets, receiveSecret: false };
    expect(parts({ store: store({ secrets: off }) }).orders.alert).toBe(true);
  });
});
