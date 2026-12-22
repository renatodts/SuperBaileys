'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import { type DealSale, saleErrorText, saleLines, winWarnings } from '../../../lib/sale';
import type { DealDetail } from '../../../lib/sales';
import type { StoreCatalog } from '../../../lib/store';
import { randomId } from '../../chat-presence';
import { useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { ErrorLine, Modal } from '../../ui';
import { OrderList, useOrders } from '../orders';
import { readCatalog } from './products';

// A won deal in the store (70-store-sale-link S4): its state, the purchase link and what to check
// before winning. The link is only in this answer and never leaves the page but by a click.

/** How long "Won" waits for the store (criterion 20). */
const CHECK_MS = 5000;

/** Clicks this close to the last message sent are the same click (criterion 24). */
const SAME_MS = 3000;

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? saleErrorText(tr, err.code, err.body) : saleErrorText(tr, undefined);

interface SaleRead {
  sale: DealSale | null;
  failed: boolean;
  /** Why the store could not be read when the page opened. */
  unread: string | null;
}

/** The sale of the deal, read again with it; the store itself is asked once (criterion 21). */
export function useSale(deal: DealDetail, version: number, reload: () => void): SaleRead {
  const tr = useT();
  const [sale, setSale] = useState<DealSale | null>(null);
  const [failed, setFailed] = useState(false);
  const [unread, setUnread] = useState<{ reason: string; of: string | null } | null>(null);
  const turn = useRef(0);
  const asked = useRef(false);
  const has = deal.products.hasSale;

  const ask = useCallback(
    async (of: string | null) => {
      const mine = ++turn.current;
      try {
        const r = await api<{ sale: DealSale | null }>(`/deals/${deal.id}/sale/refresh`, {
          method: 'POST',
          body: {},
        });
        if (mine === turn.current) setSale(r.sale);
        // the store's sum may have changed the deal's value
        reload();
      } catch (err) {
        setUnread({ reason: errorOf(tr, err), of });
      }
    },
    [deal.id, reload, tr],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: version reads again after each change
  useEffect(() => {
    if (!has) {
      turn.current++;
      setSale(null);
      return;
    }
    const mine = ++turn.current;
    api<{ sale: DealSale | null }>(`/deals/${deal.id}/sale`)
      .then((r) => {
        if (mine !== turn.current) return;
        setSale(r.sale);
        setFailed(false);
        if (asked.current) return;
        asked.current = true;
        if (r.sale?.can.refresh) void ask(r.sale.answeredAt);
      })
      .catch(() => {
        if (mine === turn.current) setFailed(true);
      });
  }, [has, deal.id, version, ask]);

  // 71-store-orders criterion 21: its order changed, so the store has news of the sale
  useRealtime((e) => {
    const ours = e.dealId === deal.id || (!e.dealId && !e.contactId);
    if (e.kind === 'order' && ours && has) void ask(sale?.answeredAt ?? null);
  });

  // an answer that came after it says more than the failure
  const still = unread !== null && unread.of === sale?.answeredAt;
  return { sale, failed, unread: still ? unread.reason : null };
}

export function SaleSection({
  deal,
  read,
  reload,
}: {
  deal: DealDetail;
  read: SaleRead;
  reload: () => void;
}) {
  const tr = useT();
  const { sale, failed, unread } = read;
  const { products } = deal;
  const orders = useOrders(products.hasSale ? { dealId: deal.id } : null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'send' | 'renew' | 'retry' | null>(null);

  // criterion 9: won before the sending was on
  const before =
    !products.hasSale && deal.status === 'won' && products.sending && products.items.length > 0;
  if (!products.hasSale && !before) return null;

  async function act(what: 'send' | 'renew' | 'retry', body: object = {}): Promise<boolean> {
    if (busy) return false;
    setBusy(what);
    setError(null);
    let done = false;
    try {
      await api(`/deals/${deal.id}/sale/${what}`, { method: 'POST', body });
      done = true;
    } catch (err) {
      setError(errorOf(tr, err));
    }
    setBusy(null);
    reload();
    return done;
  }

  return (
    <section aria-label={tr('sale.section')} className="deal-sale">
      <h2>{tr('sale.section')}</h2>
      {before && <p className="muted">{tr('sale.notSentBefore')}</p>}
      {!before && !sale && (
        <p className={failed ? 'error' : 'muted'} aria-busy={!failed || undefined}>
          {failed ? tr('sale.couldntLoad') : tr('common.loading')}
        </p>
      )}
      {sale && (
        <>
          {sale.asked.created && (
            <p className="sale-muted">{tr('storeSales.askedBy', { name: sale.asked.created })}</p>
          )}
          {sale.asked.lost && (
            <p className="sale-muted">{tr('storeSales.lostBy', { name: sale.asked.lost })}</p>
          )}
          <div role="status">
            {saleLines(tr, sale, products.items).map((l) => (
              <p key={l.key} className={l.tone && `sale-${l.tone}`}>
                {l.text}
              </p>
            ))}
          </div>
          {unread && sale.status === 'settled' && (
            <p className="sale-muted">{tr('sale.couldntRefresh', { reason: unread })}</p>
          )}
          {sale.link && (
            <PurchaseLink
              sale={sale}
              link={sale.link}
              sending={busy === 'send'}
              disabled={busy !== null}
              send={(clientMessageId) => act('send', { clientMessageId })}
            />
          )}
          {(sale.can.renew || sale.can.retry) && (
            <div className="row-actions">
              {sale.can.renew && (
                <button type="button" disabled={busy !== null} onClick={() => void act('renew')}>
                  {tr('sale.renew')}
                </button>
              )}
              {sale.can.retry && (
                <button type="button" disabled={busy !== null} onClick={() => void act('retry')}>
                  {tr('sale.tryAgain')}
                </button>
              )}
            </div>
          )}
          {sale.sent && (
            <p className="sale-muted">
              {tr(sale.sent.store ? 'storeSales.linkSentBy' : 'sale.sentBy', {
                who: sale.sent.by,
                time: dateTimeText(tr, sale.sent.at),
              })}{' '}
              {sale.sent.conversationId && (
                <a href={`/?c=${sale.sent.conversationId}`}>{tr('sale.openConversation')}</a>
              )}
            </p>
          )}
        </>
      )}
      {(orders.failed || (orders.page && orders.page.items.length > 0)) && (
        <OrderList orders={orders} companyId={deal.company.id} empty="" />
      )}
      <ErrorLine error={error} />
    </section>
  );
}

/** The link, to copy or to send in one click (criteria 23, 24). */
function PurchaseLink({
  sale,
  link,
  sending,
  disabled,
  send,
}: {
  sale: DealSale;
  link: string;
  sending: boolean;
  disabled: boolean;
  send: (clientMessageId: string) => Promise<boolean>;
}) {
  const tr = useT();
  const [copied, setCopied] = useState<string | null>(null);
  // the same id until it is sent, and for a moment after: neither a lost answer nor the second
  // click of a double one sends another message
  const message = useRef<{ id: string; sentAt: number | null } | null>(null);
  const name = sale.to.name ?? sale.to.phone;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(tr('sale.copied'));
    } catch {
      setCopied(tr('sale.copyFailed'));
    }
  }

  return (
    <>
      <label className="sale-link">
        {tr('sale.link')}
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
      </label>
      <div className="row-actions">
        {sale.to.conversationId && (
          <button
            type="button"
            className="primary"
            disabled={disabled}
            onClick={async () => {
              const last = message.current;
              const again = last && (last.sentAt === null || Date.now() - last.sentAt < SAME_MS);
              const now = again ? last : { id: randomId(), sentAt: null };
              message.current = now;
              if (await send(now.id)) now.sentAt ??= Date.now();
            }}
          >
            {sending ? tr('sale.sendingLink') : tr('sale.sendLink')}
          </button>
        )}
        <button type="button" onClick={() => void copy()}>
          {tr('sale.copy')}
        </button>
        {sale.to.conversationId && name && (
          <span className="muted">{tr('sale.sendTo', { name })}</span>
        )}
        <span className="muted" role="status">
          {copied}
        </span>
      </div>
      {!sale.to.conversationId && <p className="sale-muted">{tr('sale.noConversation')}</p>}
    </>
  );
}

// ------------------------------------------------------------------ before winning (criterion 20)

/** What to say before winning the deal; empty when there is nothing to say. */
export async function checkBeforeWinning(tr: Translate, deal: DealDetail): Promise<string[]> {
  const { items, sending } = deal.products;
  if (!sending || items.length === 0) return [];
  let catalog: StoreCatalog | null = null;
  let unread: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ApiError(503, 'store_unavailable', { code: 'timeout' })),
      CHECK_MS,
    );
  });
  try {
    catalog = await Promise.race([readCatalog(deal.id), late]);
  } catch (err) {
    unread = errorOf(tr, err);
  } finally {
    clearTimeout(timer);
  }
  return winWarnings(tr, deal.products, catalog, unread);
}

/** Notes and a choice: before winning with differences, and before reopening a sale. */
export function NotesDialog({
  title,
  notes,
  confirm,
  cancel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  notes: string[];
  confirm: string;
  cancel: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={danger ? 'danger' : 'primary'}
            disabled={busy}
            onClick={onConfirm}
          >
            {confirm}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            {cancel}
          </button>
        </>
      }
    >
      <ul className="sale-notes">
        {notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </Modal>
  );
}
