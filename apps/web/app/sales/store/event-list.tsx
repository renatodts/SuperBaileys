'use client';

import { Bone, Bones, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import { storeErrorText } from '../../../lib/store';
import {
  type EventPage,
  eventDetail,
  eventRecord,
  eventState,
  eventTitle,
  eventWay,
  joinEvents,
  type StoreEvent,
} from '../../../lib/store-events';
import { useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { ErrorLine } from '../../ui';

/** Several events come together: one read shows them all. */
const SETTLE_MS = 400;

/** The events of a company, read again as they happen (73-store-check criteria 14, 16). */
export function useStoreEvents(q: { companyId: string; failed: boolean; limit: number }) {
  const { companyId, failed: onlyFailed, limit } = q;
  const [pages, setPages] = useState<EventPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const shown = useRef(1);
  const turn = useRef(0);

  const load = useCallback(
    async (count: number) => {
      if (!companyId) return;
      const mine = ++turn.current;
      try {
        const got: EventPage[] = [];
        for (let cursor: string | null = null; got.length < count; ) {
          const query = new URLSearchParams({ companyId, limit: String(limit) });
          if (onlyFailed) query.set('failed', '1');
          if (cursor) query.set('cursor', cursor);
          const page: EventPage = await api<EventPage>(`/store-events?${query}`);
          got.push(page);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        if (mine !== turn.current) return;
        shown.current = count;
        setPages(got);
        setFailed(false);
      } catch {
        if (mine === turn.current) setFailed(true);
      }
    },
    [companyId, onlyFailed, limit],
  );
  const reload = useCallback(() => load(shown.current), [load]);

  useEffect(() => {
    setPages(null);
    setFailed(false);
    void load(1);
  }, [load]);

  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef(reload);
  now.current = reload;
  useEffect(() => () => clearTimeout(later.current), []);
  useRealtime(
    (e) => {
      if (e.companyId !== companyId || (e.kind !== 'order' && e.kind !== 'deal')) return;
      clearTimeout(later.current);
      later.current = setTimeout(() => void now.current(), SETTLE_MS);
    },
    () => void reload(),
  );

  return {
    items: pages && joinEvents(pages),
    store: pages?.[0]?.store ?? null,
    more: !!pages?.at(-1)?.nextCursor,
    failed,
    loadingMore,
    reload,
    async showMore() {
      setLoadingMore(true);
      await load(shown.current + 1);
      setLoadingMore(false);
    },
  };
}
export type StoreEvents = ReturnType<typeof useStoreEvents>;

export function EventList({ events, empty }: { events: StoreEvents; empty: string }) {
  const tr = useT();
  const { items, failed, reload } = events;
  return (
    <>
      {failed && (
        <p className="error" role="alert">
          {tr('storeEvents.couldntLoad')}{' '}
          <button type="button" onClick={() => void reload()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!items && !failed && <EventsSkeleton />}
      {items && items.length === 0 && <p className="empty">{empty}</p>}
      {items && items.length > 0 && (
        <ul className="store-event-list">
          {items.map((e) => (
            <EventRow key={e.id} event={e} reload={reload} />
          ))}
        </ul>
      )}
    </>
  );
}

function EventsSkeleton() {
  return (
    <Skeleton>
      <ul className="store-event-list">
        <Bones n={6}>
          {(i) => (
            <li className="store-event">
              <div className="store-event-head">
                <strong>
                  <Bone w={130 + ((i * 47) % 80)} />
                </strong>
                <span className="chip">
                  <Bone w={58} />
                </span>
              </div>
              <p className="sale-muted">
                <Bone w={170} />
              </p>
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

function EventRow({ event: e, reload }: { event: StoreEvent; reload: () => Promise<void> }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = eventState(tr, e);
  const record = eventRecord(tr, e);
  const detail = eventDetail(tr, e);
  const title = eventTitle(tr, e);

  async function retry() {
    setBusy(true);
    setError(null);
    try {
      await api(`/store-events/${e.id}/retry`, { method: 'POST', body: {} });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(code === 'cannot_retry' ? tr('storeEvents.cannotRetry') : storeErrorText(tr, code));
    }
    await reload();
    setBusy(false);
  }

  return (
    <li className="store-event">
      <div className="store-event-head">
        <strong>{title}</strong>
        {record &&
          (record.href ? <a href={record.href}>{record.text}</a> : <span>{record.text}</span>)}
        <span className={`chip order-${state.tone}`}>{state.text}</span>
      </div>
      <p className="sale-muted">
        {eventWay(tr, e)} · <time dateTime={e.at}>{dateTimeText(tr, e.at)}</time>
      </p>
      {detail && <p>{detail}</p>}
      {e.canRetry && (
        <div className="row-actions">
          <button
            type="button"
            disabled={busy}
            aria-label={`${tr('common.tryAgain')}: ${[title, record?.text].filter(Boolean).join(', ')}`}
            onClick={() => void retry()}
          >
            {tr('common.tryAgain')}
          </button>
        </div>
      )}
      <ErrorLine error={error} />
    </li>
  );
}
