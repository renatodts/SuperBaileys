'use client';

import { Card } from '@superbaileys/ui';
import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import { type OrdersStatus, receivingText, refusedText } from '../../../lib/orders';
import { type StoreView, storeErrorText } from '../../../lib/store';
import { type CheckStatus, checkLine } from '../../../lib/store-events';
import { useT } from '../../i18n';
import { ErrorLine } from '../../ui';
import { StoreAddress } from './address';

/**
 * Whether the store's orders arrive, the address to give it (71-store-orders criterion 6), and the daily
 * check that brings those that did not (73-store-check criterion 8).
 */
export function OrdersCard({
  companyId,
  store,
  orders,
  check,
  reload,
}: {
  companyId: string;
  store: StoreView;
  orders: OrdersStatus | null;
  check: CheckStatus | null;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  const state = receivingText(tr, store);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checked = check && checkLine(tr, check);

  async function checkNow() {
    setBusy(true);
    setError(null);
    try {
      await api(`/stores/${store.id}/check`, { method: 'POST', body: {} });
    } catch (err) {
      const known = err instanceof ApiError;
      setError(storeErrorText(tr, known ? err.code : undefined, known ? err.body : {}));
    }
    await reload();
    setBusy(false);
  }

  return (
    <Card title={tr('orders.orders')}>
      <div role="status">
        <p className={state.ok ? undefined : 'sale-alert'}>{state.text}</p>
        <p className="sale-muted">
          {orders?.receivedAt
            ? tr('orders.lastOrder', { time: dateTimeText(tr, orders.receivedAt) })
            : tr('orders.noneArrived')}
        </p>
        {orders?.refused && (
          <p className="sale-alert">
            {tr('orders.lastRefused', {
              time: dateTimeText(tr, orders.refused.at),
              reason: refusedText(tr, orders.refused.code),
            })}
          </p>
        )}
        {checked && <p className={checked.alert ? 'sale-alert' : undefined}>{checked.text}</p>}
      </div>
      {store.active && (
        <div className="row-actions">
          <button type="button" disabled={busy || !!check?.running} onClick={() => void checkNow()}>
            {tr('storeEvents.checkNow')}
          </button>
        </div>
      )}
      <ErrorLine error={error} />
      <StoreAddress
        id="orders-address-help"
        path={`/api/stores/${store.id}/events`}
        label={tr('orders.address')}
        hint={tr('orders.addressHint')}
      >
        <a className="button" href={`/sales/orders?companyId=${companyId}`}>
          {tr('orders.storeOrders')}
        </a>
      </StoreAddress>
    </Card>
  );
}
