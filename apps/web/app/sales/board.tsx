'use client';

import { SidePanel, SortableList, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  type Board,
  type BoardStage,
  type DealPage,
  type DealStatus,
  moneyLabel,
  moveCard,
  STATUS_FILTERS,
  salesErrorText,
  salesFilterCount,
  salesFiltersLabel,
} from '../../lib/sales';
import type { Me } from '../../lib/types';
import { TopBar, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { usePhone } from '../phone';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import { DealSummary, NewDealDialog, personLabel } from './deals';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Vendas" (09-sales S1, S2, S4): the company's funnel as a kanban of its deals by stage. */
export function SalesBoard({
  me,
  companyId: wantedCompany,
  contact: wantedContact,
}: {
  me: Me;
  companyId?: string | undefined;
  contact?: string | undefined;
}) {
  const companies = [...me.companies].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  // 48-screen-layout criterion 11: the link's company, else the remembered one, the default, the first
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies, wantedCompany);
  // 10-chat-voice-deals criterion 13: only this contact's deals, by id, until "Limpar"
  const [contact, setContact] = useState<{ id: string; label: string | null } | null>(
    wantedContact && UUID.test(wantedContact) ? { id: wantedContact, label: null } : null,
  );
  useEffect(() => {
    if (!contact || contact.label !== null) return;
    void api<{ name: string | null; phone: string | null }>(`/contacts/${contact.id}`)
      .then((c) => setContact((x) => (x?.id === contact.id ? { ...x, label: personLabel(c) } : x)))
      .catch(() =>
        setContact((x) => (x?.id === contact.id ? { ...x, label: 'contato indisponível' } : x)),
      );
  }, [contact]);
  const [status, setStatus] = useState<DealStatus>('open');
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const contactId = contact?.id;
  const filterParams = useCallback(() => {
    const p = new URLSearchParams({ status });
    if (mine) p.set('mine', '1');
    if (query.trim()) p.set('q', query.trim());
    if (contactId) p.set('contact', contactId);
    return p;
  }, [status, mine, query, contactId]);

  const load = useCallback(async () => {
    if (!companyId) return;
    const p = filterParams();
    p.set('companyId', companyId);
    try {
      setBoard(await api<Board>(`/board?${p}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId, filterParams]);

  useEffect(() => {
    void load();
  }, [load]);

  // Criterion 15: another person's change refetches the board (debounced).
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(
    (e) => {
      if (e.kind !== 'deal' || e.companyId !== companyId) return;
      if (pending.current) clearTimeout(pending.current);
      pending.current = setTimeout(() => void load(), 200);
    },
    () => void load(),
  );

  async function move(dealId: string, toStageId: string) {
    if (!board) return;
    const before = board;
    const next = moveCard(board, dealId, toStageId);
    if (next === board) return;
    setBoard(next);
    setError(null);
    try {
      await api(`/deals/${dealId}`, { method: 'PATCH', body: { stageId: toStageId } });
    } catch {
      // Criterion 13: the card goes back when the api refuses.
      setBoard(before);
      setError('Não foi possível mover o negócio.');
    }
  }

  async function more(stage: BoardStage) {
    const p = filterParams();
    p.set('stageId', stage.id);
    p.set('page', String(Math.floor(stage.items.length / 50) + 1));
    try {
      const page = await api<DealPage>(`/deals?${p}`);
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
      setError('Não foi possível carregar mais negócios.');
    }
  }

  // 48-screen-layout criterion 20: on a phone the filters live in a side panel, applied at once
  const phone = usePhone();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterControls = (
    <>
      {companies.length > 1 && (
        <select
          aria-label="Empresa"
          value={companyId}
          onChange={(e) => {
            setBoard(null);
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
        <legend className="sr">Status</legend>
        {STATUS_FILTERS.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-pressed={status === s.id}
            onClick={() => setStatus(s.id)}
          >
            {s.label}
          </button>
        ))}
      </fieldset>
      <Switch label="Meus negócios" checked={mine} onChange={setMine} />
    </>
  );

  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page sales">
        <div className="sales-head">
          <div>
            <h1>Vendas</h1>
            <p className="muted">Os negócios da empresa, etapa por etapa.</p>
          </div>
          <div className="row-actions">
            {board?.canManage && (
              <button type="button" onClick={() => setEditing(true)}>
                Editar etapas
              </button>
            )}
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> Novo negócio
            </button>
          </div>
        </div>
        <div className="contact-filters sales-filters">
          <input
            type="search"
            aria-label="Buscar negócios"
            placeholder="Buscar por título, contato ou telefone"
            value={q}
            maxLength={100}
            onChange={(e) => setQ(e.target.value)}
          />
          {phone ? (
            <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(true)}>
              <Icon name="filter" size={16} />
              {salesFiltersLabel(salesFilterCount({ status, mine }))}
            </button>
          ) : (
            filterControls
          )}
          {contact && (
            <span className="chip contact-filter">
              Contato: {contact.label ?? '…'}
              <button
                type="button"
                className="link"
                onClick={() => {
                  setContact(null);
                  history.replaceState(null, '', `/sales?companyId=${companyId}`);
                }}
              >
                Limpar
              </button>
            </span>
          )}
        </div>
        {phone && (
          <SidePanel open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filtros">
            <div className="sales-filter-panel">{filterControls}</div>
          </SidePanel>
        )}
        <ErrorLine error={error} />
        {failed && (
          <p className="error" role="alert">
            Não foi possível carregar o funil.{' '}
            <button type="button" onClick={() => void load()}>
              Tentar de novo
            </button>
          </p>
        )}
        {!board && !failed && (
          <p className="muted" aria-busy="true">
            Carregando…
          </p>
        )}
        {board && (
          <section className="kanban" aria-label={board.pipeline.name}>
            {board.stages.map((s) => (
              <Column
                key={s.id}
                stage={s}
                onDrop={(dealId) => void move(dealId, s.id)}
                onMore={() => void more(s)}
              />
            ))}
          </section>
        )}
        {creating && companyId && (
          <NewDealDialog
            companyId={companyId}
            onClose={() => setCreating(false)}
            onCreated={() => {
              setCreating(false);
              if (status !== 'open') setStatus('open');
              void load();
            }}
          />
        )}
        {editing && board && (
          <StageEditor
            board={board}
            onClose={() => setEditing(false)}
            onChanged={() => void load()}
          />
        )}
      </main>
    </div>
  );
}

function Column({
  stage,
  onDrop,
  onMore,
}: {
  stage: BoardStage;
  onDrop: (dealId: string) => void;
  onMore: () => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <section
      className={over ? 'column drop' : 'column'}
      aria-label={stage.name}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('application/x-deal')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData('application/x-deal');
        if (id) onDrop(id);
      }}
    >
      <header>
        <h2>{stage.name}</h2>
        <span className="column-count">{stage.count}</span>
        <span className="column-total">{moneyLabel(stage.valueCents)}</span>
      </header>
      <ol className="cards">
        {stage.items.length === 0 && <li className="empty">Nenhum negócio</li>}
        {stage.items.map((d) => (
          <li
            key={d.id}
            className="card"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-deal', d.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
          >
            <a href={`/sales/${d.id}`} draggable={false}>
              <DealSummary deal={d} />
            </a>
          </li>
        ))}
      </ol>
      {stage.hasMore && (
        <button type="button" className="more" onClick={onMore}>
          Carregar mais
        </button>
      )}
    </section>
  );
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
        err instanceof ApiError ? salesErrorText(err.code, err.body) : salesErrorText(undefined),
      );
      return false;
    }
  }

  return (
    <Modal label="Etapas do funil" title="Etapas do funil" onClose={onClose}>
      {/* 41-base-components criteria 1-4: drag a handle (mouse, finger or keyboard), one move at a time */}
      <SortableList
        className="stage-list"
        label="Etapas do funil"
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
              aria-label={`Nome da etapa ${s.name}`}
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
              label="Excluir"
              question={`Excluir a etapa "${s.name}"? Só é possível sem negócios nela.`}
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
          Nova etapa
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="submit">Adicionar</button>
      </form>
      <ErrorLine error={error} />
    </Modal>
  );
}
