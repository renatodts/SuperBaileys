/** Rules of `ComboBox` (133-model-picker), kept out of the component so vitest reaches them. */

import { foldLabel } from './chips';

export interface ComboGroup {
  /** Its heading; shown only while more than one group has something. */
  label?: string;
  options: readonly string[];
}

/**
 * The groups with the options that have every word of `query`, in any order. Null: nothing was typed
 * since the list opened, so all of them.
 */
export function comboRows(groups: readonly ComboGroup[], query: string | null): ComboGroup[] {
  const words = foldLabel(query ?? '')
    .split(' ')
    .filter(Boolean);
  const found = groups
    .map((g) => ({
      ...g,
      options: g.options.filter((o) => {
        const text = foldLabel(o);
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((g) => g.options.length > 0);
  return found.length > 1 ? found : found.map(({ options }) => ({ options }));
}

/** The option marked before any arrow: the value itself, else the first one found for what was typed. */
export function comboStart(
  options: readonly string[],
  value: string,
  query: string | null,
  same: (a: string, b: string) => boolean = Object.is,
) {
  const at = options.findIndex((o) => same(o, value));
  return at >= 0 || !query?.trim() || options.length === 0 ? at : 0;
}
