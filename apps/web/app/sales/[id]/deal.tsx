'use client';

import { Card, Menu } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { personLabel } from '../../../lib/crm';
import { dateText } from '../../../lib/dates';
import { closingNotes } from '../../../lib/sale';
import {
  type DealDetail,
  dealStatusLabels,
  moneyLabel,
  ownerLabel,
  salesErrorText,
} from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { TopBar, useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { ConfirmDialog, ErrorLine, Hint, Modal } from '../../ui';
import { Icon } from '../../visual';
import { DataCard } from './data';
import { History } from './history';
import { ProductsCard } from './products';
import { checkBeforeWinning, NextStep, NotesDialog, useSale } from './step';

/** The deal page: what it is worth, its one next step, then what it is made of (85-deal-page). */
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
        {deal && (
          <DealBody
            deal={deal}
            version={version}
            severalCompanies={me.companies.length > 1}
            reload={reload}
          />
        )}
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
  return { error, busy, run };
}

function DealBody({
  deal,
  version,
  severalCompanies,
  reload,
}: {
  deal: DealDetail;
  version: number;
  severalCompanies: boolean;
  reload: () => void;
}) {
  const tr = useT();
  const { error, busy, run } = useAction(reload);
  const [losing, setLosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const patch = (body: Record<string, unknown>) =>
    run(() => api(`/deals/${deal.id}`, { method: 'PATCH', body }));
  // 70-store-sale-link: the sale in the store, and what to say before the deal changes it
  const read = useSale(deal, version, reload);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState<{ to: 'won' | 'open'; notes: string[] } | null>(null);
  const winning = asking?.to === 'won';
  const hasProducts = deal.products.store !== null || deal.products.items.length > 0;
  const closing = closingNotes(tr, deal, read.sale);
  async function win() {
    setChecking(true);
    const notes = await checkBeforeWinning(tr, deal);
    setChecking(false);
    if (notes.length > 0) setAsking({ to: 'won', notes });
    else await patch({ status: 'won' });
  }
  const reopen = () =>
    closing.length > 0 ? setAsking({ to: 'open', notes: closing }) : void patch({ status: 'open' });
  const more = [
    ...(deal.status === 'won'
      ? [{ id: 'reopen', label: tr('sales.reopen'), disabled: busy, onSelect: reopen }]
      : []),
    ...(deal.canDelete
      ? [{ id: 'delete', label: tr('sales.deleteDeal'), onSelect: () => setDeleting(true) }]
      : []),
  ];

  return (
    <>
      <header className="deal-head">
        <div className="deal-head-text">
          <h1>{deal.title}</h1>
          <p className="deal-head-facts">
            <a href={`/contacts/${deal.contact.id}`}>{personLabel(tr, deal.contact)}</a>
            <span>{ownerLabel(tr, deal.owner)}</span>
            <span>{tr('dealPage.since', { date: dateText(tr, deal.createdAt) })}</span>
            {severalCompanies && <span>{deal.company.name}</span>}
            {deal.conversationId && (
              <a href={`/?c=${deal.conversationId}`}>{tr('sale.openConversation')}</a>
            )}
          </p>
        </div>
        <div className="deal-head-worth">
          <span className="deal-meta">
            {deal.late && <span className="chip deal-late">{tr('sales.late')}</span>}
            <span className={`chip deal-${deal.status}`}>{dealStatusLabels(tr)[deal.status]}</span>
          </span>
          <strong className="deal-worth">
            {deal.valueCents === null ? tr('newDeal.noValue') : moneyLabel(tr, deal.valueCents)}
          </strong>
        </div>
        {more.length > 0 && <Menu label={tr('sales.moreOptions')} items={more} />}
      </header>

      <NextStep
        deal={deal}
        read={read}
        reload={reload}
        page={{
          busy,
          checking,
          onStage: (stageId) => void patch({ stageId }),
          onClose: () => void win(),
          onLose: () => setLosing(true),
          onReopen: reopen,
          onProducts: () => setEditing(true),
        }}
      />
      <ErrorLine error={error} />

      <div className={hasProducts ? 'deal-grid' : undefined}>
        <ProductsCard
          deal={deal}
          sale={read.sale}
          editing={editing}
          onEditing={setEditing}
          reload={reload}
        />
        <DataCard deal={deal} reload={reload} />
      </div>
      <Card title={tr('sales.history')}>
        <History dealId={deal.id} version={version} />
      </Card>

      {deleting && (
        <ConfirmDialog
          label={tr('sales.deleteDeal')}
          question={[
            tr('sales.deleteTheDealDealItsHistory', { deal: deal.title }),
            ...closing,
          ].join(' ')}
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            const ok = await run(() => api(`/deals/${deal.id}`, { method: 'DELETE' }));
            if (ok) window.location.href = '/sales';
          }}
        />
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
