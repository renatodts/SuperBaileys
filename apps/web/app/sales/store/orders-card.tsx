'use client';

import { Card } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { dateTimeText } from '../../../lib/dates';
import { type OrdersStatus, receivingText, refusedText } from '../../../lib/orders';
import type { StoreView } from '../../../lib/store';
import { useT } from '../../i18n';
import { Hint } from '../../ui';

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
  // the address of the page, which only the browser knows
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);
  const [copied, setCopied] = useState<string | null>(null);
  const address = origin && `${origin}/api/stores/${store.id}/events`;
  const state = receivingText(tr, store);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(tr('orders.copied'));
    } catch {
      setCopied(tr('orders.copyFailed'));
    }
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
      </div>
      <label className="sale-link">
        {tr('orders.address')}
        <input
          readOnly
          value={address}
          aria-describedby="orders-address-help"
          onFocus={(e) => e.target.select()}
        />
        <Hint id="orders-address-help">{tr('orders.addressHint')}</Hint>
      </label>
      <div className="row-actions">
        <button type="button" onClick={() => void copy()}>
          {tr('orders.copy')}
        </button>
        <a className="button" href={`/sales/orders?companyId=${companyId}`}>
          {tr('orders.storeOrders')}
        </a>
        <span className="muted" role="status">
          {copied}
        </span>
      </div>
    </Card>
  );
}
