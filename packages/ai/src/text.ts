// Text that is safe to send as JSON to any provider: a string cut in the middle of a UTF-16
// surrogate pair (an emoji) leaves a lone surrogate, which strict JSON parsers refuse with
// 400 "no low surrogate in string" (Renato's report, 2026-12-21).

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The text with every lone surrogate replaced by U+FFFD. */
export const wellFormed = (s: string): string => s.replace(LONE, '\uFFFD');

/** At most `max` UTF-16 units, ending in "…" when cut, never splitting a surrogate pair. */
export function clip(s: string, max: number): string {
  const w = wellFormed(s);
  if (w.length <= max) return w;
  let end = Math.max(0, max - 1);
  const c = w.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return `${w.slice(0, end)}…`;
}

/** Every string inside a JSON value made well-formed (the request body's last guard). */
export function wellFormedDeep<T>(v: T): T {
  if (typeof v === 'string') return wellFormed(v) as T;
  if (Array.isArray(v)) return v.map(wellFormedDeep) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, wellFormedDeep(x)]),
    ) as T;
  }
  return v;
}
