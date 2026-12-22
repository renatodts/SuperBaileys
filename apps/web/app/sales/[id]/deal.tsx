'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import {
  DEAL_STATUS_LABEL,
  type DealActivity,
  type DealDetail,
  dayLabel,
  dealActivityText,
  dealChanges,
  moneyInput,
  moneyLabel,
  parseMoney,
  salesErrorText,
} from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { TopBar, useRealtime } from '../../chrome';
import { FieldsEditor } from '../../contacts/fields';
import { ConfirmButton, ErrorLine, Modal } from '../../ui';
import { Icon } from '../../visual';
import { personLabel } from '../deals';
import { StageOptions } from '../funnels';

/** The deal page (09-sales criteria 14, 18-22, 31, 32). */
export function DealView({ me, id }: { me: Me; id: string }) {
  const [deal, setDeal] = useState<DealDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setDeal(await api<DealDetail>(`/deals/${id}`));
      setVersion((v) => v + 1);
      setFailed(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'deal' && (!e.dealId || e.dealId === id)) void load();
    },
    () => void load(),
  );

  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page deal-page">
        <p>
          <a href="/sales" className="back-link">
            <Icon name="back" size={16} /> Vendas
          </a>
        </p>
        {missing && <p className="empty">Negócio não encontrado.</p>}
        {failed && (
          <p className="error" role="alert">
            Não foi possível carregar o negócio.{' '}
            <button type="button" onClick={() => void load()}>
              Tentar de novo
            </button>
          </p>
        )}
        {!deal && !missing && !failed && (
          <p className="muted" aria-busy="true">
            Carregando…
          </p>
        )}
        {deal && <DealBody deal={deal} version={version} reload={() => void load()} />}
      </main>
    </div>
  );
}

function useAction(reload: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    setBusy(true);
    try {
      await fn();
      reload();
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError ? salesErrorText(err.code, err.body) : salesErrorText(undefined),
      );
      // a stage or funnel that is gone leaves the select with the ones there are now
      if (err instanceof ApiError && ['stage_gone', 'invalid_stage'].includes(err.code ?? '')) {
        reload();
      }
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

const dateLabel = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function DealBody({
  deal,
  version,
  reload,
}: {
  deal: DealDetail;
  version: number;
  reload: () => void;
}) {
  const { error, setError, busy, run } = useAction(reload);
  const [losing, setLosing] = useState(false);
  const patch = (body: Record<string, unknown>) =>
    run(() => api(`/deals/${deal.id}`, { method: 'PATCH', body }));

  return (
    <>
      <div className="contact-head">
        <div>
          <h1>{deal.title}</h1>
          <p className="muted">
            {deal.company.name} · {DEAL_STATUS_LABEL[deal.status]}
            {deal.status === 'lost' && deal.lostReason ? `: ${deal.lostReason}` : ''}
          </p>
        </div>
        <span className="deal-meta">
          {deal.late && <span className="chip deal-late">Atrasado</span>}
          <span className={`chip deal-${deal.status}`}>{DEAL_STATUS_LABEL[deal.status]}</span>
        </span>
      </div>
      <dl className="field-list deal-facts">
        <dt>Contato</dt>
        <dd>
          <a href={`/contacts/${deal.contact.id}`}>{personLabel(deal.contact)}</a>
        </dd>
        <dt>Conversa</dt>
        <dd>
          {deal.conversationId ? (
            <a href={`/?c=${deal.conversationId}`}>Abrir na caixa de entrada</a>
          ) : (
            <span className="muted">Nenhuma</span>
          )}
        </dd>
        {deal.pipelines.length > 1 && (
          <>
            <dt>Funil</dt>
            <dd>{deal.pipeline.name}</dd>
          </>
        )}
        <dt>Valor</dt>
        <dd>{moneyLabel(deal.valueCents)}</dd>
        {deal.expectedCloseOn && (
          <>
            <dt>Previsão de fechamento</dt>
            <dd>{dayLabel(deal.expectedCloseOn)}</dd>
          </>
        )}
        <dt>Criado em</dt>
        <dd>{dateLabel(deal.createdAt)}</dd>
        {deal.closedAt && (
          <>
            <dt>{deal.status === 'won' ? 'Ganho em' : 'Perdido em'}</dt>
            <dd>{dateLabel(deal.closedAt)}</dd>
          </>
        )}
      </dl>

      <section aria-label="Etapa e resultado">
        <h2>Etapa</h2>
        <div className="row-actions deal-actions">
          <label>
            <span className="sr">Etapa</span>
            <select
              aria-label="Etapa"
              value={deal.stage.id}
              disabled={busy}
              onChange={(e) => void patch({ stageId: e.target.value })}
            >
              <StageOptions funnels={deal.pipelines} current={deal.stage} />
            </select>
          </label>
          {deal.status === 'open' ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void patch({ status: 'won' })}
              >
                Ganho
              </button>
              <button type="button" disabled={busy} onClick={() => setLosing(true)}>
                Perdido
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => void patch({ status: 'open' })}>
              Reabrir
            </button>
          )}
        </div>
      </section>
      <ErrorLine error={error} />

      <section aria-label="Dados do negócio">
        <h2>Dados</h2>
        <DealForm
          key={`${deal.title}|${deal.valueCents}|${deal.owner?.id ?? ''}|${deal.expectedCloseOn ?? ''}`}
          deal={deal}
          onSave={(body) => patch(body)}
          onInvalid={setError}
          busy={busy}
        />
      </section>

      <section aria-label="Campos do negócio">
        <h2>Campos</h2>
        <FieldsEditor
          owner="deal"
          id={deal.id}
          definitions={deal.definitions}
          values={deal.fields}
          onSaved={reload}
        />
        {deal.canManage && deal.definitions.length === 0 && (
          <p>
            <a href={`/sales/fields?companyId=${deal.company.id}`}>Criar campos do negócio</a>
          </p>
        )}
      </section>

      <section aria-label="Histórico">
        <h2>Histórico</h2>
        <History dealId={deal.id} version={version} />
      </section>

      {deal.canDelete && (
        <section className="danger-zone" aria-label="Excluir negócio">
          <ConfirmButton
            label="Excluir"
            question={`Excluir o negócio "${deal.title}"? O histórico dele some junto.`}
            confirmLabel="Excluir negócio"
            onConfirm={async () => {
              const ok = await run(() => api(`/deals/${deal.id}`, { method: 'DELETE' }));
              if (ok) window.location.href = '/sales';
            }}
          />
        </section>
      )}

      {losing && (
        <LostDialog
          onClose={() => setLosing(false)}
          onConfirm={async (reason) => {
            const ok = await patch({ status: 'lost', ...(reason ? { lostReason: reason } : {}) });
            if (ok) setLosing(false);
          }}
        />
      )}
    </>
  );
}

function DealForm({
  deal,
  onSave,
  onInvalid,
  busy,
}: {
  deal: DealDetail;
  onSave: (body: Record<string, unknown>) => Promise<boolean>;
  onInvalid: (msg: string) => void;
  busy: boolean;
}) {
  const [title, setTitle] = useState(deal.title);
  const [value, setValue] = useState(moneyInput(deal.valueCents));
  const [ownerId, setOwnerId] = useState(deal.owner?.id ?? '');
  const [closeOn, setCloseOn] = useState(deal.expectedCloseOn ?? '');

  // Criterion 32: a former member stays selectable as the current owner, marked.
  const options = [...deal.assignees];
  if (deal.owner && !deal.owner.active) {
    options.unshift({ id: deal.owner.id, name: `${deal.owner.name} (sem acesso)` });
  }

  return (
    <form
      className="inline deal-form-inline"
      onSubmit={(e) => {
        e.preventDefault();
        const money = parseMoney(value);
        if (!money.ok) return onInvalid('Valor inválido. Use, por exemplo, 1.234,56.');
        if (!title.trim()) return onInvalid('Dê um título ao negócio.');
        const body = dealChanges(
          {
            title: deal.title,
            valueCents: deal.valueCents,
            ownerId: deal.owner?.id ?? null,
            expectedCloseOn: deal.expectedCloseOn,
          },
          {
            title,
            valueCents: money.cents,
            ownerId: ownerId || null,
            expectedCloseOn: closeOn || null,
          },
        );
        if (Object.keys(body).length === 0) return;
        void onSave(body);
      }}
    >
      <label>
        Título
        <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Valor (R$)
        <input
          inputMode="decimal"
          placeholder="0,00"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <label>
        Responsável
        <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">Sem responsável</option>
          {options.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Previsão de fechamento
        <input type="date" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />
      </label>
      <button type="submit" disabled={busy}>
        Salvar
      </button>
    </form>
  );
}

function LostDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal label="Marcar como perdido" onClose={onClose}>
      <form
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void onConfirm(reason.trim());
        }}
      >
        <h2>Marcar como perdido</h2>
        <label>
          Motivo (opcional)
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="row-actions">
          <button type="submit" className="danger">
            Marcar como perdido
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}

function History({ dealId, version }: { dealId: string; version: number }) {
  const [items, setItems] = useState<DealActivity[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version refetches after each change
  useEffect(() => {
    void api<{ items: DealActivity[]; nextCursor: string | null }>(`/deals/${dealId}/activity`)
      .then((r) => {
        setItems(r.items);
        setNext(r.nextCursor);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [dealId, version]);

  async function more() {
    if (!next) return;
    const r = await api<{ items: DealActivity[]; nextCursor: string | null }>(
      `/deals/${dealId}/activity?before=${next}`,
    );
    setItems((cur) => [...(cur ?? []), ...r.items]);
    setNext(r.nextCursor);
  }

  if (failed) return <p className="error">Não foi possível carregar o histórico.</p>;
  if (!items) return <p className="muted">Carregando…</p>;
  if (items.length === 0) return <p className="empty">Nada ainda.</p>;
  return (
    <>
      <ul className="activity">
        {items.map((a) => (
          <li key={a.id}>
            <span>{dealActivityText(a)}</span>
            <span className="muted nowrap">{dateLabel(a.createdAt)}</span>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" onClick={() => void more()}>
          Carregar mais
        </button>
      )}
    </>
  );
}
