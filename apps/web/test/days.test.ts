import { expect, it } from 'vitest';
import { dayLabel, startsDay } from '../lib/days';
import { pt } from './tr';

it('days of a conversation: today, yesterday and the date, and where each starts', () => {
  const now = new Date(2027, 2, 1, 0, 30);
  const at = (d: number, h: number, m = 1) => new Date(2027, m, d, h).toISOString();
  expect(dayLabel(pt, at(1, 0, 2), now)).toBe('Hoje');
  expect(dayLabel(pt, at(28, 23), now)).toBe('Ontem');
  expect(dayLabel(pt, at(27, 23), now)).toBe('27/02/2027');
  expect(startsDay(at(28, 23), undefined)).toBe(true);
  expect(startsDay(at(28, 23), at(28, 1))).toBe(false);
  expect(startsDay(at(1, 0, 2), at(28, 23))).toBe(true);
});
