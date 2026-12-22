'use client';

import { Card } from '@superbaileys/ui';
import { useT } from '../../i18n';
import { EventList, useStoreEvents } from './event-list';

const LATEST = 5;

/** The last events of the store, and the way to all of them (73-store-check criterion 16). */
export function EventsCard({ companyId }: { companyId: string }) {
  const tr = useT();
  const events = useStoreEvents({ companyId, failed: false, limit: LATEST });
  return (
    <Card
      title={tr('storeEvents.latest')}
      actions={
        <a className="button" href={`/sales/store/events?companyId=${companyId}`}>
          {tr('storeEvents.seeAll')}
        </a>
      }
    >
      <EventList events={events} empty={tr('storeEvents.none')} />
    </Card>
  );
}
