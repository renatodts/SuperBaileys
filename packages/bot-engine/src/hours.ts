// Business hours (10-bot criterion 32): weekday (0 = Sunday ... 6 = Saturday) -> ranges
// `HH:MM-HH:MM` in the agent's time zone. A day with no range is closed all day. A range is
// [start, end): 08:00-18:00 is open at 17:59 and closed at 18:00.

export type WeeklyHours = Partial<Record<'0' | '1' | '2' | '3' | '4' | '5' | '6', string[]>>;

export const RANGE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]|24):([0-5]\d)$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Minutes of a range, or null when it is malformed or empty (end <= start). */
export function parseRange(r: string): { start: number; end: number } | null {
  const m = RANGE.exec(r);
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  if (end > 24 * 60 || end <= start) return null;
  return { start, end };
}

/** Whether every key is a weekday and every range parses. */
export function checkHours(hours: unknown): hours is WeeklyHours {
  if (!hours || typeof hours !== 'object' || Array.isArray(hours)) return false;
  for (const [k, v] of Object.entries(hours)) {
    if (!/^[0-6]$/.test(k) || !Array.isArray(v) || v.length > 4) return false;
    if (!v.every((r) => typeof r === 'string' && parseRange(r))) return false;
  }
  return true;
}

/** Weekday and minute of the day of `at` in `tz`. */
export function localTime(at: Date, tz: string): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    weekday: WEEKDAYS.indexOf(get('weekday')),
    minute: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

export function isWithinHours(hours: WeeklyHours, tz: string, at: Date): boolean {
  const { weekday, minute } = localTime(at, tz);
  const ranges = hours[String(weekday) as keyof WeeklyHours] ?? [];
  return ranges.some((r) => {
    const p = parseRange(r);
    return !!p && minute >= p.start && minute < p.end;
  });
}
