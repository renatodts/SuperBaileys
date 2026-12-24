'use client';

import { Bone, Bones, boneWidth, SidePanel, Skeleton, Switch } from '@superbaileys/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  mergeWorkspaceSales,
  type SaleFilter,
  saleFilters,
  saleFrom,
  saleStateText,
  saleWhat,
  saleWho,
  type WorkspaceSale,
  type WorkspaceSales,
} from '../../lib/closed-sales';
import { dateText } from '../../lib/dates';
import { moneyLabel, orderMoneyLabel } from '../../lib/money';
import type { StoreOrder } from '../../lib/orders';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { EmptyState, Sep } from '../ui';
import { DealBody, DealNotice, useDeal } from './[id]/deal';
import { MoreDeals, useMoreFocus } from './deals';
import { OrderBones, OrderCard } from './orders';
import { usePages } from './pages';

type Opened = { kind: 'deal' | 'order'; id: string };

/** "Closed sales" (92-sales-tabs criteria 8 and 9): what came in this month, then every sale of the workspace. */
export function ClosedSales({
  workspaceId,
  search,
  mine,
  onMine,
  contactId,
  query,
  contactChip,
}: {
  workspaceId: string;
  search: ReactNode;
  query: string;
  mine: boolean;
  onMine: (mine: boolean) => void;
  contactId: string | undefined;
  contactChip: ReactNode;
}) {
  const tr = useT();
  const [state, setState] = useState<SaleFilter | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const params = new URLSearchParams({ workspaceId });
  if (state) params.set('state', state);
  if (mine) params.set('mine', '1');
  if (query.trim()) params.set('q', query.trim());
  if (contactId) params.set('contact', contactId);
  const { pages, failed, loadingMore, reload, more } = usePages<WorkspaceSales>(
    `/sales?${params}`,
    (e) =>
      e.workspaceId === workspaceId &&
      (e.kind === 'deal' || e.kind === 'order' || e.kind === 'contact'),
  );
  const list = pages && mergeWorkspaceSales(pages);
  // the numbers stay on screen while the list of another filter is read
  const [head, setHead] = useState<WorkspaceSales | null>(null);
  const read = pages?.[0];
  if (read && read !== head) setHead(read);
  const rows = useRef<HTMLUListElement | null>(null);
  const markMore = useMoreFocus(rows, list?.items.length ?? 0);
  const wasOpen = useRef(false);
  const listBox = useRef<HTMLDivElement | null>(null);
  // the row that opened the sale may have left the filter: focus stays on the list
  useEffect(() => {
    const at = document.activeElement;
    // right after closing, the browser may still name what had focus inside the panel
    const lost = !at || at === document.body || !!at.closest('dialog:not([open])');
    if (!opened && wasOpen.current && lost) listBox.current?.focus();
    wasOpen.current = !!opened;
  }, [opened]);
  const filtered = !!(state || mine || query.trim() || contactId);

  return (
    <>
      {head?.month && <Month month={head.month} store={!!head.store} />}
      {!head && !failed && <MonthSkeleton />}
      <div className="contact-filters sales-filters">
        {search}
        <div className="filter-group">
          <Sep />
          <Switch label={tr('closedSales.onlyMine')} checked={mine} onChange={onMine} />
        </div>
      </div>
      {contactChip}
      {!head && !failed && (
        <Skeleton label="">
          <div className="sale-chips">
            <Bones n={5}>{(i) => <Bone kind="button" w={72 + ((i * 37) % 60)} />}</Bones>
          </div>
        </Skeleton>
      )}
      {head?.store && head.counts && (
        <fieldset className="sale-chips">
          <legend className="sr">{tr('closedSales.filter')}</legend>
          {saleFilters(tr, head.counts, state).map((f) => (
            <button
              key={f.id ?? 'all'}
              type="button"
              aria-pressed={state === f.id}
              onClick={() => setState(f.id)}
            >
              {f.label}
            </button>
          ))}
        </fieldset>
      )}
      <div className="closed-sales">
        <div ref={listBox} tabIndex={-1}>
          {failed && (
            <p className="error" role="alert">
              {tr('closedSales.couldntLoad')}{' '}
              <button type="button" onClick={() => void reload()}>
                {tr('common.tryAgain')}
              </button>
            </p>
          )}
          {!list && !failed && <ClosedSkeleton />}
          {list?.items.length === 0 && (
            <EmptyState
              icon="sales"
              title={filtered ? tr('closedSales.noneFound') : tr('closedSales.none')}
            />
          )}
          {list && list.items.length > 0 && (
            <ul className="closed-list" ref={rows} aria-label={tr('closedSales.closed')}>
              {list.items.map((s) => (
                <SaleRow
                  key={s.id}
                  sale={s}
                  current={opened?.id === s.id}
                  onOpen={() => setOpened({ kind: s.kind, id: s.id })}
                />
              ))}
            </ul>
          )}
          {list?.more && <MoreDeals busy={loadingMore} onMore={more} mark={markMore} />}
        </div>
        <SidePanel
          over
          open={opened !== null}
          onClose={() => setOpened(null)}
          title={tr('closedSales.sale')}
        >
          <div className="panel-sales">
            {opened?.kind === 'deal' && (
              <OpenedDeal key={opened.id} id={opened.id} onChanged={() => void reload()} />
            )}
            {opened?.kind === 'order' && (
              <OpenedOrder
                key={opened.id}
                id={opened.id}
                workspaceId={workspaceId}
                onChanged={() => void reload()}
              />
            )}
          </div>
        </SidePanel>
      </div>
    </>
  );
}

/** As for a workspace with a store, which has the three figures. */
function MonthSkeleton() {
  return (
    <Skeleton label="">
      <dl className="sale-month">
        <Bones n={3}>
          {() => (
            <div>
              <dt>
                <Bone w={100} />
              </dt>
              <dd>
                <Bone w={120} />
              </dd>
            </div>
          )}
        </Bones>
      </dl>
    </Skeleton>
  );
}

function ClosedSkeleton() {
  return (
    <Skeleton>
      <ul className="closed-list">
        <Bones n={7}>
          {(i) => (
            <li className="closed-sale">
              <span className="closed-who">
                <Bone w={boneWidth(i)} />
                <Bone w="40%" />
              </span>
              <span className="closed-from">
                <Bone w={110} />
              </span>
              <span className="closed-state">
                <Bone w={80} />
              </span>
              <span className="closed-worth">
                <Bone w={76} />
                <Bone w={64} />
              </span>
              <button type="button" className="closed-open">
                <Bone w={82} />
              </button>
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

function Month({ month, store }: { month: NonNullable<WorkspaceSales['month']>; store: boolean }) {
  const tr = useT();
  const all = month.team + month.site;
  const figures: [string, number][] = store
    ? [
        [tr('closedSales.paidThisMonth'), all],
        [tr('closedSales.byTheTeam'), month.team],
        [tr('closedSales.onTheSite'), month.site],
      ]
    : [[tr('closedSales.soldThisMonth'), all]];
  return (
    <dl className="sale-month">
      {figures.map(([name, cents], i) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{moneyLabel(tr, cents)}</dd>
          {i === 0 &&
            month.others?.map((o) => (
              <dd key={o.currency} className="sale-month-other">
                + {orderMoneyLabel(tr, o, o.cents)}
              </dd>
            ))}
        </div>
      ))}
    </dl>
  );
}

function SaleRow({
  sale: s,
  current,
  onOpen,
}: {
  sale: WorkspaceSale;
  current: boolean;
  onOpen: () => void;
}) {
  const tr = useT();
  const state = saleStateText(tr, s);
  const [who, what] = [saleWho(tr, s), saleWhat(tr, s)];
  return (
    <li className={current ? 'closed-sale current' : 'closed-sale'}>
      <span className="closed-who">
        <strong>{who}</strong>
        <span>{what}</span>
      </span>
      <span className="closed-from">{saleFrom(tr, s)}</span>
      <span className={`closed-state order-${state.tone}`}>{state.text}</span>
      <span className="closed-worth">
        {s.valueCents !== null && (
          <strong>
            {s.kind === 'order' && s.order
              ? orderMoneyLabel(tr, s.order, s.valueCents)
              : moneyLabel(tr, s.valueCents)}
          </strong>
        )}
        <span>{dateText(tr, s.at)}</span>
      </span>
      {/* the button covers the row: the whole of it opens the sale */}
      <button
        type="button"
        className="closed-open"
        aria-label={tr('closedSales.detailsOf', { who, what })}
        aria-haspopup="dialog"
        onClick={onOpen}
      >
        {tr('closedSales.details')}
      </button>
    </li>
  );
}

function OpenedDeal({ id, onChanged }: { id: string; onChanged: () => void }) {
  const read = useDeal(id);
  const { reload: again } = read;
  const listed = useRef(onChanged);
  listed.current = onChanged;
  const reload = useCallback(() => {
    again();
    listed.current();
  }, [again]);
  return (
    <>
      <DealNotice read={read} />
      {read.deal && <DealBody deal={read.deal} version={read.version} beside reload={reload} />}
    </>
  );
}

function OpenedOrder({
  id,
  workspaceId,
  onChanged,
}: {
  id: string;
  workspaceId: string;
  onChanged: () => void;
}) {
  const tr = useT();
  const { order, gone, failed, reload } = useOrder(id, workspaceId);
  if (gone) return <p className="empty">{tr('closedSales.orderGone')}</p>;
  if (order) {
    return (
      <OrderCard
        order={order}
        workspaceId={workspaceId}
        whose
        onLinked={() => {
          void reload();
          onChanged();
        }}
      />
    );
  }
  if (failed) {
    return (
      <p className="error" role="alert">
        {tr('orders.couldntLoad')}{' '}
        <button type="button" onClick={() => void reload()}>
          {tr('common.tryAgain')}
        </button>
      </p>
    );
  }
  return (
    <Skeleton>
      <OrderBones />
    </Skeleton>
  );
}

/** One order as it is now, whether or not its row is still on the list. */
function useOrder(id: string, workspaceId: string) {
  const [order, setOrder] = useState<StoreOrder | null>(null);
  const [state, setState] = useState<'ok' | 'gone' | 'failed'>('ok');
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = await api<StoreOrder>(`/store-orders/${id}`);
      if (ticket !== latest.current) return;
      setOrder(next);
      setState('ok');
    } catch (err) {
      if (ticket !== latest.current) return;
      setState(err instanceof ApiError && err.status === 404 ? 'gone' : 'failed');
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  useRealtime(
    (e) => {
      if (e.workspaceId === workspaceId && (e.kind === 'order' || e.kind === 'contact'))
        void reload();
    },
    () => void reload(),
  );
  return { order, gone: state === 'gone', failed: state === 'failed', reload };
}
