import { describe, expect, it } from 'vitest';
import {
  addChips,
  chipLabels,
  chipsError,
  chipsOf,
  cleanLabel,
  foldLabel,
  listMove,
  matchSuggestions,
  splitAll,
  splitDraft,
} from '../src/chips';

// 48-screen-layout criteria 4-9 (AD-062).

describe('splitDraft (criterion 4: a separator in the box ends a chip)', () => {
  it('keeps text without a separator in the box', () => {
    expect(splitDraft('atend')).toEqual({ pieces: [], rest: 'atend' });
  });
  it('ends every piece before the last separator, the rest stays', () => {
    expect(splitDraft('a, b')).toEqual({ pieces: ['a'], rest: ' b' });
    expect(splitDraft('a,')).toEqual({ pieces: ['a'], rest: '' });
    expect(splitDraft('a,,b,c')).toEqual({ pieces: ['a', 'b'], rest: 'c' });
  });
  it('reads line breaks too, and only line breaks when the field says so', () => {
    expect(splitDraft('a\nb')).toEqual({ pieces: ['a'], rest: 'b' });
    expect(splitDraft('Campinas, SP', ['\n'])).toEqual({ pieces: [], rest: 'Campinas, SP' });
    expect(splitDraft('Campinas, SP\n', ['\n'])).toEqual({ pieces: ['Campinas, SP'], rest: '' });
  });
});

describe('splitAll (criterion 5: a paste)', () => {
  it('drops empty pieces and cleans spaces', () => {
    expect(splitAll('a, b,, c')).toEqual(['a', 'b', 'c']);
    expect(splitAll('  um   dois ,\r\ntrês')).toEqual(['um dois', 'três']);
  });
  it('keeps commas when the field splits on line breaks only', () => {
    expect(splitAll('Campinas, SP\nSão Paulo, SP', ['\n'])).toEqual([
      'Campinas, SP',
      'São Paulo, SP',
    ]);
  });
});

describe('addChips (criteria 5, 9)', () => {
  it('drops duplicates ignoring case, accents and spaces', () => {
    const r = addChips(chipsOf(['a']), ['A', 'b', ' b ']);
    expect(chipLabels(r.items)).toEqual(['a', 'b']);
    expect(chipLabels(addChips(chipsOf(['Promoção']), ['promocao']).items)).toEqual(['Promoção']);
  });
  it('takes the id and label of a matching suggestion', () => {
    const r = addChips([], ['vip'], { suggestions: [{ id: 't1', label: 'VIP' }] });
    expect(r.items).toEqual([{ id: 't1', label: 'VIP' }]);
  });
  it('refuses text that matches no suggestion when restricted, and returns it', () => {
    const r = addChips([], ['vip', 'x'], {
      suggestions: [{ id: 't1', label: 'VIP' }],
      restricted: true,
    });
    expect(r.items).toEqual([{ id: 't1', label: 'VIP' }]);
    expect(r.left).toEqual(['x']);
  });
  it('compares ids, not labels, when both have one', () => {
    const r = addChips([{ id: 'a', label: 'Same' }], ['Same'], {
      suggestions: [{ id: 'b', label: 'Same' }],
    });
    expect(r.items).toHaveLength(2);
  });
  it('stops at max and returns the rest', () => {
    const r = addChips(chipsOf(['a']), ['b', 'c'], { max: 2 });
    expect(chipLabels(r.items)).toEqual(['a', 'b']);
    expect(r.left).toEqual(['c']);
  });
});

describe('matchSuggestions (criterion 9)', () => {
  const s = [
    { id: '1', label: 'Promoção de natal' },
    { id: '2', label: 'Prospect' },
    { id: '3', label: 'Cliente VIP' },
  ];
  it('filters by folded text and leaves out what is picked', () => {
    expect(matchSuggestions(s, [], 'promo').map((x) => x.id)).toEqual(['1']);
    expect(matchSuggestions(s, [{ id: '2', label: 'Prospect' }], 'pro').map((x) => x.id)).toEqual([
      '1',
    ]);
    expect(matchSuggestions(s, [], '').length).toBe(3);
  });
});

describe('chipsError (criterion 8)', () => {
  const hours = (v: string) =>
    /^\d\d:\d\d-\d\d:\d\d$/.test(v) ? null : 'Use o formato 08:00-18:00.';
  it('gives the first invalid item message, or null', () => {
    expect(chipsError(chipsOf(['08:00-12:00']), hours)).toBeNull();
    expect(chipsError(chipsOf(['08:00-12:00', '13h às 18h']), hours)).toBe(
      'Use o formato 08:00-18:00.',
    );
    expect(chipsError(chipsOf(['x']))).toBeNull();
  });
});

describe('labels', () => {
  it('cleans and folds', () => {
    expect(cleanLabel('  a   b ')).toBe('a b');
    expect(foldLabel('Ação')).toBe('acao');
  });
});

describe('listMove (criterion 22: menu and suggestion keys)', () => {
  it('wraps at the ends and knows Home and End', () => {
    expect(listMove(-1, 'ArrowDown', 3)).toBe(0);
    expect(listMove(2, 'ArrowDown', 3)).toBe(0);
    expect(listMove(0, 'ArrowUp', 3)).toBe(2);
    expect(listMove(1, 'Home', 3)).toBe(0);
    expect(listMove(1, 'End', 3)).toBe(2);
    expect(listMove(1, 'a', 3)).toBeNull();
    expect(listMove(0, 'ArrowDown', 0)).toBeNull();
  });
});
