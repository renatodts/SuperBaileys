import { describe, expect, it } from 'vitest';
import { noPhotos, photoOf, type StorePhoto } from '../lib/product-photos';

// 120-product-photos criteria 3 and 5: whose photo is beside a name.

const p = (variantId: string, name: string, variant: string, url: string | null): StorePhoto => ({
  variantId,
  name,
  variant,
  url,
});
const photos = [
  p('a', 'Candle', '100 g', 'https://s/a.jpg'),
  p('b', 'Candle', '200 g', 'https://s/b.jpg'),
  p('c', 'Mug', '', 'https://s/c.jpg'),
  p('d', 'Mug', '', null),
];

describe('product photos', () => {
  it('finds a product of a deal by its id alone, whatever its name was then', () => {
    expect(photoOf(photos, { variantId: 'b', name: 'Old name', variant: '' })).toBe(
      'https://s/b.jpg',
    );
    // the store moved to another address, where the id is of something else
    expect(
      photoOf(photos, { variantId: 'b', name: 'Candle', variant: '', current: false }),
    ).toBeNull();
    expect(photoOf(photos, { variantId: 'gone', name: 'Candle', variant: '100 g' })).toBeNull();
  });

  it('finds the line of an order by name and variant, never the photo of a namesake', () => {
    expect(photoOf(photos, { name: ' candle ', variant: '100 G' })).toBe('https://s/a.jpg');
    expect(photoOf(photos, { name: 'Candle', variant: null })).toBeNull();
    // one of the two mugs has no photo: nobody can tell which was bought
    expect(photoOf(photos, { name: 'Mug', variant: null })).toBeNull();
    expect(photoOf(photos, { name: null, variant: null })).toBeNull();
  });

  it('tells a store without photos from one that did not answer', () => {
    expect(noPhotos([p('d', 'Mug', '', null)])).toBe(true);
    expect([noPhotos(null), noPhotos([]), noPhotos(photos)]).toEqual([false, false, false]);
  });
});
