import { describe, expect, it } from 'vitest';
import { checkHours, isWithinHours, type WeeklyHours } from '../src/index.js';

const tz = 'America/Sao_Paulo';
const week: WeeklyHours = {
  '1': ['08:00-18:00'],
  '2': ['08:00-18:00'],
  '3': ['08:00-12:00', '13:00-18:00'],
};

describe('business hours (criterion 32)', () => {
  it('is open at 17:59 and closed at 18:00 on Monday in São Paulo', () => {
    // 2026-12-21 is a Monday; São Paulo is UTC-3
    expect(isWithinHours(week, tz, new Date('2026-12-21T20:59:00Z'))).toBe(true);
    expect(isWithinHours(week, tz, new Date('2026-12-21T21:00:00Z'))).toBe(false);
    expect(isWithinHours(week, tz, new Date('2026-12-21T11:00:00Z'))).toBe(true);
    expect(isWithinHours(week, tz, new Date('2026-12-21T10:59:00Z'))).toBe(false);
  });

  it('is closed all day on a day with no range, and during a lunch gap', () => {
    expect(isWithinHours(week, tz, new Date('2026-12-20T13:00:00Z'))).toBe(false); // Sunday 10:00
    expect(isWithinHours(week, tz, new Date('2026-12-23T15:30:00Z'))).toBe(false); // Wed 12:30
    expect(isWithinHours(week, tz, new Date('2026-12-23T16:30:00Z'))).toBe(true); // Wed 13:30
  });

  it('uses the time zone, not UTC', () => {
    // Monday 01:00 UTC is Sunday 22:00 in São Paulo
    expect(isWithinHours({ '1': ['00:00-24:00'] }, tz, new Date('2026-12-21T01:00:00Z'))).toBe(
      false,
    );
    expect(isWithinHours({ '1': ['00:00-24:00'] }, 'UTC', new Date('2026-12-21T01:00:00Z'))).toBe(
      true,
    );
  });

  it('validates the shape', () => {
    expect(checkHours(week)).toBe(true);
    expect(checkHours({ '7': ['08:00-18:00'] })).toBe(false);
    expect(checkHours({ '1': ['18:00-08:00'] })).toBe(false);
    expect(checkHours({ '1': ['8:00-18:00'] })).toBe(false);
    expect(checkHours([])).toBe(false);
  });
});
