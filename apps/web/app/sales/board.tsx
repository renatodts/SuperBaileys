'use client';

import { Menu, SidePanel, SortableList, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import {
  type Board,
  type BoardStage,
  type DealPage,
  type DealPayment,
  type DealStatus,
  type FunnelCount,
  moneyLabel,
  paymentFilters,
  salesErrorText,
  salesFilterCount,
  salesFiltersLabel,
  statusFilters,
} from '../../lib/sales';
import type { Me } from '../../lib/types';
import { TopBar, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { useT } from '../i18n';
import { usePhone } from '../phone';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import { useCardDrag } from './board-drag';
import { DealSummary } from './deals';
import { FunnelManager, useFunnelChoice } from './funnels';
import { NewDealDialog } from './new-deal';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Vendas" (09-sales S1, S2, S4): the company's funnel as a kanban of its deals by stage. */
export function SalesBoard({
  me,
  companyId: wantedCompany,
  contact: wantedContact,
  pipeline: wantedPipeline,
}: {
  me: Me;
  companyId?: string | undefined;
  contact?: string | undefined;
  /** The funnel a link opens (63-sales-pipelines criterion 5). */
  pipeline?: string | undefined;
}) {
  const tr = useT();
  const companies = [...me.companies].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  // 48-screen-layout criterion 11: the link's company, else the remembered one, the default, the first
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies, wantedCompany);
  const funnel = useFunnelChoice(me.user.id, companyId, wantedPipeline);
  const [funnels, setFunnels] = useState<FunnelCount[]>([]);
  // 10-chat-voice-deals criterion 13: only this contact's deals, by id, until "Limpar"
  const [contact, setContact] = useState<{ id: string; label: string | null } | null>(
    wantedContact && UUID.test(wantedContact) ? { id: wantedContact, label: null } : null,
  );
  useEffect(() => {
    if (!contact || contact.label !== null) return;
    void api<{ name: string | null; phone: string | null }>(`/contacts/${contact.id}`)
      .then((c) =>
        setContact((x) => (x?.id === contact.id ? { ...x, label: personLabel(tr, c) } : x)),
      )
      .catch(() =>
        setContact((x) =>
          x?.id === contact.id ? { ...x, label: tr('sales.contactUnavailable') } : x,
        ),
      );
  }, [contact, tr]);
  const [status, setStatus] = useState<DealStatus>('open');
  const [mine, setMine] = useState(false);
  // 71-store-orders criterion 23: of the won deals, in a company with a store
  const [payment, setPayment] = useState<DealPayment | null>(null);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [managing, setManaging] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const contactId = contact?.id;
  const filterParams = useCallback(() => {
    const p = new URLSearchParams({ status });
    if (mine) p.set('mine', '1');
    if (payment) p.set('payment', payment);
    if (query.trim()) p.set('q', query.trim());
    if (contactId) p.set('contact', contactId);
    return p;
  }, [status, mine, payment, query, contactId]);

  const { id: funnelId, forget } = funnel;
  const latest = useRef(0);
  const cardBusy = useRef(false);
  const loadRef = useRef<() => Promise<void>>(async () => {});
  const load = useCallback(async () => {
    if (!companyId) return;
    const p = filterParams();
    p.set('companyId', companyId);
    if (funnelId) p.set('pipelineId', funnelId);
    const ticket = ++latest.current;
    try {
      const next = await api<Board>(`/board?${p}`);
      // an answer to an older request never replaces a newer one (63-sales-pipelines criterion 5)
      if (ticket !== latest.current) return;
      // a card being dragged or saved keeps its board until the move ends (criterion 33)
      if (cardBusy.current) {
        setTimeout(() => void loadRef.current(), 200);
        return;
      }
      setBoard(next);
      setFunnels(next.pipelines);
      setFailed(false);
    } catch (err) {
      if (ticket !== latest.current) return;
      // the remembered funnel is gone: open the default one
      if (err instanceof ApiError && err.code === 'pipeline_not_found') forget();
      else setFailed(true);
    }
  }, [companyId, funnelId, forget, filterParams]);

  // what runs later reads the funnel on screen by then, not the one it started with
  loadRef.current = load;
  useEffect(() => {
    void load();
  }, [load]);

  // Criterion 15: another person's change refetches the board (debounced).
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(
    (e) => {
      // an order changes no deal, only who is in the filter by payment
      if (e.kind !== 'deal' && !(payment && e.kind === 'order')) return;
      if (e.companyId !== companyId) return;
      if (pending.current) clearTimeout(pending.current);
      // a card being dragged or saved keeps its place until the move ends (48-screen-layout 33)
      const later = () => {
        pending.current = setTimeout(() => {
          if (cardBusy.current) later();
          else void loadRef.current();
        }, 200);
      };
      later();
    },
    () => void loadRef.current(),
  );

  async function more(stage: BoardStage) {
    if (cardBusy.current) return;
    const p = filterParams();
    p.set('stageId', stage.id);
    p.set('page', String(Math.floor(stage.items.length / 50) + 1));
    try {
      const page = await api<DealPage>(`/deals?${p}`);
      if (cardBusy.current) return;
      setBoard((b) =>
        b
          ? {
              ...b,
              stages: b.stages.map((s) =>
                s.id === stage.id
                  ? {
                      ...s,
                      items: [
                        ...s.items,
                        ...page.items.filter((i) => !s.items.some((x) => x.id === i.id)),
                      ],
                      hasMore: s.items.length + page.items.length < page.total,
                    }
                  : s,
              ),
            }
          : b,
      );
    } catch {
      setError(tr('sales.couldntLoadMoreDeals'));
    }
  }

  // 48-screen-layout criteria 34-37: cards dragged by a handle (pointer, finger, keys)
  const kanban = useRef<HTMLElement | null>(null);
  const cards = useCardDrag({
    board,
    setBoard,
    kanban,
    onError: setError,
    reload: () => void loadRef.current(),
    active: cardBusy,
  });

  // 48-screen-layout criterion 20: on a phone the filters live in a side panel, applied at once
  const phone = usePhone();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterControls = (
    <>
      {companies.length > 1 && (
        <select
          aria-label={tr('common.company')}
          value={companyId}
          onChange={(e) => {
            setBoard(null);
            setFunnels([]);
            funnel.unlink();
            setPayment(null);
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
      <fieldset className="tabs status-filter">
        <legend className="sr">{tr('common.status')}</legend>
        {statusFilters(tr).map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={status === s.id}
            onClick={() => {
              setStatus(s.id);
              if (s.id !== 'won') setPayment(null);
            }}
          >
            {s.label}
          </button>
        ))}
      </fieldset>
      {status === 'won' && board?.store && (
        <select
          aria-label={tr('orders.paymentFilter')}
          value={payment ?? ''}
          onChange={(e) => setPayment((e.target.value || null) as DealPayment | null)}
        >
          <option value="">{tr('orders.anyPayment')}</option>
          {paymentFilters(tr).map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      )}
      <Switch label={tr('sales.myDeals')} checked={mine} onChange={setMine} />
    </>
  );

  function openFunnel(id: string) {
    setBoard(null);
    funnel.choose(id);
    // a link's funnel is no longer what the page shows
    const here = new URL(window.location.href);
    if (here.searchParams.has('pipeline')) {
      here.searchParams.delete('pipeline');
      history.replaceState(null, '', `${here.pathname}${here.search}`);
    }
  }

  const canManage = me.companies.some((c) => c.id === companyId && c.role === 'admin');
  const orders = {
    id: 'orders',
    label: tr('orders.storeOrders'),
    onSelect: () => {
      window.location.href = `/sales/orders?companyId=${companyId}`;
    },
  };
  const settings = [
    { id: 'funnels', label: tr('sales.pipelines'), onSelect: () => setManaging(true) },
    { id: 'stages', label: tr('sales.editStages'), onSelect: () => setEditing(true) },
    {
      id: 'fields',
      label: tr('sales.dealFields'),
      onSelect: () => {
        window.location.href = `/sales/fields?companyId=${companyId}`;
      },
    },
    {
      id: 'store',
      label: tr('store.store'),
      onSelect: () => {
        window.location.href = `/sales/store?companyId=${companyId}`;
      },
    },
  ];
  const manage = [...(board?.store ? [orders] : []), ...(canManage ? settings : [])];

  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page sales">
        <div className="sales-head">
          <div>
            <h1>{tr('sales.sales')}</h1>
            <p className="muted">{tr('sales.theCompanysDealsStageByStage')}</p>
          </div>
          <div className="row-actions">
            {manage.length > 0 &&
              (phone ? (
                <Menu label={tr('sales.moreOptions')} items={manage} />
              ) : (
                manage.map((m) => (
                  <button key={m.id} type="button" onClick={m.onSelect}>
                    {m.label}
                  </button>
                ))
              ))}
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {tr('sales.newDeal')}
            </button>
          </div>
        </div>
        <div className="contact-filters sales-filters">
          {funnels.length > 1 && (
            <select
              aria-label={tr('sales.pipeline')}
              className="funnel-select"
              value={funnelId ?? funnels.find((p) => p.isDefault)?.id}
              onChange={(e) => openFunnel(e.target.value)}
            >
              {funnels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.count})
                </option>
              ))}
            </select>
          )}
          <input
            type="search"
            aria-label={tr('sales.searchDeals')}
            placeholder={tr('sales.searchByTitleContactOrPhone')}
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
          />
          {phone ? (
            <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(true)}>
              <Icon name="filter" size={16} />
              {salesFiltersLabel(tr, salesFilterCount({ status, mine, payment }))}
            </button>
          ) : (
            filterControls
          )}
          {contact && (
            <span className="chip contact-filter">
              {tr('sales.contactContact', { contact: contact.label ?? '…' })}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setContact(null);
                  history.replaceState(null, '', `/sales?companyId=${companyId}`);
                }}
              >
                {tr('sales.clear')}
              </button>
            </span>
          )}
        </div>
        {phone && (
          <SidePanel
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            title={tr('sales.filters')}
          >
            <div className="sales-filter-panel">{filterControls}</div>
          </SidePanel>
        )}
        <ErrorLine error={error} />
        {failed && (
          <p className="error" role="alert">
            {tr('sales.couldntLoadThePipeline')}{' '}
            <button type="button" onClick={() => void loadRef.current()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
        {!board && !failed && (
          <p className="muted" aria-busy="true">
            {tr('common.loading')}
          </p>
        )}
        {board && (
          <section className="kanban" aria-label={board.pipeline.name} ref={kanban}>
            <p id="card-move-help" className="sr">
              {tr('sales.dragByTheHandleOrUse')}
            </p>
            <p className="sr" aria-live="assertive">
              {cards.announce}
            </p>
            {board.stages.map((s) => (
              <Column
                key={s.id}
                stage={s}
                dragging={cards.drag?.started ? cards.drag.id : null}
                onPointerDown={cards.onPointerDown}
                onKeyDown={cards.onKeyDown}
                onBlur={cards.onBlur}
                onMore={() => void more(s)}
              />
            ))}
          </section>
        )}
        {creating && companyId && (
          <NewDealDialog
            companyId={companyId}
            userId={me.user.id}
            pipelineId={board?.pipeline.id}
            onClose={() => setCreating(false)}
            onCreated={(pipelineId, created) => {
              // the new deal is on screen: with those of its result, in its funnel
              if (status !== created) setStatus(created);
              setPayment(null);
              if (board && pipelineId && pipelineId !== board.pipeline.id) openFunnel(pipelineId);
              else void loadRef.current();
            }}
          />
        )}
        {managing && companyId && (
          <FunnelManager
            companyId={companyId}
            onClose={() => setManaging(false)}
            onChanged={() => void loadRef.current()}
          />
        )}
        {editing && board && (
          <StageEditor
            board={board}
            onClose={() => setEditing(false)}
            onChanged={() => void loadRef.current()}
          />
        )}
      </main>
    </div>
  );
}

function Column({
  stage,
  dragging,
  onPointerDown,
  onKeyDown,
  onBlur,
  onMore,
}: {
  stage: BoardStage;
  dragging: string | null;
  onPointerDown: (id: string, title: string, e: React.PointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (id: string, title: string, e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onBlur: (id: string, e: React.FocusEvent<HTMLButtonElement>) => void;
  onMore: () => void;
}) {
  const tr = useT();
  return (
    <section className="column" aria-label={stage.name}>
      <header>
        <h2>{stage.name}</h2>
        <span className="column-count">{stage.count}</span>
        <span className="column-total">{moneyLabel(tr, stage.valueCents)}</span>
      </header>
      <ol className="cards">
        {stage.items.length === 0 && <li className="empty">{tr('sales.noDeals')}</li>}
        {stage.items.map((d) => (
          <li key={d.id} data-deal={d.id} className={dragging === d.id ? 'card dragging' : 'card'}>
            <button
              type="button"
              className="card-handle"
              aria-label={tr('sales.moveD', { d: d.title })}
              aria-describedby="card-move-help"
              data-card-handle={d.id}
              ref={stopTouch}
              onPointerDown={(e) => onPointerDown(d.id, d.title, e)}
              onKeyDown={(e) => onKeyDown(d.id, d.title, e)}
              onBlur={(e) => onBlur(d.id, e)}
            >
              <Icon name="grip" size={16} />
            </button>
            <a href={`/sales/${d.id}`} draggable={false}>
              <DealSummary deal={d} />
            </a>
          </li>
        ))}
      </ol>
      {stage.hasMore && (
        <button type="button" className="more" onClick={onMore}>
          {tr('common.loadMore')}
        </button>
      )}
    </section>
  );
}

/** A finger on a handle must not reach the navigation drawer's swipe listener on `document`. */
function stopTouch(el: HTMLButtonElement | null) {
  el?.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
}

/** "Editar etapas" (criteria 27-29): admins and masters only; the api checks the role too. */
function StageEditor({
  board,
  onClose,
  onChanged,
}: {
  board: Board;
  onClose: () => void;
  onChanged: () => void;
}) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? salesErrorText(tr, err.code, err.body)
          : salesErrorText(tr, undefined),
      );
      return false;
    }
  }

  return (
    <Modal label={tr('sales.pipelineStages')} title={tr('sales.pipelineStages')} onClose={onClose}>
      {board.pipelines.length > 1 && <p className="muted">{board.pipeline.name}</p>}
      {/* 41-base-components criteria 1-4: drag a handle (mouse, finger or keyboard), one move at a time */}
      <SortableList
        className="stage-list"
        label={tr('sales.pipelineStages')}
        items={board.stages}
        getId={(s) => s.id}
        getLabel={(s) => s.name}
        onMove={(id, after) =>
          run(() => api(`/stages/${id}`, { method: 'PATCH', body: { after } }))
        }
        renderItem={(s, { handle }) => (
          <>
            {handle}
            <input
              aria-label={tr('sales.nameOfTheStageS', { s: s.name })}
              value={names[s.id] ?? s.name}
              maxLength={40}
              onChange={(e) => setNames({ ...names, [s.id]: e.target.value })}
              onBlur={() => {
                const v = (names[s.id] ?? s.name).trim();
                if (v && v !== s.name) {
                  void run(() =>
                    api(`/stages/${s.id}`, { method: 'PATCH', body: { name: v } }),
                  ).then((ok) => {
                    if (!ok) setNames({ ...names, [s.id]: s.name });
                  });
                }
              }}
            />
            <ConfirmButton
              label={tr('common.delete')}
              question={tr('sales.deleteTheStageSItIs', { s: s.name })}
              onConfirm={async () => {
                await run(() => api(`/stages/${s.id}`, { method: 'DELETE' }));
              }}
            />
          </>
        )}
      />
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          const v = name.trim();
          if (!v) return;
          void run(() =>
            api('/stages', { method: 'POST', body: { pipelineId: board.pipeline.id, name: v } }),
          ).then((ok) => {
            if (ok) setName('');
          });
        }}
      >
        <label>
          {tr('sales.newStage')}
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit">{tr('sales.add')}</button>
      </form>
      <ErrorLine error={error} />
    </Modal>
  );
}
