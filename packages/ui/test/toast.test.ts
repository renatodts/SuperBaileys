import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createToasts, lifeOf, type Toast, toastTop, withToast } from '../src/toast';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// 104-toasts criteria 2, 4: a success leaves by itself, an error waits to be closed
test('a success goes away, stops while someone reads, and an error stays', () => {
  const t = createToasts();
  t.add('success', 'Saved.');
  t.add('error', "Couldn't delete.");
  vi.advanceTimersByTime(3000);
  t.pause('pointer');
  t.pause('hidden');
  t.resume('hidden');
  vi.advanceTimersByTime(60_000);
  expect(t.list().map((x) => x.text)).toEqual(['Saved.', "Couldn't delete."]);
  t.resume('pointer');
  vi.advanceTimersByTime(1500);
  expect(t.list().map((x) => x.text)).toEqual(["Couldn't delete."]);
  expect(lifeOf('success', 'x'.repeat(400))).toBe(8000);
});

test('closing one before it is shown keeps it from showing', () => {
  const t = createToasts();
  t.dismiss(t.add('error', 'Old'));
  vi.advanceTimersByTime(1000);
  expect(t.list()).toEqual([]);
});

test('the same words are not stacked, and the limit never drops an error', () => {
  const of = (id: number, kind: Toast['kind'], text: string): Toast => ({
    id,
    kind,
    text,
    left: null,
  });
  let list: Toast[] = [];
  list = withToast(list, of(1, 'error', 'no'));
  for (const [i, text] of ['a', 'a', 'b', 'c', 'd'].entries())
    list = withToast(list, of(i + 2, 'success', text));
  expect(list.map((x) => x.text)).toEqual(['no', 'b', 'c', 'd']);
});

// criterion 3
test('the toasts begin under a header at the top, and ignore a side rail', () => {
  expect(toastTop([], 800)).toBe(16);
  expect(toastTop([{ top: 0, bottom: 56 }], 844)).toBe(64);
  expect(toastTop([{ top: 220, bottom: 270 }], 800)).toBe(16);
  const rail = { top: 0, bottom: 800 };
  expect(toastTop([rail], 800)).toBe(16);
  expect(toastTop([rail, { top: 16, bottom: 116 }], 800)).toBe(124);
});
