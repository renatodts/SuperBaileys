'use client';

import { Fragment, type ReactNode, useLayoutEffect, useRef } from 'react';
import { skeletonAppeared } from './skeleton-time';
import { useUiText } from './text';

/**
 * The shape of what is loading, in the place it will take (102-loading-skeletons). Draw it with the
 * same elements and classes as the real thing and a `Bone` in place of each text, so nothing moves
 * when the data arrives. What works while it loads (a way back, a title) stays outside.
 * On a new page or tab it stays for at least its `SKELETON_MIN_MS`; elsewhere it leaves when the answer comes.
 * Styles: `@superbaileys/ui/skeleton.css`.
 */
export function Skeleton({
  label,
  status = false,
  children,
}: {
  /** What a screen reader hears; "Loading…" by default. */
  label?: string;
  /** Said at once, for what opens from a key press. */
  status?: boolean;
  children: ReactNode;
}) {
  const text = useUiText();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { held, left } = skeletonAppeared();
    box.current?.toggleAttribute('data-held', held);
    return left;
  }, []);
  return (
    <>
      {/* beside the inert box: inside it nobody would hear it */}
      <span className="ui-skeleton-text" role={status ? 'status' : undefined}>
        {label ?? text.loading}
      </span>
      <div ref={box} className="ui-skeleton" aria-hidden="true" inert>
        {children}
      </div>
    </>
  );
}

export interface BoneProps {
  /** A number is pixels; a text any CSS width. */
  w?: number | string;
  /** Only for `block` and `circle`: the others follow the text, the button or the field. */
  h?: number;
  kind?: 'text' | 'button' | 'field' | 'block' | 'circle';
}

/** One bar in place of a text (it keeps the height of the line), a button, a field or a picture. */
export function Bone({ w = '60%', h, kind = 'text' }: BoneProps) {
  return (
    <span
      className={kind === 'text' ? 'ui-bone' : `ui-bone ui-bone-${kind}`}
      style={{ width: w, height: kind === 'circle' ? (h ?? w) : h }}
    />
  );
}

/** The same shape a few times; `children` gets the index, to vary the widths. */
export function Bones({ n, children }: { n: number; children: (i: number) => ReactNode }) {
  return Array.from({ length: n }, (_, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: shapes have no id and never move
    <Fragment key={i}>{children(i)}</Fragment>
  ));
}

/** A width that is not the same on every row, between about 45% and 85%. */
export const boneWidth = (i: number): string => `${45 + ((i * 17) % 41)}%`;

export interface SkeletonColumn {
  /** The title alone, where the cells of a phone do not carry it. */
  title?: string;
  /** The title of the column, known already; on a phone each cell carries it (`data-label`). */
  label?: string;
  className?: string;
  /** What a cell holds; a line of text by default. */
  cell?: (i: number) => ReactNode;
}

/** A table that is loading: same columns, `rows` lines of bars. */
export function SkeletonTable({
  cols,
  rows = 6,
  className,
}: {
  cols: SkeletonColumn[];
  rows?: number;
  className?: string;
}) {
  return (
    <Skeleton>
      <table className={className} style={{ width: '100%' }}>
        <thead>
          <tr>
            {cols.map((c, n) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the columns never move
              <th key={n} className={c.className}>
                {c.title ?? c.label ?? <Bone w={64} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <Bones n={rows}>
            {(i) => (
              <tr>
                {cols.map((c, n) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the columns never move
                  <td key={n} className={c.className} data-label={c.label}>
                    {c.cell ? c.cell(i) : <Bone w={n === 0 ? boneWidth(i) : '50%'} />}
                  </td>
                ))}
              </tr>
            )}
          </Bones>
        </tbody>
      </table>
    </Skeleton>
  );
}
