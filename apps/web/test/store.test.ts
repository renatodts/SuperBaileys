import { describe, expect, it } from 'vitest';
import { auditSentence } from '../lib/accounts';
import { dealActivityText } from '../lib/sales';
import {
  checkText,
  type DealProduct,
  hasNewPrices,
  itemsTotal,
  latestCatalog,
  maxUnits,
  movesStore,
  pickBody,
  pickRows,
  pricesText,
  productMarks,
  refreshBody,
  rowPrice,
  type StoreCatalog,
  type StoreProduct,
  type StoreView,
  searchRows,
  secretState,
  stockText,
  storeErrorText,
  storeFailureText,
  unitsOf,
} from '../lib/store';
import { en, pt } from './tr';

// 69-store-products: what the store page and the products dialog show, count and send.

const saved: StoreView = {
  id: 's',
  baseUrl: 'https://store.example/api',
  active: true,
  secrets: { readKey: true, sendSecret: true, receiveSecret: false, feedKey: false },
  check: null,
  sales: {
    sending: false,
    paused: false,
    agentDiscountPercent: 10,
    agentsMarkReceived: false,
    emailField: null,
    maxDiscountPercent: null,
  },
  messages: { defaultNumberId: null, testNumbers: [], tellMessages: false },
};
const item = (variantId: string, over: Partial<DealProduct> = {}): DealProduct => ({
  variantId,
  name: `Product ${variantId}`,
  variant: '',
  priceCents: 1000,
  quantity: 2,
  pricedAt: '2026-12-22T12:00:00.000Z',
  current: true,
  ...over,
});
const product = (variantId: string, over: Partial<StoreProduct> = {}): StoreProduct => ({
  variantId,
  name: `Product ${variantId}`,
  variant: '',
  priceCents: 1000,
  status: 'open',
  available: null,
  imageUrl: null,
  ...over,
});
const catalog = (...products: StoreProduct[]): StoreCatalog => ({
  store: { name: 'Example' },
  limits: { maxItems: 20, maxQuantity: 10, maxDiscountPercent: 50 },
  products,
  readAt: '2026-12-22T12:00:00.000Z',
});

describe('the store page', () => {
  it('says which secrets are filled in and which another address needs again (3, 4)', () => {
    expect(secretState(en, 'sendSecret', saved, saved.baseUrl)).toMatch(/leave blank/);
    expect(secretState(en, 'feedKey', saved, saved.baseUrl)).toMatch(/Not set yet/);
    expect(secretState(en, 'readKey', null, '')).toBe('');
    expect(movesStore(saved, 'https://store.example/v2')).toBe(false);
    expect(movesStore(saved, 'https://store.example:8443/api')).toBe(true);
    expect(secretState(en, 'readKey', saved, 'https://other.example')).toMatch(/again/);
  });

  it('puts the last test in words (8, 9)', () => {
    expect(checkText(en, null)).toBe('Not tested yet.');
    const good = { at: '2026-12-22T12:00:00.000Z', code: null, name: 'Example' };
    const now = { ok: true, name: 'Example', products: 1, test: true, view: saved } as const;
    expect(checkText(en, good, now)).toMatch(
      /^Example answered with 1 product\. It is a test store\. Tested on /,
    );
    expect(checkText(en, good, { ...now, products: 5, test: false })).toMatch(
      /^Example answered with 5 products\. Tested on /,
    );
    // the connection changed during the test: its answer is shown all the same (5)
    expect(checkText(en, null, { ok: false, code: 'timeout', view: saved })).toBe(
      storeFailureText(en, 'timeout'),
    );
    expect(checkText(pt, { ...good, code: 'unauthorized', name: null })).toMatch(/recusou a chave/);
  });

  it('has its own words for every way a read fails (8)', () => {
    const codes = [
      'unauthorized',
      'not_found',
      'other_environment',
      'other_contract',
      'other_currency',
      'invalid_answer',
      'busy',
      'refused',
      'redirect',
      'timeout',
      'too_large',
      'blocked_address',
      'unreachable',
      'key_unreadable',
    ];
    const texts = codes.map((c) => storeFailureText(en, c));
    expect(new Set([...texts, storeFailureText(en, 'x')]).size).toBe(codes.length + 1);
    expect(storeErrorText(en, 'store_unavailable', { code: 'timeout' })).toBe(
      storeFailureText(en, 'timeout'),
    );
  });

  it('names the field a save refused (3)', () => {
    const text = (field: string, reason?: string) =>
      storeErrorText(en, 'invalid_store', { field, ...(reason ? { reason } : {}) });
    expect(text('baseUrl')).toMatch(/https:/);
    expect(text('sendSecret')).toMatch(/^Outgoing webhook secret: .*whsec_/);
    expect(text('feedKey')).toMatch(/^This platform's API key: .*16 to 500/);
    expect(text('feedKey', 'repeated')).toMatch(/already in another field/);
  });
});

describe('the products of a deal', () => {
  it('lists the deal first, then what is for sale, by any word (13)', () => {
    const rows = pickRows(
      [item('a'), item('off')],
      catalog(
        product('b', { name: 'Camiseta básica', variant: 'G' }),
        product('off', { status: 'off' }),
        product('hidden', { status: 'off' }),
        product('c', { status: 'sold_out' }),
      ),
    );
    expect(rows.map((r) => r.variantId)).toEqual(['a', 'off', 'b', 'c']);
    expect(searchRows(rows, 'g BASICA').map((r) => r.variantId)).toEqual(['b']);
    expect(searchRows(rows, ' ')).toHaveLength(4);
    // without the store: only what the deal has
    expect(pickRows([item('a')], null)).toHaveLength(1);
  });

  it('prices only what is new or grows, and sends the price it showed (14)', () => {
    const items = [item('a'), item('b')];
    const rows = pickRows(
      items,
      catalog(product('a', { priceCents: 1500 }), product('b', { priceCents: 1500 }), product('c')),
    );
    const picked = { a: 3, c: 1 };
    const [a, b] = rows;
    if (!a || !b) throw new Error('rows');
    expect([rowPrice(a, 2), rowPrice(a, 3), rowPrice(b, 1)]).toEqual([1000, 1500, 1000]);
    expect(rows.map((r) => unitsOf(r, picked))).toEqual([3, 2, 1]);
    expect(pickBody(items, rows, picked)).toEqual({
      base: [
        { variantId: 'a', quantity: 2, priceCents: 1000 },
        { variantId: 'b', quantity: 2, priceCents: 1000 },
      ],
      items: [
        { variantId: 'a', quantity: 3, seenPriceCents: 1500 },
        { variantId: 'b', quantity: 2 },
        { variantId: 'c', quantity: 1, seenPriceCents: 1000 },
      ],
    });
    expect(pickBody(items, rows, { a: 0, b: 1 }).items).toEqual([{ variantId: 'b', quantity: 1 }]);
    expect(itemsTotal(items)).toBe(4000);
  });

  it('offers units up to the stock and the limit, never fewer than there are (15)', () => {
    const max = (over: Partial<StoreProduct>, old: DealProduct[] = []) => {
      const c = catalog(product('a', over));
      const row = pickRows(old, c)[0];
      if (!row) throw new Error('row');
      return maxUnits(row, c);
    };
    expect(max({})).toBe(10);
    expect(max({ available: 3 })).toBe(3);
    expect(max({ available: 0 })).toBe(0);
    expect(max({ available: 1 }, [item('a')])).toBe(2);
    expect(max({ status: 'sold_out' }, [item('a')])).toBe(2);
    const gone = pickRows([item('a')], catalog())[0];
    expect(gone && maxUnits(gone, catalog())).toBe(2);
  });

  it('marks what changed in the store and updates every price (20)', () => {
    const c = catalog(
      product('a', { priceCents: 1200 }),
      product('b', { status: 'sold_out' }),
      product('c', { available: 1 }),
    );
    expect(productMarks(en, item('a'), c)).toEqual([
      expect.stringMatching(/^Now R\$\s?12\.00 in the store, which charges this price$/),
    ]);
    expect(productMarks(en, item('b'), c)).toEqual(['Sold out']);
    expect(productMarks(en, item('c'), c)).toEqual(['Only 1 left']);
    expect(productMarks(en, item('z'), c)).toEqual(['No longer in the store']);
    expect(hasNewPrices([item('b'), item('z')], c)).toBe(false);
    expect(hasNewPrices([item('a')], c)).toBe(true);
    expect(refreshBody([item('a'), item('z')], c)).toMatchObject({
      refresh: true,
      items: [
        { variantId: 'a', quantity: 2, seenPriceCents: 1200 },
        { variantId: 'z', quantity: 2 },
      ],
    });
  });

  it('says nothing about a product priced after the store was read (20)', () => {
    const c = catalog(product('a', { priceCents: 1200 }));
    const later = { pricedAt: '2026-12-22T12:00:01.000Z' };
    expect(productMarks(en, item('a', later), c)).toEqual([]);
    expect(productMarks(en, item('new', later), c)).toEqual([]);
    expect(hasNewPrices([item('a', later)], c)).toBe(false);
    const newer = { ...c, readAt: '2026-12-22T12:00:05.000Z' };
    expect(latestCatalog(newer, c)).toBe(newer);
    expect(latestCatalog(c, newer)).toBe(newer);
    expect(latestCatalog(null, c)).toBe(c);
  });

  it('puts stock and the age of the prices in words (13, 20)', () => {
    expect(stockText(en, product('a'))).toBe('');
    expect(stockText(en, product('a', { available: 1 }))).toBe('1 left');
    expect(stockText(en, product('a', { status: 'off' }))).toBe('Not for sale');
    const old = item('b', { pricedAt: '2026-12-20T12:00:00.000Z' });
    expect(pricesText(en, [item('a'), old])).toBe(pricesText(en, [old]));
    expect(pricesText(en, [])).toBe('');
  });

  it('says why a save was refused, with the product (14, 15)', () => {
    const text = (reason: string, over = {}) =>
      storeErrorText(en, 'invalid_items', { reason, ...over });
    expect(text('price_changed', { name: 'Mug' })).toMatch(/^The price of Mug has just changed/);
    expect(text('short_stock', { name: 'Mug', max: 2 })).toBe('Mug: only 2 left.');
    expect(text('too_many_products', { max: 20 })).toMatch(/up to 20 different/);
    expect(text('not_for_sale')).toMatch(/^A product is not for sale/);
    expect(storeErrorText(en, 'items_changed')).toMatch(/save again/);
  });
});

describe('the history (7, 19)', () => {
  it('tells what changed in the products and in the value', () => {
    const text = dealActivityText(en, {
      id: '1',
      action: 'deal.items',
      actorName: 'Ana',
      createdAt: '',
      detail: {
        products: [
          { name: 'Mug', from: null, to: { quantity: 2, priceCents: 1000 } },
          {
            name: 'Cap',
            from: { quantity: 1, priceCents: 500 },
            to: { quantity: 3, priceCents: 600 },
          },
          { name: 'Pen', from: { quantity: 1, priceCents: 100 }, to: null },
        ],
        more: 4,
        valueCents: { from: null, to: 3800 },
      },
    }).replace(/ /g, ' ');
    expect(text).toMatch(/^Ana changed the products: 2 × Mug at R\$\s?10\.00 added; /);
    expect(text).toMatch(/Cap from 1 to 3 units; Cap from R\$\s?5\.00 to R\$\s?6\.00; Pen removed/);
    expect(text).toMatch(/and 4 more\. Value: — to R\$\s?38\.00$/);
  });

  it('tells who changed the connection, without a value of a secret', () => {
    const text = (action: string, detail: Record<string, unknown>) =>
      auditSentence(en, {
        id: '1',
        at: '',
        workspace: null,
        actorName: 'Ana',
        action,
        targetType: 'store',
        targetId: null,
        detail,
      });
    expect(text('store.create', { address: 'https://store.example' })).toBe(
      'Ana connected the store https://store.example',
    );
    expect(text('store.update', { changed: ['baseUrl', 'feedKey'], turnedOff: true })).toBe(
      "Ana changed the store (API URL, This platform's API key), which was turned off",
    );
    expect(text('store.update', { changed: ['baseUrl'], cleared: ['feedKey'] })).toBe(
      "Ana changed the store (API URL; This platform's API key cleared)",
    );
  });
});
