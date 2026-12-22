import type { Translate } from './i18n';
/** "a, b and c" */
export function joinNames(tr: Translate, names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return tr('shell.namesAndNames2', {
    names: names.slice(0, -1).join(', '),
    names2: names[names.length - 1],
  });
}
