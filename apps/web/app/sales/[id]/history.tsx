'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import { type DealActivity, dealActivityText } from '../../../lib/sales';
import { useT } from '../../i18n';
import { ActivitySkeleton } from '../../skeletons';

/** Everything that happened to the deal, the latest first (09-sales criterion 22). */
export function History({ dealId, version }: { dealId: string; version: number }) {
  const tr = useT();
  const [items, setItems] = useState<DealActivity[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version refetches after each change
  useEffect(() => {
    void api<{ items: DealActivity[]; nextCursor: string | null }>(`/deals/${dealId}/activity`)
      .then((r) => {
        setItems(r.items);
        setNext(r.nextCursor);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [dealId, version]);

  async function more() {
    if (!next) return;
    const r = await api<{ items: DealActivity[]; nextCursor: string | null }>(
      `/deals/${dealId}/activity?before=${next}`,
    );
    setItems((cur) => [...(cur ?? []), ...r.items]);
    setNext(r.nextCursor);
  }

  if (failed) return <p className="error">{tr('sales.couldntLoadTheHistory')}</p>;
  if (!items) return <ActivitySkeleton />;
  if (items.length === 0) return <p className="empty">{tr('sales.nothingYet')}</p>;
  return (
    <>
      <ul className="activity">
        {items.map((a) => (
          <li key={a.id}>
            <span>{dealActivityText(tr, a)}</span>
            <span className="muted nowrap">{dateTimeText(tr, a.createdAt)}</span>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" onClick={() => void more()}>
          {tr('common.loadMore')}
        </button>
      )}
    </>
  );
}
