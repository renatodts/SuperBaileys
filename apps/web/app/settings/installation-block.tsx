'use client';

import { type ReactNode, useId } from 'react';
import { useT } from '../i18n';

/** A choice: its name and one line, with the control at the end of the line. */
export function InstallationBlock({
  title,
  line,
  lineId,
  children,
}: {
  title: string;
  line: ReactNode;
  lineId?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="installation-block" aria-labelledby={id}>
      <div>
        <h2 id={id}>{title}</h2>
        <p id={lineId} className="muted">
          {line}
        </p>
      </div>
      {children}
    </section>
  );
}

/** A block that could not be read; the others stay. */
export function BlockFailed({
  title,
  text,
  onRetry,
}: {
  title: string;
  text: string;
  onRetry: () => void;
}) {
  const tr = useT();
  return (
    <InstallationBlock title={title} line={text}>
      <button type="button" onClick={onRetry}>
        {tr('common.tryAgain')}
      </button>
    </InstallationBlock>
  );
}
