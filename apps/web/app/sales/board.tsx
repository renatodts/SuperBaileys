'use client';

import { Bone, Bones, SidePanel, Skeleton, Switch, useToast } from '@superbaileys/ui';
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { moneyLabel } from '../../lib/money';
import {
  type Board,
  type BoardStage,
  type DealPage,
  type DealStatus,
  type FunnelCount,
  salesFilterCount,
  salesFiltersLabel,
  statusFilters,
} from '../../lib/sales';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { usePhone } from '../phone';
import { DealBones } from '../skeletons';
import { ErrorLine, Sep } from '../ui';
import { Icon } from '../visual';
import { useCardDrag } from './board-drag';
import { DealSummary } from './deals';
import type { useFunnelChoice } from './funnels';

/**
 * "In negotiation" (09-sales S1, S2, S4; 92-sales-tabs criterion 7): the company's funnel as a kanban of
 * its deals by stage. A won deal is in the closed sales.
 */
export function SalesBoard({
  companyId,
  funnel,
  onFunnel,
  status,
  onStatus,
  mine,
  onMine,
  query,
  search,
  contactId,
  contactChip,
  made,
  shown,
}: {
  companyId: string;
  funnel: ReturnType<typeof useFunnelChoice>;
  onFunnel: (id: string) => void;
  status: DealStatus;
  onStatus: (s: DealStatus) => void;
  mine: boolean;
  onMine: (mine: boolean) => void;
  query: string;
  search: ReactNode;
  contactId: string | undefined;
  contactChip: ReactNode;
  /** Grows with each deal made on this page. */
  made: number;
  /** Told which pipeline is on screen. */
  shown: RefObject<string | null>;
}) {
  const tr = useT();
  const [funnels, setFunnels] = useState<FunnelCount[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const setError = useToast('error');

  const filterParams = useCallback(() => {
    const p = new URLSearchParams({ status });
    if (mine) p.set('mine', '1');
    if (query.trim()) p.set('q', query.trim());
    if (contactId) p.set('contact', contactId);
    return p;
  }, [status, mine, query, contactId]);

  const { id: funnelId, forget } = funnel;
  const latest = useRef(0);
  const cardBusy = useRef(false);
  const loadRef = useRef<() => Promise<void>>(async () => {});
  const load = useCallback(async () => {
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
      shown.current = next.pipeline.id;
      setFunnels(next.pipelines);
      setFailed(false);
    } catch (err) {
      if (ticket !== latest.current) return;
      // the remembered funnel is gone: open the default one
      if (err instanceof ApiError && err.code === 'pipeline_not_found') forget();
      else setFailed(true);
    }
  }, [companyId, funnelId, forget, filterParams, shown]);

  // what runs later reads the funnel on screen by then, not the one it started with
  loadRef.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a deal made here is read at once
  useEffect(() => {
    void load();
  }, [load, made]);

  // Criterion 15: another person's change refetches the board (debounced).
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(
    (e) => {
      if (e.kind !== 'deal' || e.companyId !== companyId) return;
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
    setError(null);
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
      <fieldset className="tabs status-filter">
        <legend className="sr">{tr('common.status')}</legend>
        {statusFilters(tr).map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={status === s.id}
            onClick={() => onStatus(s.id)}
          >
            {s.label}
          </button>
        ))}
      </fieldset>
      <Sep />
      <Switch label={tr('sales.myDeals')} checked={mine} onChange={onMine} />
    </>
  );

  return (
    <>
      <div className="contact-filters sales-filters">
        {funnels.length > 1 && (
          <select
            aria-label={tr('sales.pipeline')}
            className="funnel-select"
            value={funnelId ?? funnels.find((p) => p.isDefault)?.id}
            onChange={(e) => {
              setBoard(null);
              onFunnel(e.target.value);
            }}
          >
            {funnels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.count})
              </option>
            ))}
          </select>
        )}
        {search}
        {phone ? (
          <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(true)}>
            <Icon name="filter" size={16} />
            {salesFiltersLabel(tr, salesFilterCount({ status, mine }))}
          </button>
        ) : (
          <div className="filter-group">{filterControls}</div>
        )}
      </div>
      {contactChip}
      {phone && (
        <SidePanel
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title={tr('sales.filters')}
        >
          <div className="sales-filter-panel">{filterControls}</div>
        </SidePanel>
      )}
      {failed && (
        <p className="error" role="alert">
          {tr('sales.couldntLoadThePipeline')}{' '}
          <button type="button" onClick={() => void loadRef.current()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!board && !failed && (
        <Skeleton>
          <div className="kanban">
            <Bones n={4}>
              {(c) => (
                <div className="column">
                  <header>
                    <h2>
                      <Bone w={96} />
                    </h2>
                    <span className="column-count">
                      <Bone w={10} />
                    </span>
                    <span className="column-total">
                      <Bone w={72} />
                    </span>
                  </header>
                  <ol className="cards">
                    <DealBones n={[3, 2, 3, 1][c] ?? 2} card />
                  </ol>
                </div>
              )}
            </Bones>
          </div>
        </Skeleton>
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
    </>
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
