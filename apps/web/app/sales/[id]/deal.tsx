'use client';

import { Bone, Card, Menu, Skeleton, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { personLabel } from '../../../lib/crm';
import { dateText } from '../../../lib/dates';
import { moneyLabel } from '../../../lib/money';
import { closingNotes } from '../../../lib/sale';
import {
  type DealDetail,
  type DealStatus,
  dealStatusLabels,
  ownerLabel,
  salesErrorText,
} from '../../../lib/sales';
import type { Me } from '../../../lib/types';
import { TopBar, useRealtime } from '../../chrome';
import { useT } from '../../i18n';
import { CardBones, FactBones } from '../../skeletons';
import { ConfirmDialog, EmptyState, ErrorLine, Hint, Modal } from '../../ui';
import { Icon } from '../../visual';
import { DataCard } from './data';
import { History } from './history';
import { ProductsCard } from './products';
import { checkBeforeWinning, NextStep, NotesDialog, useSale } from './step';

/** The deal as it is now, read again when it changes. */
export function useDeal(id: string) {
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

  useRealtime((e) => {
    if (e.kind === 'deal' && (!e.dealId || e.dealId === id)) void load();
  }, reload);
  return { deal: missing ? null : deal, missing, failed, version, reload };
}

/** What is said while there is no deal to show. */
export function DealNotice({ read }: { read: ReturnType<typeof useDeal> }) {
  const tr = useT();
  if (read.missing) return <EmptyState icon="sales" title={tr('sales.dealNotFound')} />;
  if (read.failed) {
    return (
      <p className="error" role="alert">
        {tr('sales.couldntLoadTheDeal')}{' '}
        <button type="button" onClick={read.reload}>
          {tr('common.tryAgain')}
        </button>
      </p>
    );
  }
  if (read.deal) return null;
  return (
    <Skeleton>
      <header className="deal-head">
        <div className="deal-head-text">
          <h1>
            <Bone w={240} />
          </h1>
          <p className="deal-head-facts">
            <Bone w={110} />
            <Bone w={90} />
            <Bone w={120} />
          </p>
        </div>
        <div className="deal-head-worth">
          <Bone w={60} />
          <strong className="deal-worth">
            <Bone w={120} />
          </strong>
        </div>
      </header>
      <div className="next-step">
        <h2>
          <Bone w={180} />
        </h2>
        <div className="step-stage">
          <Bone w={48} />
          <Bone kind="field" w={200} />
        </div>
        <div className="row-actions step-actions">
          <Bone kind="button" w={130} />
          <Bone kind="button" w={150} />
        </div>
      </div>
      <div className="deal-grid">
        <CardBones>
          <p className="muted">
            <Bone w={190} />
          </p>
          <Bone kind="button" w={140} />
        </CardBones>
        <CardBones action={70}>
          <FactBones n={2} list="field-list" />
        </CardBones>
      </div>
    </Skeleton>
  );
}

/** The deal page: what it is worth, its one next step, then what it is made of (85-deal-page). */
export function DealView({ me, id }: { me: Me; id: string }) {
  const tr = useT();
  const read = useDeal(id);
  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page deal-page">
        <p>
          <a
            href={read.deal?.status === 'won' ? '/sales?tab=closed' : '/sales'}
            className="back-link"
          >
            <Icon name="back" size={16} /> {tr('sales.sales')}
          </a>
        </p>
        <DealNotice read={read} />
        {read.deal && (
          <DealBody
            deal={read.deal}
            version={read.version}
            severalCompanies={me.companies.length > 1}
            reload={read.reload}
          />
        )}
      </main>
    </div>
  );
}

function useAction(reload: () => void) {
  const tr = useT();
  const setError = useToast('error');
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
  return { busy, run };
}

/** In a panel it leaves out the history and what deletes it, and beside a conversation also what that shows. */
export function DealBody({
  deal,
  version,
  severalCompanies = false,
  conversationId,
  beside = conversationId !== undefined,
  reload,
}: {
  deal: DealDetail;
  version: number;
  severalCompanies?: boolean;
  /** In a panel beside a conversation or over a list (92-sales-tabs criterion 9). */
  beside?: boolean;
  /** The conversation the deal is shown beside (88-chat-sales-panel criterion 12). */
  conversationId?: string;
  reload: () => void;
}) {
  const tr = useT();
  const inChat = conversationId !== undefined;
  const apart = beside ? { target: '_blank', rel: 'noopener' } : {};
  const Title = beside ? 'h2' : 'h1';
  const { busy, run } = useAction(reload);
  const [losing, setLosing] = useState<DealStatus | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const patch = (body: Record<string, unknown>) =>
    run(() => api(`/deals/${deal.id}`, { method: 'PATCH', body }));
  // from what the person saw: a sale closed meanwhile by somebody else is not undone unasked
  const turn = (status: DealStatus, more: object = {}, from = deal.status) =>
    patch({ status, from, ...more });
  // 70-store-sale-link: the sale in the store, and what to say before the deal changes it
  const read = useSale(deal, version, reload, conversationId);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState<{ to: 'won' | 'open'; notes: string[] } | null>(null);
  const winning = asking?.to === 'won';
  const hasProducts = deal.products.store !== null || deal.products.items.length > 0;
  const closing = closingNotes(tr, deal, read.sale, read.order);
  async function win() {
    // back to a sale that is paid: what the store sells now changes nothing in it
    if (read.order) return void (await turn('won'));
    setChecking(true);
    const notes = await checkBeforeWinning(tr, deal);
    setChecking(false);
    if (notes.length > 0) setAsking({ to: 'won', notes });
    else await turn('won');
  }
  const reopen = () =>
    closing.length > 0 ? setAsking({ to: 'open', notes: closing }) : void turn('open');
  const more = [
    ...(deal.status === 'won'
      ? [
          {
            id: 'reopen',
            label: tr('sales.reopen'),
            disabled: busy || read.reading,
            onSelect: reopen,
          },
        ]
      : []),
    ...(deal.status === 'won' && !read.step.actions.includes('lose')
      ? [
          {
            id: 'lose',
            label: tr('sales.markAsLost'),
            disabled: busy || read.reading,
            onSelect: () => setLosing(deal.status),
          },
        ]
      : []),
    ...(deal.canDelete && !beside
      ? [
          {
            id: 'delete',
            label: tr('sales.deleteDeal'),
            danger: true,
            icon: <Icon name="trash" size={16} />,
            onSelect: () => setDeleting(true),
          },
        ]
      : []),
  ];

  return (
    <>
      <header className="deal-head">
        <div className="deal-head-text">
          <Title>{deal.title}</Title>
          <p className="deal-head-facts">
            {!inChat && (
              <a href={`/contacts/${deal.contact.id}`} {...apart}>
                {personLabel(tr, deal.contact)}
              </a>
            )}
            <span>
              {deal.owner
                ? tr('proposal.dealOwner', { name: ownerLabel(tr, deal.owner) })
                : ownerLabel(tr, null)}
            </span>
            <span>{tr('dealPage.since', { date: dateText(tr, deal.createdAt) })}</span>
            {severalCompanies && <span>{deal.company.name}</span>}
            {deal.conversationId && !inChat && (
              <a href={`/?c=${deal.conversationId}`} {...apart}>
                {tr('sale.openConversation')}
              </a>
            )}
            {beside && (
              <a href={`/sales/${deal.id}`} target="_blank" rel="noopener">
                {tr('chatPanel.openPage')}
              </a>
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
        newTab={beside}
        {...(inChat ? { conversationId } : {})}
        page={{
          busy,
          checking,
          onStage: (stageId) => void patch({ stageId }),
          onClose: () => void win(),
          onLose: () => setLosing(deal.status),
          onReopen: reopen,
          onProducts: () => setEditing(true),
        }}
      />

      <div className={hasProducts ? 'deal-grid' : undefined}>
        <ProductsCard
          deal={deal}
          sale={read.sale}
          editing={editing}
          onEditing={setEditing}
          reload={reload}
        />
        <DataCard deal={deal} newTab={beside} reload={reload} />
      </div>
      {!beside && (
        <Card title={tr('sales.history')}>
          <History dealId={deal.id} version={version} />
        </Card>
      )}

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
            if (ok) window.location.href = deal.status === 'won' ? '/sales?tab=closed' : '/sales';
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
            await turn(asking.to);
            setAsking(null);
          }}
        />
      )}
      {losing && (
        <LostDialog
          notes={closing}
          onClose={() => setLosing(null)}
          onConfirm={async (reason) => {
            const ok = await turn('lost', reason ? { lostReason: reason } : {}, losing);
            if (ok) setLosing(null);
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
