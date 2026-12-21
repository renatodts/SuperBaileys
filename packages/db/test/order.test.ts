import { describe, expect, it } from 'vitest';
import { placeAfter } from '../src/order.js';

// 38-base-components criterion 5: the reorder contract, without a database.
const ABCD = ['A', 'B', 'C', 'D'];

describe('placeAfter', () => {
  it('moves an item first, last and into the middle', () => {
    expect(placeAfter(ABCD, 'D', null)).toEqual(['D', 'A', 'B', 'C']);
    expect(placeAfter(ABCD, 'A', 'D')).toEqual(['B', 'C', 'D', 'A']);
    expect(placeAfter(ABCD, 'D', 'A')).toEqual(['A', 'D', 'B', 'C']);
    expect(placeAfter(ABCD, 'A', 'B')).toEqual(['B', 'A', 'C', 'D']);
  });

  it('answers null when the item already sits there', () => {
    expect(placeAfter(ABCD, 'B', 'A')).toBeNull();
    expect(placeAfter(ABCD, 'A', null)).toBeNull();
  });

  it('refuses the item itself (400) and a sibling that is gone (409)', () => {
    expect(() => placeAfter(ABCD, 'B', 'B')).toThrowError(
      expect.objectContaining({ status: 400, code: 'invalid_request' }),
    );
    expect(() => placeAfter(['B', 'C', 'D'], 'D', 'A')).toThrowError(
      expect.objectContaining({ status: 409, code: 'order_changed' }),
    );
  });
});
