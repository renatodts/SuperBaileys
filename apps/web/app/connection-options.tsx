'use client';

import type { ConnectionChoice } from '../lib/ai';
import { useT } from './i18n';

/**
 * The options of a choice of AI connection: with some of the workspace and some of the platform, in
 * two groups, so nobody spends the wrong key by its name (131 criterion 13).
 */
export function ConnectionOptions({
  of,
  after,
  disabled,
}: {
  of: readonly ConnectionChoice[];
  /** Said after the name. */
  after?: (c: ConnectionChoice) => string;
  disabled?: (c: ConnectionChoice) => boolean;
}) {
  const tr = useT();
  const options = (list: readonly ConnectionChoice[]) =>
    list.map((c) => (
      <option key={c.id} value={c.id} disabled={disabled?.(c)}>
        {c.name}
        {after?.(c)}
      </option>
    ));
  const own = of.filter((c) => c.own);
  if (own.length === 0 || own.length === of.length) return options(of);
  return (
    <>
      <optgroup label={tr('connections.ofThisWorkspace')}>{options(own)}</optgroup>
      <optgroup label={tr('connections.sharedByThePlatform')}>
        {options(of.filter((c) => !c.own))}
      </optgroup>
    </>
  );
}
