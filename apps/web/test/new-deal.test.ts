import { describe, expect, it } from 'vitest';
import {
  discountOf,
  firstTitle,
  isPlaceError,
  NO_TYPED_TERMS,
  newFields,
  picksWait,
  placeLine,
  readSold,
} from '../lib/new-deal';
import { dealActivityText } from '../lib/sales';
import { pickRows, type StoreCatalog } from '../lib/store';
import { en, pt } from './tr';

// 84-new-deal-form S2: what the one form of a new deal sends and says.

const catalog: StoreCatalog = {
  store: { name: 'Example' },
  limits: { maxItems: 5, maxQuantity: 10, maxDiscountPercent: 20 },
  readAt: '2026-12-22T10:00:00.000Z',
  products: [
    {
      variantId: 'a',
      name: 'Candle',
      variant: '',
      priceCents: 4250,
      status: 'open',
      available: 9,
      imageUrl: null,
    },
    {
      variantId: 'b',
      name: 'Kit',
      variant: '',
      priceCents: 100,
      status: 'open',
      available: null,
      imageUrl: null,
    },
  ],
};
const rows = pickRows([], catalog);
const filled = { picked: {}, terms: NO_TYPED_TERMS, value: '' };

describe('what the deal is worth (8, 9)', () => {
  it('is the value typed while nothing is picked', () => {
    expect(readSold(en, rows, filled)).toEqual({
      ok: true,
      cents: null,
      products: false,
      body: { valueCents: null },
    });
    expect(readSold(en, [], { ...filled, value: '1,234.56' })).toMatchObject({ cents: 123_456 });
    expect(readSold(en, [], { ...filled, value: 'x' })).toMatchObject({ ok: false });
  });

  it('is the products with their terms, whatever value was typed before', () => {
    const picked = { a: 2, b: 0 };
    expect(readSold(en, rows, { ...filled, picked, value: '5' })).toEqual({
      ok: true,
      cents: 8500,
      products: true,
      body: { items: [{ variantId: 'a', quantity: 2, seenPriceCents: 4250 }] },
    });
    const terms = { discount: '5', shipping: '10', received: { amount: null } };
    expect(readSold(en, rows, { ...filled, picked, terms })).toMatchObject({
      cents: 9000,
      body: { terms: { discountCents: 500, shippingCents: 1000, receivedCents: 9000 } },
    });
    const wrong = { ...terms, discount: 'x' };
    expect(readSold(en, rows, { ...filled, picked, terms: wrong })).toMatchObject({
      ok: false,
      products: true,
    });
  });

  it('keeps the picks and terms aside while the store is not read', () => {
    const terms = { discount: '5', shipping: '', received: null };
    const f = { picked: { a: 2 }, terms, value: '30' };
    expect(readSold(en, [], f)).toMatchObject({ products: false, body: { valueCents: 3000 } });
    expect(readSold(en, rows, f)).toMatchObject({ products: true, cents: 8000 });
  });

  it('holds a save while the store is read again with something picked', () => {
    expect(picksWait({ a: 1 }, null, true)).toBe(true);
    expect(picksWait({ a: 0 }, null, true)).toBe(false);
    expect(picksWait({ a: 1 }, null, false)).toBe(false);
    expect(picksWait({ a: 1 }, catalog, true)).toBe(false);
  });

  it("caps the discount at the store's limit (5)", () => {
    const can = { discountPercent: 50, receive: true };
    expect(discountOf(can, catalog, 1000)).toEqual({ percent: 20, max: 200 });
    expect(discountOf({ ...can, discountPercent: 10 }, catalog, 1000).max).toBe(100);
  });
});

describe('what comes filled in (10, 13)', () => {
  it('names the deal after the contact, never by the private name', () => {
    expect(firstTitle(en, null)).toBe('');
    expect(firstTitle(en, { id: '1', name: 'Bruna', phone: null })).toBe('Bruna');
    const saved = { id: '1', name: 'Bruna loud', customerName: null, phone: '5548999990000' };
    expect(firstTitle(en, saved)).toBe('+55 48 99999-0000');
  });

  it('says the place in one line, and opens it for its own refusals', () => {
    const stage = { id: 's', name: 'New' };
    const funnels = [{ id: 'p', name: 'Sales', isDefault: true, stages: [stage] }] as never;
    const place = { pipelineId: 'p', stageId: 's' };
    expect(placeLine(en, funnels, place, 'Ana', null)).toBe('Sales · New · Ana · no expected date');
    expect(placeLine(pt, funnels, place, null, '14/02/2027')).toBe('Sales · New · 14/02/2027');
    expect(isPlaceError('stage_gone')).toBe(true);
    expect(isPlaceError('invalid_items')).toBe(false);
    expect(isPlaceError(undefined)).toBe(false);
  });

  it("sends only the workspace's fields that were filled in", () => {
    const def = { id: '1', key: 'size', label: 'Size', type: 'text', options: [], position: 0 };
    const defs = [def, { ...def, key: 'n', label: 'N', type: 'number' }] as never;
    expect(newFields(en, defs, { size: 'G', n: '' })).toEqual({ ok: true, fields: { size: 'G' } });
    expect(newFields(en, defs, { n: 'x' })).toMatchObject({ ok: false });
  });
});

describe('the history of the creation (7)', () => {
  const line = (detail: Record<string, unknown>) =>
    dealActivityText(en, {
      id: '1',
      action: 'deal.create',
      actorName: 'Ana',
      createdAt: '',
      detail: { stage: 'New', ...detail },
    });
  it('says the products, terms and fields it came with', () => {
    expect(line({})).toBe('Ana created the deal in New');
    const text = line({
      won: true,
      products: [{ name: 'Candle', from: null, to: { quantity: 2, priceCents: 4250 } }],
      terms: { discountCents: { from: 0, to: 500 } },
      fields: ['Size', 'Date'],
    });
    expect(text).toMatch(/already won: 2 × Candle at .*42\.50 added; Discount from .*; fields/);
    expect(text).toMatch(/fields filled in: Size and Date$/);
  });
});
