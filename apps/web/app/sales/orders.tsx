'use client';

import { Bone, Bones, Fact, Facts, Skeleton } from '@superbaileys/ui';
import { useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { dateTimeText } from '../../lib/dates';
import { orderMoneyLabel } from '../../lib/money';
import type { PickedContact } from '../../lib/new-deal';
import {
  buyerText,
  hasMoreOrders,
  linkedText,
  mergeOrderPages,
  type OrderPage,
  orderContactText,
  orderFacts,
  orderItemText,
  orderState,
  refundText,
  type StoreOrder,
} from '../../lib/orders';
import { useT } from '../i18n';
import { FactBones } from '../skeletons';
import { ErrorLine, Modal } from '../ui';
import { ContactPicker } from './contact-picker';
import { MoreDeals, useMoreFocus } from './deals';
import { usePages } from './pages';
import { ProductPhoto, useProductPhotos } from './product-photo';

// The store's orders (71-store-orders S3), in the conversation, on the contact, on the deal and on the
// workspace's page.

export type OrdersOf =
  { contactId: string } | { dealId: string } | { workspaceId: string; unlinked: boolean };

/** Orders that keep up by themselves (criterion 22). Null: nothing to read. */
export function useOrders(of: OrdersOf | null) {
  const { pages, ...rest } = usePages<OrderPage>(
    of && `/store-orders?${new URLSearchParams(queryOf(of))}`,
    (e) => {
      if (!of || (e.kind !== 'order' && e.kind !== 'contact')) return false;
      if ('workspaceId' in of) return e.workspaceId === of.workspaceId;
      if ('contactId' in of) return !e.contactId || e.contactId === of.contactId;
      // one that names nobody is of many orders at once (73-store-check criterion 8)
      const many = !e.dealId && !e.contactId;
      return e.kind !== 'order' || many || e.dealId === of.dealId;
    },
  );
  return { page: useMemo(() => pages && mergeOrderPages(pages), [pages]), ...rest };
}

const queryOf = (of: OrdersOf): Record<string, string> =>
  'workspaceId' in of
    ? { workspaceId: of.workspaceId, ...(of.unlinked ? { unlinked: '1' } : {}) }
    : { ...of };

export type Orders = ReturnType<typeof useOrders>;

/** The list with its loading, failure and "Load more". `whose` also names each order's contact. */
export function OrderList({
  orders,
  workspaceId,
  whose = false,
  empty,
  next = false,
}: {
  orders: Orders;
  workspaceId: string;
  whose?: boolean;
  empty: string;
  /** Opening it in the store is the next step of its deal (111-deal-actions criterion 10). */
  next?: boolean;
}) {
  const tr = useT();
  const { page, failed, loadingMore, reload, more } = orders;
  const listRef = useRef<HTMLUListElement | null>(null);
  const markMore = useMoreFocus(listRef, page?.items.length ?? 0);
  return (
    <div className="order-list-box">
      {failed && (
        <p className="error" role="alert">
          {tr('orders.couldntLoad')}{' '}
          <button type="button" onClick={() => void reload()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!page && !failed && (
        <Skeleton>
          <ul className="order-list">
            <Bones n={2}>
              {() => (
                <li>
                  <OrderBones />
                </li>
              )}
            </Bones>
          </ul>
        </Skeleton>
      )}
      {page && page.items.length === 0 && <p className="empty">{empty}</p>}
      {page && page.items.length > 0 && (
        <ul className="order-list" ref={listRef}>
          {page.items.map((o) => (
            <li key={o.id}>
              <OrderCard
                order={o}
                workspaceId={workspaceId}
                whose={whose}
                next={next}
                onLinked={() => void reload()}
              />
            </li>
          ))}
        </ul>
      )}
      {page && hasMoreOrders(page) && (
        <MoreDeals busy={loadingMore} onMore={more} mark={markMore} />
      )}
    </div>
  );
}

export function OrderCard({
  order: o,
  workspaceId,
  whose = false,
  next = false,
  onLinked,
}: {
  order: StoreOrder;
  workspaceId: string;
  whose?: boolean;
  next?: boolean;
  onLinked: () => void;
}) {
  const tr = useT();
  const [linking, setLinking] = useState(false);
  const photos = useProductPhotos(o.items.length > 0 ? workspaceId : null);
  const state = orderState(tr, o);
  const refund = refundText(tr, o);
  const linked = linkedText(tr, o);
  const buyer = buyerText(tr, o);
  const number = tr('orders.number', { n: String(o.number) });
  return (
    <article aria-label={number} className="order">
      <div className="order-head">
        <strong>{number}</strong>
        <span className={`chip order-${state.tone}`}>{state.text}</span>
        {o.test && <span className="chip">{tr('orders.test')}</span>}
        <span className="muted">{dateTimeText(tr, o.orderedAt)}</span>
      </div>
      {o.items.length > 0 && (
        <ul className="order-items">
          {o.items.map((i, n) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of an order have no id
            <li key={n}>
              <ProductPhoto of={photos} item={i} small />
              <span>{orderItemText(tr, i)}</span>
            </li>
          ))}
        </ul>
      )}
      <Facts>
        {o.totalCents !== null && (
          <Fact label={tr('orders.total')}>{orderMoneyLabel(tr, o, o.totalCents)}</Fact>
        )}
        {orderFacts(tr, o).map((f) => (
          <Fact key={f.label} label={f.label}>
            {f.value}
          </Fact>
        ))}
      </Facts>
      {refund && <p>{refund}</p>}
      {whose && (
        <p>
          {o.contact ? (
            <a href={`/contacts/${o.contact.id}`} target="_blank" rel="noopener">
              {orderContactText(tr, o.contact)}
            </a>
          ) : (
            <span className={o.via === 'erased' ? 'sale-muted' : 'sale-alert'}>
              {tr(o.via === 'erased' ? 'privacy.erasedBuyer' : 'orders.noContact')}
            </span>
          )}
        </p>
      )}
      {(linked || buyer) && (
        <p className="sale-muted">{[buyer, linked].filter(Boolean).join(' · ')}</p>
      )}
      <div className="row-actions">
        {o.tracking?.url && (
          <a className="button" href={o.tracking.url} target="_blank" rel="noopener noreferrer">
            {tr('orders.track')}
          </a>
        )}
        {o.panelUrl && (
          <a
            className={next ? 'button primary' : 'button'}
            href={o.panelUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr('orders.openInStore')}
          </a>
        )}
        {o.dealId && whose && (
          <a className="button" href={`/sales/${o.dealId}`} target="_blank" rel="noopener">
            {tr('orders.deal')}
          </a>
        )}
        {o.via !== 'erased' && (
          <button type="button" onClick={() => setLinking(true)}>
            {o.contact ? tr('orders.changeContact') : tr('orders.chooseContact')}
          </button>
        )}
      </div>
      {linking && (
        <LinkDialog
          order={o}
          workspaceId={workspaceId}
          onClose={() => setLinking(false)}
          onLinked={() => {
            setLinking(false);
            onLinked();
          }}
        />
      )}
    </article>
  );
}

/** Another contact for an order (criterion 13). */
function LinkDialog({
  order,
  workspaceId,
  onClose,
  onLinked,
}: {
  order: StoreOrder;
  workspaceId: string;
  onClose: () => void;
  onLinked: () => void;
}) {
  const tr = useT();
  const [picked, setPicked] = useState<PickedContact | null>(order.contact);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buyer = buyerText(tr, { ...order, contact: null });

  async function link() {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/store-orders/${order.id}/contact`, {
        method: 'PUT',
        body: { contactId: picked.id },
      });
      onLinked();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404
          ? tr('orders.contactGone')
          : err instanceof ApiError && err.code === 'order_erased'
            ? tr('privacy.orderErased')
            : tr('common.somethingWentWrongTryAgain'),
      );
      setBusy(false);
    }
  }

  const title = tr('orders.contactOf', { n: String(order.number) });
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="primary"
            disabled={busy || !picked || picked.id === order.contact?.id}
            onClick={() => void link()}
          >
            {tr('orders.link')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      {buyer && <p className="muted">{buyer}</p>}
      <ContactPicker workspaceId={workspaceId} picked={picked} onPick={setPicked} />
      <ErrorLine error={error} />
    </Modal>
  );
}

/** One order while it is read. */
export function OrderBones() {
  return (
    <div className="order">
      <div className="order-head">
        <strong>
          <Bone w={90} />
        </strong>
        <Bone w={60} />
        <Bone w={96} />
      </div>
      <Bone w="55%" />
      <FactBones n={3} />
      <div className="row-actions">
        <Bone kind="button" w={120} />
      </div>
    </div>
  );
}
