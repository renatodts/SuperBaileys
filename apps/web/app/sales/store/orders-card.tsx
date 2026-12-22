'use client';

import { Card } from '@superbaileys/ui';
import { dateTimeText } from '../../../lib/dates';
import { type OrdersStatus, receivingText, refusedText } from '../../../lib/orders';
import type { StoreView } from '../../../lib/store';
import { useT } from '../../i18n';
import { StoreAddress } from './address';

/** Whether the store's orders arrive, and the address to give it (71-store-orders criterion 6). */
export function OrdersCard({
  companyId,
  store,
  orders,
}: {
  companyId: string;
  store: StoreView;
  orders: OrdersStatus | null;
}) {
  const tr = useT();
  const state = receivingText(tr, store);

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
      </div>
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
