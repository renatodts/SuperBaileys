const letters = new Intl.Segmenter();
const whole = (word: string) => [...letters.segment(word)].map((s) => s.segment);

/** The one or two letters of an avatar: whole characters, and none of a word that is only an emoji. */
export function initials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w, i) => i === 0 || /^[\p{L}\p{N}]/u.test(w))
    .map(whole);
  const [first = [], ...rest] = words;
  const last = rest.at(-1);
  return (last ? [first[0], last[0]] : first.slice(0, 2)).join('').toUpperCase();
}
