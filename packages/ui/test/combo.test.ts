import { describe, expect, it } from 'vitest';
import { comboRows, comboStart } from '../src/combo';
import { placeList } from '../src/place-list';

// 133-model-picker criteria 1 to 3: what the open list shows and which row is marked.

const groups = [
  { label: 'For conversations', options: ['gpt-4o', 'gpt-4o-mini', 'Gemini-Flash'] },
  { label: 'Other models', options: ['gpt-4o-mini-tts'] },
];

describe('the list of a combo box', () => {
  it('finds the names with every word typed, in any order and case', () => {
    expect(comboRows(groups, 'MINI gpt')).toEqual([
      { label: 'For conversations', options: ['gpt-4o-mini'] },
      { label: 'Other models', options: ['gpt-4o-mini-tts'] },
    ]);
    // one group left: no heading
    expect(comboRows(groups, 'flash')).toEqual([{ options: ['Gemini-Flash'] }]);
    expect(comboRows(groups, 'flash whisper')).toEqual([]);
    // just opened: everything
    expect(comboRows(groups, null)).toEqual(groups);
  });

  it('marks the value, else the first one found, else none', () => {
    const all = ['a-1', 'a', 'b'];
    expect(comboStart(all, 'b', null)).toBe(2);
    expect(comboStart(all, 'gone', null)).toBe(-1);
    expect(comboStart(all, 'a', 'a')).toBe(1);
    expect(comboStart(all, 'a-', 'a-')).toBe(0);
    expect(comboStart(all, '', '')).toBe(-1);
    expect(comboStart(all, 'B', null, (x, y) => x === y.toLowerCase())).toBe(2);
  });
});

describe('where a list opens', () => {
  it('keeps the list inside what a phone shows over its keyboard', () => {
    const list = { width: 300, height: 280 };
    const view = { left: 0, top: 0, width: 390, height: 420 };
    expect(placeList({ left: 200, top: 40, bottom: 60 }, list, view)).toEqual({
      left: 82,
      top: 66,
      maxHeight: 280,
    });
    const over = placeList({ left: 20, top: 350, bottom: 370 }, list, view);
    expect(over).toEqual({ left: 20, top: 64, maxHeight: 280 });
  });
});
