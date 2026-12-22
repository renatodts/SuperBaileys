'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { personLabel } from '../../../lib/crm';
import { dateTimeText } from '../../../lib/dates';
import { closingNotes } from '../../../lib/sale';
import {
  type DealActivity,
  type DealDetail,
  dayLabel,
  dealActivityText,
  dealChanges,
  dealStatusLabels,
  moneyInput,
  moneyLabel,
  parseMoney,
  salesErrorText,
} from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { TopBar, useRealtime } from '../../chrome';
import { FieldsEditor } from '../../contacts/fields';
import { useT } from '../../i18n';
import { ConfirmButton, ErrorLine, Hint, Modal } from '../../ui';
import { Icon } from '../../visual';
import { StageOptions } from '../funnels';
import { ProductsSection } from './products';
import { checkBeforeWinning, NotesDialog, SaleSection, useSale } from './sale';

/** The deal page (09-sales criteria 14, 18-22, 31, 32). */
export function DealView({ me, id }: { me: Me; id: string }) {
  const tr = useT();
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
  const reload = useCallback(() => void load(), [load]);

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
            <Icon name="back" size={16} /> {tr('sales.sales')}
          </a>
        </p>
        {missing && <p className="empty">{tr('sales.dealNotFound')}</p>}
        {failed && (
          <p className="error" role="alert">
            {tr('sales.couldntLoadTheDeal')}{' '}
            <button type="button" onClick={() => void load()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
        {!deal && !missing && !failed && (
          <p className="muted" aria-busy="true">
            {tr('common.loading')}
          </p>
        )}
        {deal && <DealBody deal={deal} version={version} reload={reload} />}
      </main>
    </div>
  );
}

function useAction(reload: () => void) {
  const tr = useT();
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
        err instanceof ApiError
          ? salesErrorText(tr, err.code, err.body)
          : salesErrorText(tr, undefined),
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

function DealBody({
  deal,
  version,
  reload,
}: {
  deal: DealDetail;
  version: number;
  reload: () => void;
}) {
  const tr = useT();
  const { error, setError, busy, run } = useAction(reload);
  const [losing, setLosing] = useState(false);
  const patch = (body: Record<string, unknown>) =>
    run(() => api(`/deals/${deal.id}`, { method: 'PATCH', body }));
  // 70-store-sale-link: the sale in the store, and what to say before the deal changes it
  const read = useSale(deal, version, reload);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState<{ to: 'won' | 'open'; notes: string[] } | null>(null);
  const winning = asking?.to === 'won';
  const closing = closingNotes(tr, deal, read.sale);
  async function win() {
    setChecking(true);
    const notes = await checkBeforeWinning(tr, deal);
    setChecking(false);
    if (notes.length > 0) setAsking({ to: 'won', notes });
    else await patch({ status: 'won' });
  }

  return (
    <>
      <div className="contact-head">
        <div>
          <h1>{deal.title}</h1>
          <p className="muted">
            {deal.company.name} · {dealStatusLabels(tr)[deal.status]}
            {deal.status === 'lost' && deal.lostReason ? `: ${deal.lostReason}` : ''}
          </p>
        </div>
        <span className="deal-meta">
          {deal.late && <span className="chip deal-late">{tr('sales.late')}</span>}
          <span className={`chip deal-${deal.status}`}>{dealStatusLabels(tr)[deal.status]}</span>
        </span>
      </div>
      <dl className="field-list deal-facts">
        <div>
          <dt>{tr('common.contact')}</dt>
          <dd>
            <a href={`/contacts/${deal.contact.id}`}>{personLabel(tr, deal.contact)}</a>
          </dd>
        </div>
        <div>
          <dt>{tr('common.conversation')}</dt>
          <dd>
            {deal.conversationId ? (
              <a href={`/?c=${deal.conversationId}`}>{tr('sales.openInTheInbox')}</a>
            ) : (
              <span className="muted">{tr('common.none')}</span>
            )}
          </dd>
        </div>
        {deal.pipelines.length > 1 && (
          <div>
            <dt>{tr('sales.pipeline')}</dt>
            <dd>{deal.pipeline.name}</dd>
          </div>
        )}
        <div>
          <dt>{tr('common.value')}</dt>
          <dd>{moneyLabel(tr, deal.valueCents)}</dd>
        </div>
        {deal.expectedCloseOn && (
          <div>
            <dt>{tr('sales.expectedCloseDate2')}</dt>
            <dd>{dayLabel(tr, deal.expectedCloseOn)}</dd>
          </div>
        )}
        <div>
          <dt>{tr('sales.createdOn')}</dt>
          <dd>{dateTimeText(tr, deal.createdAt)}</dd>
        </div>
        {deal.closedAt && (
          <div>
            <dt>{deal.status === 'won' ? tr('sales.wonOn') : tr('sales.lostOn')}</dt>
            <dd>{dateTimeText(tr, deal.closedAt)}</dd>
          </div>
        )}
      </dl>

      <section aria-label={tr('sales.stageAndResult')}>
        <h2>{tr('sales.stage')}</h2>
        <div className="row-actions deal-actions">
          <label>
            <span className="sr">{tr('sales.stage')}</span>
            <select
              aria-label={tr('sales.stage')}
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
                disabled={busy || checking}
                onClick={() => void win()}
              >
                {checking ? tr('sale.checking') : tr('sales.won2')}
              </button>
              <button type="button" disabled={busy || checking} onClick={() => setLosing(true)}>
                {tr('sales.lost2')}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                closing.length > 0
                  ? setAsking({ to: 'open', notes: closing })
                  : void patch({ status: 'open' })
              }
            >
              {tr('sales.reopen')}
            </button>
          )}
        </div>
      </section>
      <ErrorLine error={error} />

      <section aria-label={tr('sales.dealData')}>
        <h2>{tr('sales.data')}</h2>
        <DealForm
          key={`${deal.title}|${deal.valueCents}|${deal.owner?.id ?? ''}|${deal.expectedCloseOn ?? ''}|${deal.products.items.length > 0}`}
          deal={deal}
          onSave={(body) => patch(body)}
          onInvalid={setError}
          busy={busy}
        />
      </section>

      <ProductsSection deal={deal} sale={read.sale} reload={reload} />
      <SaleSection deal={deal} read={read} reload={reload} />

      <section aria-label={tr('sales.dealFields')}>
        <h2>{tr('sales.fields')}</h2>
        <FieldsEditor
          owner="deal"
          id={deal.id}
          definitions={deal.definitions}
          values={deal.fields}
          onSaved={reload}
        />
        {deal.canManage && deal.definitions.length === 0 && (
          <p>
            <a href={`/sales/fields?companyId=${deal.company.id}`}>
              {tr('sales.createDealFields')}
            </a>
          </p>
        )}
      </section>

      <section aria-label={tr('sales.history')}>
        <h2>{tr('sales.history')}</h2>
        <History dealId={deal.id} version={version} />
      </section>

      {deal.canDelete && (
        <section className="danger-zone" aria-label={tr('sales.deleteDeal')}>
          <ConfirmButton
            label={tr('common.delete')}
            question={[
              tr('sales.deleteTheDealDealItsHistory', { deal: deal.title }),
              ...closing,
            ].join(' ')}
            confirmLabel={tr('sales.deleteDeal')}
            onConfirm={async () => {
              const ok = await run(() => api(`/deals/${deal.id}`, { method: 'DELETE' }));
              if (ok) window.location.href = '/sales';
            }}
          />
        </section>
      )}

      {asking && (
        <NotesDialog
          title={winning ? tr('sale.winTitle') : tr('sale.reopenTitle')}
          notes={asking.notes}
          confirm={winning ? tr('sale.winAnyway') : tr('sales.reopen')}
          cancel={winning ? tr('sale.goBack') : tr('common.cancel')}
          danger={!winning}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            await patch({ status: asking.to });
            setAsking(null);
          }}
        />
      )}
      {losing && (
        <LostDialog
          notes={closing}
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
  const tr = useT();
  const [title, setTitle] = useState(deal.title);
  const [value, setValue] = useState(moneyInput(tr, deal.valueCents));
  const [ownerId, setOwnerId] = useState(deal.owner?.id ?? '');
  const [closeOn, setCloseOn] = useState(deal.expectedCloseOn ?? '');

  // 69-store-products criterion 18
  const fromProducts = deal.products.items.length > 0;
  // Criterion 32: a former member stays selectable as the current owner, marked.
  const options = [...deal.assignees];
  if (deal.owner && !deal.owner.active) {
    options.unshift({
      id: deal.owner.id,
      name: tr('sales.ownerNoAccess', { owner: deal.owner.name }),
    });
  }

  return (
    <form
      className="inline deal-form-inline"
      onSubmit={(e) => {
        e.preventDefault();
        const money = parseMoney(tr, value);
        if (!money.ok) return onInvalid(tr('sales.invalidValueUseForExample1'));
        if (!title.trim()) return onInvalid(tr('sales.giveTheDealATitle'));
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
        {tr('common.title')}
        <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        {tr('common.value')}
        <input
          aria-describedby="deal-value-help"
          inputMode="decimal"
          placeholder={tr('sales.n000')}
          value={value}
          readOnly={fromProducts}
          onChange={(e) => setValue(e.target.value)}
        />
        <Hint id="deal-value-help">
          {fromProducts ? tr('store.sumOfProducts') : tr('sales.inReais')}
        </Hint>
      </label>
      <label>
        {tr('sales.owner2')}
        <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
          <option value="">{tr('sales.noOwner')}</option>
          {options.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {tr('sales.expectedCloseDate2')}
        <input type="date" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />
      </label>
      <button type="submit" disabled={busy}>
        {tr('common.save')}
      </button>
    </form>
  );
}

function LostDialog({
  notes,
  onClose,
  onConfirm,
}: {
  /** What losing it does to its sale in the store (70-store-sale-link criterion 30). */
  notes: string[];
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const tr = useT();
  const [reason, setReason] = useState('');
  return (
    <Modal label={tr('sales.markAsLost')} onClose={onClose}>
      <form
        className="deal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void onConfirm(reason.trim());
        }}
      >
        <h2>{tr('sales.markAsLost')}</h2>
        {notes.map((n) => (
          <p key={n}>{n}</p>
        ))}
        <label>
          {tr('sales.reason')}
          <input
            aria-describedby="lost-reason-help"
            value={reason}
            maxLength={200}
            onChange={(e) => setReason(e.target.value)}
          />
          <Hint id="lost-reason-help">{tr('common.optional')}</Hint>
        </label>
        <div className="row-actions">
          <button type="submit" className="danger">
            {tr('sales.markAsLost')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function History({ dealId, version }: { dealId: string; version: number }) {
  const tr = useT();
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

  if (failed) return <p className="error">{tr('sales.couldntLoadTheHistory')}</p>;
  if (!items) return <p className="muted">{tr('common.loading')}</p>;
  if (items.length === 0) return <p className="empty">{tr('sales.nothingYet')}</p>;
  return (
    <>
      <ul className="activity">
        {items.map((a) => (
          <li key={a.id}>
            <span>{dealActivityText(tr, a)}</span>
            <span className="muted nowrap">{dateTimeText(tr, a.createdAt)}</span>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" onClick={() => void more()}>
          {tr('common.loadMore')}
        </button>
      )}
    </>
  );
}
