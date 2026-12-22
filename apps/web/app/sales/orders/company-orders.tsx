'use client';

import { useMemo, useState } from 'react';
import type { PickableCompany } from '../../../lib/company-choice';
import { useCompanyChoice } from '../../company-choice';
import { useT } from '../../i18n';
import { OrderList, useOrders } from '../orders';

interface Company extends PickableCompany {
  name: string;
}

export function CompanyOrders({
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
  const [unlinked, setUnlinked] = useState(false);
  const of = useMemo(() => (companyId ? { companyId, unlinked } : null), [companyId, unlinked]);
  const orders = useOrders(of);
  const { page } = orders;
  // the count stays on screen while the other list is read
  const [count, setCount] = useState<{ companyId: string; n: number } | null>(null);
  if (page && (count?.companyId !== companyId || count.n !== page.unlinked)) {
    setCount({ companyId, n: page.unlinked });
  }
  const noStore = page !== null && page.store === null;
  return (
    <>
      <div className="contact-filters sales-filters">
        {companies.length > 1 && (
          <select
            aria-label={tr('common.company')}
            value={companyId}
            onChange={(e) => {
              setUnlinked(false);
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
            <legend className="sr">{tr('orders.filter')}</legend>
            <button type="button" aria-pressed={!unlinked} onClick={() => setUnlinked(false)}>
              {tr('orders.all')}
            </button>
            <button type="button" aria-pressed={unlinked} onClick={() => setUnlinked(true)}>
              {tr('orders.unlinked', { n: count?.n ?? 0 })}
            </button>
          </fieldset>
        )}
      </div>
      {noStore ? (
        <p className="empty">{tr('orders.noStore')}</p>
      ) : (
        <OrderList
          orders={orders}
          companyId={companyId}
          whose
          empty={unlinked ? tr('orders.noneUnlinked') : tr('orders.noOrders')}
        />
      )}
    </>
  );
}
