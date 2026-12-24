'use client';

import { Bone, SkeletonTable } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { type AuditItem, auditSentence, auditTime } from '../lib/accounts';
import { api } from '../lib/client';
import { useT } from './i18n';
import { ErrorLine, useRunner } from './ui';

/** The audit log, newest first, 50 at a time (05-accounts criterion 33). */
export function AuditList({
  path,
  showWorkspace = false,
}: {
  path: string;
  showWorkspace?: boolean;
}) {
  const tr = useT();
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const { error, busy, run } = useRunner();

  async function load(cursor?: string) {
    const r = await run(() =>
      api<{ items: AuditItem[]; nextCursor: string | null }>(
        `${path}${cursor ? `${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : ''}`,
      ),
    );
    if (!r) return;
    setItems((old) => (cursor ? [...(old ?? []), ...r.items] : r.items));
    setNext(r.nextCursor);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per path
  useEffect(() => {
    void load();
  }, [path]);

  return (
    <section aria-label={tr('common.audit')}>
      <ErrorLine error={error} />
      {!items && !error && (
        <SkeletonTable className="rows" cols={[{}, { cell: () => <Bone w={96} /> }]} />
      )}
      {items && items.length === 0 && <p className="empty">{tr('shell.nothingRecordedYet')}</p>}
      {items && items.length > 0 && (
        <table className="rows">
          <thead>
            <tr>
              <th>{tr('shell.whatHappened')}</th>
              <th>{tr('shell.when')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td>
                  {auditSentence(tr, i)}
                  {showWorkspace && (
                    <div className="muted">{i.workspace?.name ?? tr('shell.platform')}</div>
                  )}
                </td>
                <td>{auditTime(tr, i.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {next && (
        <p>
          <button type="button" disabled={busy} onClick={() => void load(next)}>
            {tr('common.loadMore')}
          </button>
        </p>
      )}
    </section>
  );
}
