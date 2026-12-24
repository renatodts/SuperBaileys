'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { type ReactNode, type RefObject, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  type ClosedSale,
  type ClosedSales,
  closedSaleState,
  hasMoreSales,
  mergeSales,
} from '../../lib/chat-panel';
import { dateText } from '../../lib/dates';
import type { DealDrafts, SalesView } from '../../lib/deal-drafts';
import { moneyLabel, orderMoneyLabel } from '../../lib/money';
import type { PickedContact } from '../../lib/new-deal';
import { type DealItem, funnelHref, stageLabel } from '../../lib/sales';
import { useT } from '../i18n';
import { DealBody, DealNotice, useDeal } from '../sales/[id]/deal';
import { CloseDate, MoreDeals, useContactDeals, useMoreFocus } from '../sales/deals';
import { useFunnels } from '../sales/funnels';
import { NewDealForm } from '../sales/new-deal';
import { OrderCard } from '../sales/orders';
import { usePages } from '../sales/pages';
import { EmptyState } from '../ui';
import { Icon } from '../visual';

/** What the contact bought, and how much is going on; read with the conversation, for its button. */
export function useClosedSales(contactId: string | undefined) {
  const listed = useRef(new Set<string>());
  const { pages, ...rest } = usePages<ClosedSales>(
    contactId ? `/contacts/${contactId}/sales` : null,
    (e) => {
      if (e.kind === 'contact') return e.contactId === contactId;
      if (e.kind !== 'deal' && e.kind !== 'order') return false;
      // the order that speaks for a deal here may be of another contact
      if (e.dealId && listed.current.has(e.dealId)) return true;
      return e.contactId ? e.contactId === contactId : !e.dealId;
    },
  );
  const list = pages && mergeSales(pages);
  listed.current = new Set(list?.items.flatMap((i) => (i.kind === 'deal' ? i.id : [])));
  return { list, ...rest };
}

/** The Sales tab (criteria 9 to 13): the list, a new deal, a deal or an order, one at a time. */
export function SalesTab({
  drafts,
  conversationId,
  contact,
  workspaceId,
  userId,
  closed,
}: {
  drafts: DealDrafts;
  conversationId: string;
  contact: PickedContact;
  workspaceId: string;
  userId: string;
  closed: ReturnType<typeof useClosedSales>;
}) {
  const tr = useT();
  const read = () => drafts.get(conversationId);
  const { view, saved } = useSyncExternalStore(drafts.subscribe, read, read);
  const show = (v: SalesView) => drafts.show(conversationId, v);
  const back = () => show({ at: 'list' });
  const open = useContactDeals(contact.id, 'open');
  const box = useRef<HTMLDivElement | null>(null);
  useViewFocus(box, view);

  // an order is shown as it is now: one that left the list, to its deal or to a page not read, is not
  const order =
    view.at === 'order'
      ? closed.list?.items.find((i) => i.kind === 'order' && i.id === view.order.id)?.order
      : null;
  const gone = view.at === 'order' && !!closed.list && !order;
  useEffect(() => {
    if (gone) drafts.show(conversationId, { at: 'list' });
  }, [gone, drafts, conversationId]);

  // a deal made here is in the lists even when nobody tells
  const seen = useRef(saved);
  const reload = () => {
    void open.reload();
    void closed.reload();
  };
  useEffect(() => {
    if (seen.current === saved) return;
    seen.current = saved;
    reload();
  });

  return (
    <div ref={box} className="panel-sales">
      {view.at === 'list' && (
        <SalesLists
          contact={contact}
          workspaceId={workspaceId}
          open={open}
          closed={closed}
          show={show}
        />
      )}
      {view.at === 'form' && (
        <NewDealForm
          drafts={drafts}
          draftKey={conversationId}
          workspaceId={workspaceId}
          userId={userId}
          contact={contact}
          conversationId={conversationId}
          onClose={() => drafts.discard(conversationId)}
          frame={({ body, footer, leave }) => (
            <>
              <Top title={tr('sales.newDeal')} onBack={leave} />
              {body}
              <div className="panel-foot">{footer}</div>
            </>
          )}
        />
      )}
      {view.at === 'deal' && (
        <>
          <Top title={tr('newDeal.deal')} onBack={back} />
          <PanelDeal key={view.id} view={view} conversationId={conversationId} />
        </>
      )}
      {view.at === 'order' && (
        <>
          <Top title={tr('chatPanel.sitePurchase')} onBack={back} />
          <OrderCard
            order={order ?? view.order}
            workspaceId={workspaceId}
            onLinked={() => {
              back();
              void closed.reload();
            }}
          />
        </>
      )}
    </div>
  );
}

const rowOf = (v: SalesView) =>
  v.at === 'deal' ? v.id : v.at === 'order' ? v.order.id : v.at === 'form' ? 'new' : null;

/** What opens takes the focus, and going back returns it to its row; never from outside the panel. */
function useViewFocus(box: RefObject<HTMLElement | null>, view: SalesView) {
  const before = useRef(view);
  useEffect(() => {
    const from = before.current;
    before.current = view;
    if (from.at === view.at && rowOf(from) === rowOf(view)) return;
    const at = document.activeElement;
    const panel = box.current?.closest('aside');
    if (at && at !== document.body && !panel?.contains(at)) return;
    const row = view.at === 'list' ? `[data-row="${rowOf(from)}"]` : '.panel-top h2';
    const to = box.current?.querySelector<HTMLElement>(row);
    (to ?? box.current?.querySelector<HTMLElement>('[data-row="new"]'))?.focus();
  }, [box, view]);
}

function Top({ title, onBack }: { title: string; onBack: () => void }) {
  const tr = useT();
  return (
    <div className="panel-top">
      <button type="button" className="icon-button" onClick={onBack}>
        <Icon name="back" size={18} />
        <span className="sr">{tr('chatPanel.back')}</span>
      </button>
      <h2 tabIndex={-1}>{title}</h2>
    </div>
  );
}

function PanelDeal({
  view,
  conversationId,
}: {
  view: Extract<SalesView, { at: 'deal' }>;
  conversationId: string;
}) {
  const tr = useT();
  const read = useDeal(view.id);
  const { deal } = read;
  return (
    <>
      {view.existed && <p role="status">{tr('newDeal.existed')}</p>}
      {view.existed && view.won && deal?.status === 'open' && (
        <p className="product-mark">{tr('newDeal.notClosed')}</p>
      )}
      <DealNotice read={read} />
      {deal && (
        <DealBody
          deal={deal}
          version={read.version}
          conversationId={conversationId}
          reload={read.reload}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ the list

function SalesLists({
  contact,
  workspaceId,
  open,
  closed,
  show,
}: {
  contact: PickedContact;
  workspaceId: string;
  open: ReturnType<typeof useContactDeals>;
  closed: ReturnType<typeof useClosedSales>;
  show: (v: SalesView) => void;
}) {
  const tr = useT();
  const several = (useFunnels(workspaceId).funnels?.length ?? 0) > 1;
  const openList = useRef<HTMLUListElement | null>(null);
  const closedList = useRef<HTMLUListElement | null>(null);
  const { list } = closed;
  const markOpen = useMoreFocus(openList, open.deals?.length ?? 0);
  const markClosed = useMoreFocus(closedList, list?.items.length ?? 0);
  const failed = open.failed || closed.failed;
  const nothing = open.deals?.length === 0 && list?.items.length === 0;
  return (
    <>
      <button type="button" className="primary" data-row="new" onClick={() => show({ at: 'form' })}>
        <Icon name="plus" size={16} /> {tr('sales.newDeal')}
      </button>
      {failed && (
        <p className="error" role="alert">
          {tr('chatPanel.couldntLoad')}{' '}
          <button
            type="button"
            onClick={() => {
              void open.reload();
              void closed.reload();
            }}
          >
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {nothing && <EmptyState icon="sales" title={tr('chatPanel.nothing')} />}
      {!open.deals && !open.failed && <SaleRowsSkeleton />}
      {open.deals && open.deals.length > 0 && (
        <section aria-label={tr('sales.open')}>
          <h3>{tr('sales.open')}</h3>
          <ul className="sale-rows" ref={openList}>
            {open.deals.map((d) => (
              <OpenRow key={d.id} deal={d} several={several} show={show} />
            ))}
          </ul>
          {open.hasMore && <MoreDeals busy={open.loadingMore} onMore={open.more} mark={markOpen} />}
        </section>
      )}
      {!list && !closed.failed && <SaleRowsSkeleton />}
      {list && list.items.length > 0 && (
        <section aria-label={tr('chatPanel.history')}>
          <h3>{tr('chatPanel.history')}</h3>
          <ul className="sale-rows" ref={closedList}>
            {list.items.map((s) => (
              <ClosedRow key={s.id} sale={s} show={show} />
            ))}
          </ul>
          {hasMoreSales(list) && (
            <MoreDeals busy={closed.loadingMore} onMore={closed.more} mark={markClosed} />
          )}
        </section>
      )}
      <a
        className="panel-all"
        // in the funnel of the newest open deal (63-sales-pipelines criterion 5a)
        href={funnelHref(workspaceId, contact.id, open.deals?.[0]?.pipeline.id)}
        target="_blank"
        rel="noopener"
      >
        {tr('sales.seeAllInThePipeline')}
      </a>
    </>
  );
}

/** Each section has its own, in its place: one that arrived first is not pushed down by the other. */
function SaleRowsSkeleton() {
  return (
    <Skeleton>
      <section>
        <h3>
          <Bone w={80} />
        </h3>
        <ul className="sale-rows">
          <Bones n={2}>
            {(i) => (
              <li>
                <div className="sale-row">
                  <span className="sale-row-title">
                    <Bone w={boneWidth(i)} />
                  </span>
                  <span className="sale-row-worth">
                    <Bone w={60} />
                  </span>
                  <span className="sale-row-state">
                    <Bone w={90} />
                  </span>
                </div>
              </li>
            )}
          </Bones>
        </ul>
      </section>
    </Skeleton>
  );
}

/** One line for what it is and what it is worth, one for how it is. */
function Row({
  id,
  title,
  worth,
  quiet = false,
  onOpen,
  children,
}: {
  id: string;
  title: string;
  worth: string | null;
  /** Lost: it stays on the list, out of the way. */
  quiet?: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        className={quiet ? 'sale-row quiet' : 'sale-row'}
        data-row={id}
        onClick={onOpen}
      >
        <span className="sale-row-title">{title}</span>
        <span className="sale-row-worth">{worth}</span>
        <span className="sale-row-state">{children}</span>
        <Icon name="next" size={16} />
      </button>
    </li>
  );
}

function OpenRow({
  deal: d,
  several,
  show,
}: {
  deal: DealItem;
  several: boolean;
  show: (v: SalesView) => void;
}) {
  const tr = useT();
  return (
    <Row
      id={d.id}
      title={d.title}
      worth={d.valueCents === null ? null : moneyLabel(tr, d.valueCents)}
      onOpen={() => show({ at: 'deal', id: d.id })}
    >
      <span>{stageLabel(d, several)}</span>
      {d.late && <CloseDate deal={d} />}
    </Row>
  );
}

function ClosedRow({ sale: s, show }: { sale: ClosedSale; show: (v: SalesView) => void }) {
  const tr = useT();
  const state = closedSaleState(tr, s);
  const title =
    s.kind === 'deal' ? s.title : tr('chatPanel.siteOrder', { n: String(s.order.number) });
  const worth =
    s.kind === 'order'
      ? s.order.totalCents === null
        ? null
        : orderMoneyLabel(tr, s.order, s.order.totalCents)
      : s.valueCents === null
        ? null
        : moneyLabel(tr, s.valueCents);
  return (
    <Row
      id={s.id}
      title={title}
      worth={worth}
      quiet={s.kind === 'deal' && s.status === 'lost' && !s.trouble}
      onOpen={() =>
        show(s.kind === 'deal' ? { at: 'deal', id: s.id } : { at: 'order', order: s.order })
      }
    >
      <span className={`order-${state.tone}`}>{state.text}</span>
      <span>{dateText(tr, s.at)}</span>
    </Row>
  );
}
