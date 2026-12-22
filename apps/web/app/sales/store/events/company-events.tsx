'use client';

import { useState } from 'react';
import type { PickableCompany } from '../../../../lib/company-choice';
import { useCompanyChoice } from '../../../company-choice';
import { useT } from '../../../i18n';
import { EventList, useStoreEvents } from '../event-list';

interface Company extends PickableCompany {
  name: string;
}

const PAGE = 50;

export function CompanyEvents({
  companies,
  userId,
  wanted,
}: {
  companies: Company[];
  userId: string;
  wanted: string | undefined;
}) {
  const tr = useT();
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies, wanted);
  const [failed, setFailed] = useState(false);
  const events = useStoreEvents({ companyId, failed, limit: PAGE });
  // a company without a store may still have the events of one it had
  const noStore = events.items?.length === 0 && events.store === null && !failed;
  return (
    <>
      <div className="contact-filters sales-filters">
        {companies.length > 1 && (
          <select
            aria-label={tr('common.company')}
            value={companyId}
            onChange={(e) => {
              setFailed(false);
              setCompanyId(e.target.value);
            }}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        {!noStore && (
          <fieldset className="tabs status-filter">
            <legend className="sr">{tr('storeEvents.filter')}</legend>
            <button type="button" aria-pressed={!failed} onClick={() => setFailed(false)}>
              {tr('storeEvents.all')}
            </button>
            <button type="button" aria-pressed={failed} onClick={() => setFailed(true)}>
              {tr('storeEvents.onlyFailures')}
            </button>
          </fieldset>
        )}
      </div>
      <EventList
        events={events}
        empty={tr(
          noStore ? 'orders.noStore' : failed ? 'storeEvents.noneFailed' : 'storeEvents.none',
        )}
      />
      {events.more && (
        <div className="row-actions">
          <button
            type="button"
            disabled={events.loadingMore}
            onClick={() => void events.showMore()}
          >
            {events.loadingMore ? tr('common.loading') : tr('storeEvents.showMore')}
          </button>
        </div>
      )}
    </>
  );
}
