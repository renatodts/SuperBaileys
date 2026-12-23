'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { dateTimeText } from '../../lib/dates';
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
import { moneyLabel } from '../../lib/sales';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { ErrorLine, Modal } from '../ui';
import { ContactPicker } from './contact-picker';
import { MoreDeals, useMoreFocus } from './deals';

// The store's orders (71-store-orders S3), in the conversation, on the contact, on the deal and on the
// company's page.

export type OrdersOf =
  { contactId: string } | { dealId: string } | { companyId: string; unlinked: boolean };

/** Several events of one change, or an import of contacts, make one read. */
const SETTLE_MS = 200;
const RETRY_MS = 3000;

/**
 * Orders, 20 at a time, that keep up by themselves (criterion 22): each read fetches pages 1..n, and
 * an answer to an older request never replaces a newer one. Null: nothing to read.
 */
export function useOrders(of: OrdersOf | null) {
  const query = of && new URLSearchParams(queryOf(of)).toString();
  // with what it answers: the orders of another contact or company are never shown as these
  const [read, setRead] = useState<{ query: string; page: OrderPage | null } | null>(null);
  const page = read && read.query === query ? read.page : null;
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const wanted = useRef(1);
  const latest = useRef(0);

  const load = useCallback(
    async (n: number) => {
      if (!query) return;
      const ticket = ++latest.current;
      wanted.current = n;
      try {
        const got = await Promise.all(
          Array.from({ length: n }, (_, i) =>
            api<OrderPage>(`/store-orders?${query}&page=${i + 1}`),
          ),
        );
        if (ticket !== latest.current) return;
        setRead({ query, page: mergeOrderPages(got) });
        setFailed(false);
      } catch {
        if (ticket === latest.current) setFailed(true);
      }
    },
    [query],
  );
  const reload = useCallback(() => load(wanted.current), [load]);

  useEffect(() => {
    latest.current++;
    setRead(null);
    setFailed(false);
    void load(1);
  }, [load]);

  // where nothing says that they could not be read, one more try
  const retried = useRef<typeof load | null>(null);
  useEffect(() => {
    if (!failed || page || retried.current === load) return;
    retried.current = load;
    const t = setTimeout(() => void load(1), RETRY_MS);
    return () => clearTimeout(t);
  }, [failed, page, load]);

  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useRef(reload);
  now.current = reload;
  useEffect(() => () => clearTimeout(later.current), []);
  useRealtime(
    (e) => {
      if (!of || (e.kind !== 'order' && e.kind !== 'contact')) return;
      if ('companyId' in of && e.companyId !== of.companyId) return;
      if ('contactId' in of && e.contactId && e.contactId !== of.contactId) return;
      // one that names nobody is of many orders at once (73-store-check criterion 8)
      const many = !e.dealId && !e.contactId;
      if ('dealId' in of && e.kind === 'order' && !many && e.dealId !== of.dealId) return;
      clearTimeout(later.current);
      later.current = setTimeout(() => void now.current(), SETTLE_MS);
    },
    () => void reload(),
  );

  async function more() {
    setLoadingMore(true);
    await load(wanted.current + 1);
    setLoadingMore(false);
  }

  return { page, failed, loadingMore, reload, more };
}

const queryOf = (of: OrdersOf): Record<string, string> =>
  'companyId' in of
    ? { companyId: of.companyId, ...(of.unlinked ? { unlinked: '1' } : {}) }
    : { ...of };

export type Orders = ReturnType<typeof useOrders>;

/** The list with its loading, failure and "Load more". `whose` also names each order's contact. */
export function OrderList({
  orders,
  companyId,
  whose = false,
  newTab = false,
  empty,
}: {
  orders: Orders;
  companyId: string;
  whose?: boolean;
  /** From the conversation, where the draft must stay. */
  newTab?: boolean;
  empty: string;
}) {
  const tr = useT();
  const { page, failed, loadingMore, reload, more } = orders;
  const [linking, setLinking] = useState<StoreOrder | null>(null);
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
        <p className="muted" aria-busy="true">
          {tr('common.loading')}
        </p>
      )}
      {page && page.items.length === 0 && <p className="empty">{empty}</p>}
      {page && page.items.length > 0 && (
        <ul className="order-list" ref={listRef}>
          {page.items.map((o) => (
            <li key={o.id}>
              <OrderCard order={o} whose={whose} newTab={newTab} onLink={() => setLinking(o)} />
            </li>
          ))}
        </ul>
      )}
      {page && hasMoreOrders(page) && (
        <MoreDeals busy={loadingMore} onMore={more} mark={markMore} />
      )}
      {linking && (
        <LinkDialog
          order={linking}
          companyId={companyId}
          onClose={() => setLinking(null)}
          onLinked={() => {
            setLinking(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function OrderCard({
  order: o,
  whose,
  newTab,
  onLink,
}: {
  order: StoreOrder;
  whose: boolean;
  newTab: boolean;
  onLink: () => void;
}) {
  const tr = useT();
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
            <li key={n}>{orderItemText(tr, i)}</li>
          ))}
        </ul>
      )}
      <dl className="order-facts">
        {o.totalCents !== null && (
          <div>
            <dt>{tr('orders.total')}</dt>
            <dd>{moneyLabel(tr, o.totalCents)}</dd>
          </div>
        )}
        {orderFacts(tr, o).map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {refund && <p>{refund}</p>}
      {whose && (
        <p>
          {o.contact ? (
            <a href={`/contacts/${o.contact.id}`}>{orderContactText(tr, o.contact)}</a>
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
          <a className="button" href={o.panelUrl} target="_blank" rel="noopener noreferrer">
            {tr('orders.openInStore')}
          </a>
        )}
        {o.dealId && whose && (
          <a className="button" href={`/sales/${o.dealId}`} {...(newTab ? NEW_TAB : {})}>
            {tr('orders.deal')}
          </a>
        )}
        {o.via !== 'erased' && (
          <button type="button" onClick={onLink}>
            {o.contact ? tr('orders.changeContact') : tr('orders.chooseContact')}
          </button>
        )}
      </div>
    </article>
  );
}

const NEW_TAB = { target: '_blank', rel: 'noopener' };

/** Another contact for an order (criterion 13). */
function LinkDialog({
  order,
  companyId,
  onClose,
  onLinked,
}: {
  order: StoreOrder;
  companyId: string;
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
      <ContactPicker companyId={companyId} picked={picked} onPick={setPicked} />
      <ErrorLine error={error} />
    </Modal>
  );
}
