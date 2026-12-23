import { foldName } from '@superbaileys/bot-engine';

// Which tag names are the same and which look alike (64-tag-suggestions criteria 3, 11): pure
// rules over Portuguese names. A person decides every pair, so they only need to be useful.

/** Dropped when comparing words. Never a negation or a prefix: `ex`, `nao` and `sem` change it all. */
const FILLERS = new Set(
  'a o as os e de da do das dos em no na nos nas para cliente contato'.split(' '),
);
/** Below this many letters one change is usually another word ("junho" and "julho"). */
const TYPO_MIN = 7;

const wordsOf = (name: string) => foldName(name).match(/[\p{L}\p{N}]+/gu) ?? [];

function singular(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (/(oes|aes)$/.test(w)) return `${w.slice(0, -3)}ao`;
  if (w.length > 4 && /[aeo]is$/.test(w)) return `${w.slice(0, -2)}l`;
  if (/ns$/.test(w)) return `${w.slice(0, -2)}m`;
  if (/[aeiou](res|zes)$/.test(w)) return w.slice(0, -2);
  return w.replace(/s$/, '');
}

/** Two names with one key are the same tag: case, accents, punctuation, spaces and plural apart. */
export function tagKey(name: string): string {
  const key = wordsOf(name)
    .map(singular)
    .join(' ')
    // "follow up" is "followup", but "lote 1 2" is not "lote 12"
    .replace(/(?<!\d) | (?!\d)/g, '');
  return key || foldName(name).replace(/\s+/g, ' ');
}

/** One letter changed, added or removed, or two neighbours swapped. */
function oneChange(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  if (x.length === y.length) {
    return (
      x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2))
    );
  }
  return x.length > y.length ? x.slice(1) === y : y.slice(1) === x;
}

const typo = (a: string, b: string) =>
  a[0] === b[0] && Math.min(a.length, b.length) >= TYPO_MIN && oneChange(a, b);

export type AlikeReason = 'spelling' | 'words';

/** Why two tags look alike, or null. */
export function tagsAlike(a: string, b: string): AlikeReason | null {
  if (tagKey(a) === tagKey(b)) return 'spelling';
  const [x, y] = [wordsOf(a).map(singular), wordsOf(b).map(singular)];
  const numbers = (ws: string[]) => ws.filter((w) => /\d/.test(w)).join(' ');
  if (numbers(x) !== numbers(y)) return null;
  const main = (ws: string[]) =>
    ws
      .filter((w, i) => !FILLERS.has(w) || (w.length === 1 && i > 0 && i === ws.length - 1))
      .sort()
      .join(' ');
  if (main(x) && main(x) === main(y)) return 'words';
  if (x.length !== y.length) return null;
  const off = x.flatMap((w, i) => (w === y[i] ? [] : [[w, y[i] as string] as const]));
  const [only] = off;
  return off.length === 1 && only && typo(...only) ? 'spelling' : null;
}
