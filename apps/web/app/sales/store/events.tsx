'use client';

import { useState } from 'react';
import { useT } from '../../i18n';
import { EventList, useStoreEvents } from './event-list';

const PAGE = 50;

/** What went to the store and came from it (73-store-check criterion 14). */
export function WorkspaceEvents({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [failed, setFailed] = useState(false);
  const events = useStoreEvents({ workspaceId, failed, limit: PAGE });
  return (
    <>
      <fieldset className="tabs status-filter">
        <legend className="sr">{tr('storeEvents.filter')}</legend>
        <button type="button" aria-pressed={!failed} onClick={() => setFailed(false)}>
          {tr('storeEvents.all')}
        </button>
        <button type="button" aria-pressed={failed} onClick={() => setFailed(true)}>
          {tr('storeEvents.onlyFailures')}
        </button>
      </fieldset>
      <EventList
        events={events}
        empty={tr(failed ? 'storeEvents.noneFailed' : 'storeEvents.none')}
      />
      {events.more && (
        <div className="row-actions">
          <button
            type="button"
            disabled={events.loadingMore}
            aria-busy={events.loadingMore}
            onClick={() => void events.showMore()}
          >
            {tr('storeEvents.showMore')}
          </button>
        </div>
      )}
    </>
  );
}
