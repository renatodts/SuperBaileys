'use client';

import { Bone, Bones, Skeleton, useToast } from '@superbaileys/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { dateTimeText } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import { nextStep, orderOf, type Step, type StepAction } from '../../../lib/next-step';
import {
  type DealSale,
  type SaleOrder,
  saleErrorText,
  saleLines,
  saleOrder,
  winWarnings,
} from '../../../lib/sale';
import type { DealDetail } from '../../../lib/sales';
import type { StoreCatalog } from '../../../lib/store';
import { randomId } from '../../chat-presence';
import { useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { FieldBones } from '../../skeletons';
import { CopyButton, Modal } from '../../ui';
import { StageOptions } from '../funnels';
import { OrderList, type Orders, useOrders } from '../orders';
import { readCatalog } from './products';

// The next step of a deal (85-deal-page S2) with its sale in the store (70-store-sale-link S4): its
// state, the purchase link and what to check before closing it. The link is only in this answer and
// never leaves the page but by a click.

/** How long closing waits for the store (criterion 20). */
const CHECK_MS = 5000;

/** Clicks this close to the last message sent are the same click (criterion 24). */
const SAME_MS = 3000;

/**
 * The last message with each link, by deal and conversation: the same id until it is sent, and for a
 * moment after, so that neither a lost answer nor the second click of a double one sends another
 * (70-store-sale-link criterion 24). Outside the box, which goes away and comes back beside a
 * conversation (88-chat-sales-panel criterion 13).
 */
const lastSent = new Map<
  string,
  {
    id: string;
    link: string | null;
    sentAt: number | null;
    /** The send the sale told of before this one: another since then means that this one left. */
    before: string | null;
  }
>();

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? saleErrorText(tr, err.code, err.body) : saleErrorText(tr, undefined);

interface SaleRead {
  sale: DealSale | null;
  failed: boolean;
  /** Why the store could not be read when the page opened. */
  unread: string | null;
  /** The order that speaks for it, and how it is (111-deal-actions). */
  orders: Orders;
  order: SaleOrder | null;
  step: Step;
  /** Not known yet: a button now would change its meaning when it is (111-deal-actions criterion 3). */
  reading: boolean;
}

/**
 * The sale of the deal, read again with it; the store itself is asked once (criterion 21). Beside a
 * conversation, who the link goes to is said of that one.
 */
export function useSale(
  deal: DealDetail,
  version: number,
  reload: () => void,
  conversationId?: string,
): SaleRead {
  const tr = useT();
  const [sale, setSale] = useState<DealSale | null>(null);
  const [failed, setFailed] = useState(false);
  const [unread, setUnread] = useState<{ reason: string; of: string | null } | null>(null);
  const turn = useRef(0);
  const asked = useRef(false);
  const has = deal.products.hasSale;
  const beside = useMemo(() => {
    const body: Record<string, string> = conversationId ? { conversationId } : {};
    return body;
  }, [conversationId]);

  const ask = useCallback(
    async (of: string | null) => {
      const mine = ++turn.current;
      try {
        const r = await api<{ sale: DealSale | null }>(`/deals/${deal.id}/sale/refresh`, {
          method: 'POST',
          body: beside,
        });
        if (mine === turn.current) {
          setSale(r.sale);
          setFailed(false);
        }
        // the store's sum may have changed the deal's value
        reload();
      } catch (err) {
        // it took the turn of the first read: with no sale on screen, that is what failed
        if (mine === turn.current) setFailed(true);
        setUnread({ reason: errorOf(tr, err), of });
      }
    },
    [deal.id, beside, reload, tr],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: version reads again after each change
  useEffect(() => {
    if (!has) {
      turn.current++;
      setSale(null);
      return;
    }
    const mine = ++turn.current;
    api<{ sale: DealSale | null }>(`/deals/${deal.id}/sale?${new URLSearchParams(beside)}`)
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
  }, [has, deal.id, version, beside, ask]);

  // 71-store-orders criterion 21: its order changed, so the store has news of the sale
  useRealtime((e) => {
    const ours = e.dealId === deal.id || (!e.dealId && !e.contactId);
    if (e.kind === 'order' && ours && has) void ask(sale?.answeredAt ?? null);
  });

  // an answer that came after it says more than the failure
  const still = unread !== null && unread.of === sale?.answeredAt;
  // one read before the deal was opened again or lost: only a won deal has a won sale
  const now = deal.status !== 'won' && sale?.won ? null : sale;
  const orders = useOrders(has ? { dealId: deal.id } : null);
  const order = orderOf(now, orders.page?.items ?? []);
  const ordersLeft = now?.state === 'ordered' && !orders.page;
  return {
    sale: now,
    failed,
    unread: still ? unread.reason : null,
    orders,
    order: saleOrder(now, order),
    step: nextStep(tr, deal, now, order),
    reading: has && ((!now && !failed) || (ordersLeft && !orders.failed)),
  };
}

/** What the deal page does for the box; without it, the box only has what is of the sale. */
export interface StepPage {
  busy: boolean;
  /** Being checked with the store before it closes. */
  checking: boolean;
  onStage: (stageId: string) => void;
  onClose: () => void;
  onLose: () => void;
  onReopen: () => void;
  onProducts: () => void;
}

const NEW_TAB = { target: '_blank', rel: 'noopener' };

/** How long after a click the focus of a button that went away comes to the box (criterion 7). */
const FOCUS_MS = 10_000;

/** The one next step of the deal, with what the store says of its sale (85-deal-page S2). */
export function NextStep({
  deal,
  read,
  reload,
  page,
  newTab: apart = !page,
  conversationId,
}: {
  deal: DealDetail;
  read: SaleRead;
  reload: () => void;
  page?: StepPage;
  /** Its links open a new tab, so that what is around the box stays. */
  newTab?: boolean;
  /** The conversation on screen, which the link is sent to. */
  conversationId?: string;
}) {
  const tr = useT();
  const { sale, failed, unread, orders, step } = read;
  const { products } = deal;
  const setError = useToast('error');
  const [busy, setBusy] = useState<'send' | 'renew' | 'retry' | null>(null);
  const box = useRef<HTMLElement | null>(null);
  const acted = useRef(0);

  // no dependencies: whatever took the button away, the focus must not be lost with it
  useEffect(() => {
    if (Date.now() - acted.current > FOCUS_MS || document.activeElement !== document.body) return;
    acted.current = 0;
    box.current?.focus({ preventScroll: true });
  });

  // 70-store-sale-link criterion 9: won before the sending was on
  const before =
    !products.hasSale && deal.status === 'won' && products.sending && products.items.length > 0;
  if (!page && !products.hasSale && !before) return null;

  async function act(what: 'send' | 'renew' | 'retry', body: object = {}): Promise<boolean> {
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

  async function send() {
    const link = sale?.link ?? null;
    const told = sale?.sent?.at ?? null;
    const key = `${deal.id} ${conversationId ?? ''}`;
    const last = lastSent.get(key);
    const again =
      last?.link === link &&
      (last.sentAt === null ? last.before === told : Date.now() - last.sentAt < SAME_MS);
    const now = again ? last : { id: randomId(), link, sentAt: null, before: told };
    lastSent.set(key, now);
    const body = { clientMessageId: now.id, ...(conversationId ? { conversationId } : {}) };
    if (await act('send', body)) now.sentAt ??= Date.now();
  }

  const waiting = busy !== null || !!page?.busy || !!page?.checking;
  const button = (action: StepAction, label: string, run: () => void) => (
    // not `disabled`: the one pressed keeps the focus
    <button
      key={action}
      type="button"
      className={action === step.primary ? 'primary' : undefined}
      aria-disabled={waiting || undefined}
      onClick={() => {
        if (waiting) return;
        acted.current = Date.now();
        run();
      }}
    >
      {label}
    </button>
  );
  const link = (action: StepAction, label: string, href: string) => (
    <a
      key={action}
      className={action === step.primary ? 'button primary' : 'button'}
      href={href}
      {...(apart ? NEW_TAB : {})}
    >
      {label}
    </a>
  );
  const actions: Record<Exclude<StepAction, 'order'>, () => ReactNode> = {
    close: () =>
      page && button('close', tr(page.checking ? 'sale.checking' : step.close), page.onClose),
    lose: () => page && button('lose', tr('sales.markAsLost'), page.onLose),
    reopen: () => page && button('reopen', tr('sales.reopen'), page.onReopen),
    products: () =>
      page
        ? button('products', tr('dealPage.editProducts'), page.onProducts)
        : link('products', tr('dealPage.editProducts'), `/sales/${deal.id}`),
    contact: () => link('contact', tr('dealPage.openContact'), `/contacts/${deal.contact.id}`),
    store: () =>
      link(
        'store',
        tr('dealPage.openStorePage'),
        `/settings/sales?tab=store&workspace=${deal.workspace.id}`,
      ),
    send: () => {
      const label = sale?.sent && !sale.sent.old ? 'dealPage.sendAgain' : 'sale.sendLink';
      return button('send', tr(busy === 'send' ? 'sale.sendingLink' : label), () => void send());
    },
    renew: () => button('renew', tr('sale.renew'), () => void act('renew')),
    retry: () => button('retry', tr('sale.tryAgain'), () => void act('retry')),
    copy: () => (
      <CopyButton
        key="copy"
        value={sale?.link ?? ''}
        label={tr('sale.copy')}
        className={step.primary === 'copy' ? 'primary' : undefined}
        waiting={waiting}
        failed={tr('sale.copyFailed')}
      />
    ),
  };
  const name = sale?.to.name ?? sale?.to.phone;

  return (
    <section
      ref={box}
      tabIndex={-1}
      // back from a dialog opened here, however long it took
      onFocus={() => {
        acted.current = Date.now();
      }}
      aria-label={tr('dealPage.nextStep')}
      className={`next-step${step.alert ? ' next-step-alert' : ''}${deal.status === 'lost' ? ' next-step-lost' : ''}`}
    >
      {read.reading ? (
        <SaleSkeleton />
      ) : (
        <>
          {step.progress && (
            <ol className="sale-way" aria-label={tr('dealPage.way')}>
              {step.progress.map((p) => (
                <li key={p.label} className={p.done ? 'done' : undefined}>
                  {p.label}
                  <span className="sr">
                    {' '}
                    {tr(p.done ? 'dealPage.wayDone' : 'dealPage.wayMissing')}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <div role="status">
            <h2>{step.title}</h2>
            {!sale && deal.closedAt && (
              <p className="muted">
                {tr(deal.status === 'won' ? 'dealPage.wonAt' : 'dealPage.lostAt', {
                  date: dateTimeText(tr, deal.closedAt),
                })}
              </p>
            )}
            {deal.status === 'lost' && deal.lostReason && (
              <p>{tr('dealPage.lostBecause', { reason: deal.lostReason })}</p>
            )}
            {before && <p className="muted">{tr('sale.notSentBefore')}</p>}
            {sale &&
              saleLines(tr, sale, deal, read.order).map((l) => (
                <p key={l.key} className={l.tone && `sale-${l.tone}`}>
                  {l.text}
                </p>
              ))}
          </div>
        </>
      )}
      {failed && !sale && products.hasSale && <p className="error">{tr('sale.couldntLoad')}</p>}
      {unread && sale?.status === 'settled' && (
        <p className="sale-muted">{tr('sale.couldntRefresh', { reason: unread })}</p>
      )}
      {sale?.link && (
        <label className="sale-link">
          {tr('sale.link')}
          <input readOnly value={sale.link} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {deal.status === 'open' && page && (
        <label className="step-stage">
          {tr('sales.stage')}
          <select
            value={deal.stage.id}
            disabled={page.busy}
            onChange={(e) => page.onStage(e.target.value)}
          >
            <StageOptions funnels={deal.pipelines} current={deal.stage} />
          </select>
        </label>
      )}
      {!read.reading && step.actions.length > 0 && (
        <div className="row-actions step-actions">
          {step.actions.map((a) => a !== 'order' && actions[a]())}
          {step.actions.includes('send') && name && (
            <span className="muted">{tr('sale.sendTo', { name })}</span>
          )}
        </div>
      )}
      {sale?.link && sale.to.noWhatsapp && <p className="sale-muted">{tr('sale.noWhatsapp')}</p>}
      {sale?.link && !sale.to.noWhatsapp && !sale.to.conversationId && (
        <p className="sale-muted">{tr('sale.noConversation')}</p>
      )}
      {sale?.link && !sale.to.noWhatsapp && sale.to.conversationId && sale.to.heldBy !== null && (
        <p className="sale-muted">
          {tr('dealPage.heldBy', { name: sale.to.heldBy || tr('dealPage.someone') })}
        </p>
      )}
      {sale?.sent && (
        <p className="sale-muted">
          {tr(sale.sent.store ? 'storeSales.linkSentBy' : 'sale.sentBy', {
            who: sale.sent.by,
            time: dateTimeText(tr, sale.sent.at),
          })}{' '}
          {sale.sent.conversationId && sale.sent.conversationId !== conversationId && (
            <a href={`/?c=${sale.sent.conversationId}`} {...(apart ? NEW_TAB : {})}>
              {tr('sale.openConversation')}
            </a>
          )}
        </p>
      )}
      {sale?.asked.created && (
        <p className="sale-muted">{tr('storeSales.askedBy', { name: sale.asked.created })}</p>
      )}
      {/* the reason of the loss may say it already */}
      {sale?.asked.lost && !deal.lostReason?.includes(sale.asked.lost) && (
        <p className="sale-muted">{tr('storeSales.lostBy', { name: sale.asked.lost })}</p>
      )}
      {(orders.failed || (orders.page && orders.page.items.length > 0)) && (
        <OrderList
          orders={orders}
          workspaceId={deal.workspace.id}
          empty=""
          next={step.primary === 'order'}
        />
      )}
    </section>
  );
}

/** The step of a sale being read: its way, its title and its link. */
export function SaleSkeleton() {
  return (
    <Skeleton>
      <ol className="sale-way">
        <Bones n={4}>
          {() => (
            <li>
              <Bone w="60%" />
            </li>
          )}
        </Bones>
      </ol>
      <h2>
        <Bone w={150} />
      </h2>
      <p>
        <Bone w="45%" />
      </p>
      <div className="sale-link">
        <FieldBones n={1} />
      </div>
      <div className="row-actions step-actions">
        <Bone kind="button" w={120} />
      </div>
      <p>
        <Bone w="55%" />
      </p>
    </Skeleton>
  );
}

// ------------------------------------------------------------------ before closing (criterion 20)

/** What to say before closing the sale; empty when there is nothing to say. */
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

/** Notes and a choice: before closing with differences, and before reopening a sale. */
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
