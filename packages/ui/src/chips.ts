/**
 * Rules of the chips list field (48-screen-layout, AD-062), kept out of the component so vitest
 * reaches them. `ChipsInput` (`chips-input.tsx`) feeds the box's text here.
 */

/** One item of a chips field: its text and, for an item picked from suggestions, its database id. */
export interface Chip {
  id?: string;
  label: string;
  /** Extra class on the chip, e.g. a tag's colour. */
  className?: string;
}

/** Comma and line break: the default separators. A select field's options use line break only. */
export const DEFAULT_SEPARATORS: readonly string[] = [',', '\n'];

/** Trimmed, inner whitespace collapsed to one space. */
export function cleanLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Lower case without accents, for duplicate checks and suggestion search. */
export function foldLabel(text: string): string {
  return cleanLabel(text).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * Splits the box's text at the separators: every piece before the last separator is complete,
 * the text after it stays in the box (`rest`). With no separator, nothing is complete.
 * - "a, b" -> pieces [a], rest " b"; "a,," -> pieces [a], rest ""
 */
export function splitDraft(
  text: string,
  separators: readonly string[] = DEFAULT_SEPARATORS,
): { pieces: string[]; rest: string } {
  const normalized = text.replace(/\r\n?/g, '\n');
  let last = -1;
  for (const s of separators) last = Math.max(last, normalized.lastIndexOf(s));
  if (last < 0) return { pieces: [], rest: text };
  const head = normalized.slice(0, last);
  const rest = normalized.slice(last + 1);
  const pieces = splitAll(head, separators);
  return { pieces, rest };
}

/** Every non-empty piece of `text` split at any separator (a paste, or the box on blur). */
export function splitAll(
  text: string,
  separators: readonly string[] = DEFAULT_SEPARATORS,
): string[] {
  let parts = [text.replace(/\r\n?/g, '\n')];
  for (const s of separators) parts = parts.flatMap((p) => p.split(s));
  return parts.map(cleanLabel).filter(Boolean);
}

/** Whether an item with the same id (when both have one) or the same folded label is in `items`. */
export function hasChip(items: readonly Chip[], chip: Chip): boolean {
  return items.some((x) =>
    x.id !== undefined && chip.id !== undefined
      ? x.id === chip.id
      : foldLabel(x.label) === foldLabel(chip.label),
  );
}

export interface AddOptions {
  /** Items the person may pick; a typed piece that matches one exactly takes its id. */
  suggestions?: readonly Chip[];
  /** Only suggestions may become chips; other text is left out (and kept by the caller). */
  restricted?: boolean;
  /** The most items the field takes; pieces past it are left out. */
  max?: number;
}

/**
 * The list with `pieces` added in order: cleaned, matched to a suggestion when one has the same
 * folded label, without duplicates. Returns what was refused (restricted, over `max`) so the box
 * can keep it.
 * - [a] + ["A", "b"] -> [a, b]; restricted with suggestions [VIP#1] + ["vip", "x"] -> [VIP#1], left ["x"]
 */
export function addChips(
  items: readonly Chip[],
  pieces: readonly string[],
  opts: AddOptions = {},
): { items: Chip[]; left: string[] } {
  const next = [...items];
  const left: string[] = [];
  for (const raw of pieces) {
    const label = cleanLabel(raw);
    if (!label) continue;
    const match = opts.suggestions?.find((s) => foldLabel(s.label) === foldLabel(label));
    if (opts.restricted && !match) {
      left.push(label);
      continue;
    }
    const chip: Chip = match ? { ...match } : { label };
    if (hasChip(next, chip)) continue;
    if (opts.max !== undefined && next.length >= opts.max) {
      left.push(label);
      continue;
    }
    next.push(chip);
  }
  return { items: next, left };
}

/** At most `limit` suggestions not picked yet whose folded label contains the folded query. */
export function matchSuggestions(
  suggestions: readonly Chip[],
  items: readonly Chip[],
  query: string,
  limit = 8,
): Chip[] {
  const q = foldLabel(query);
  return suggestions
    .filter((s) => !hasChip(items, s) && (!q || foldLabel(s.label).includes(q)))
    .slice(0, limit);
}

/** The first message `validate` gives for an item, or null when every item is valid. */
export function chipsError(
  items: readonly Chip[],
  validate?: (label: string) => string | null,
): string | null {
  if (!validate) return null;
  for (const c of items) {
    const e = validate(c.label);
    if (e) return e;
  }
  return null;
}

/** Plain labels, for fields stored as a list of strings. */
export const chipLabels = (items: readonly Chip[]) => items.map((c) => c.label);

/** Chips from stored strings. */
export const chipsOf = (labels: readonly string[]): Chip[] => labels.map((label) => ({ label }));

/**
 * The active row of a menu or suggestion list after a key, wrapping at the ends, or null when the
 * key is not a move. -1 means none active.
 */
export function listMove(index: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return index < 0 || index >= count - 1 ? 0 : index + 1;
    case 'ArrowUp':
      return index <= 0 ? count - 1 : index - 1;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
