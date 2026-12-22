'use client';

import { useEffect, useState } from 'react';
import { type AuditItem, auditSentence, auditTime } from '../lib/accounts';
import { api } from '../lib/client';
import { useT } from './i18n';
import { ErrorLine, useRunner } from './ui';

/** The audit log, newest first, 50 at a time (05-accounts criterion 33). */
export function AuditList({ path, showAgency }: { path: string; showAgency: boolean }) {
  const tr = useT();
  const [items, setItems] = useState<AuditItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const { error, busy, run } = useRunner();

  async function load(cursor?: string) {
    const r = await run(() =>
      api<{ items: AuditItem[]; nextCursor: string | null }>(
        `${path}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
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
      {items && items.length === 0 && <p className="empty">{tr('shell.nothingRecordedYet')}</p>}
      {items && items.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>{tr('shell.when')}</th>
              {showAgency && <th>{tr('common.agency')}</th>}
              <th>{tr('shell.whatHappened')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td data-label={tr('shell.when')}>{auditTime(tr, i.at)}</td>
                {showAgency && (
                  <td data-label={tr('common.agency')}>{i.agency?.name ?? tr('shell.platform')}</td>
                )}
                <td data-label={tr('shell.whatHappened')}>{auditSentence(tr, i)}</td>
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
