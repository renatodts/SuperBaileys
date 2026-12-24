/** One part of an excerpt; `hit` when it is one of the words looked for. */
export interface ExcerptPart {
  text: string;
  hit: boolean;
}

export const EXCERPT_MAX = 120;
/** How much is shown before the first word found. */
const LEAD = 40;

/** No case and no accents, as `search_words` of the database does it. */
export const plain = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '');

/** The words of a typed text, as `search_words` of the database makes them. */
export const typedWords = (q: string): string[] => plain(q).match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The part of a message around the first word found (123-inbox-search criterion 7), with every word
 * found marked. With none in this text it is its start.
 */
export function excerptOf(raw: string, words: readonly string[]): ExcerptPart[] {
  const text = raw.replace(/\s+/g, ' ').trim();
  const hits = [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
    .filter((m) => typedWords(m[0]).some((w) => words.some((t) => w.startsWith(t))))
    .map((m) => ({ from: m.index, to: m.index + m[0].length }));
  let from = 0;
  const first = hits[0]?.from ?? 0;
  if (text.length > EXCERPT_MAX && first > LEAD) {
    const at = Math.min(first - LEAD, text.length - EXCERPT_MAX);
    const space = text.indexOf(' ', at);
    from = space >= 0 && space < first ? space + 1 : first;
  }
  let to = Math.min(text.length, from + EXCERPT_MAX);
  // never half of an emoji
  if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1] ?? '')) to -= 1;
  const parts: ExcerptPart[] = [];
  const add = (s: string, hit: boolean) => {
    if (s) parts.push({ text: s, hit });
  };
  let done = from;
  if (from > 0) add('…', false);
  for (const h of hits) {
    if (h.from < done || h.from >= to) continue;
    add(text.slice(done, h.from), false);
    done = Math.min(h.to, to);
    add(text.slice(h.from, done), true);
  }
  add(text.slice(done, to) + (to < text.length ? '…' : ''), false);
  return parts;
}
