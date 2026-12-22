'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  type DealItem,
  dealStatusLabels,
  funnelHref,
  moneyLabel,
  salesErrorText,
  stageLabel,
} from '../../lib/sales';
import { useT } from '../i18n';
import { ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import {
  CloseDate,
  MoreDeals,
  NewDealDialog,
  personLabel,
  useContactDeals,
  useMoreFocus,
} from './deals';
import { StageOptions, useFunnels } from './funnels';

interface ChatContact {
  id: string;
  name: string | null;
  customerName?: string | null;
  phone: string | null;
}

/**
 * The contact's deals in the conversation header (10-chat-voice-deals S2, criteria 10-15): a
 * "Negócios" button with the open count, opening a dialog to see, move and create deals. Always
 * in the conversation's company (criterion 11a). Links open a new tab so the chat and its draft
 * stay (break H3).
 */
export function ChatDeals({
  contact,
  companyId,
  userId,
  conversationId,
  open: openProp,
  onOpenChange,
  onCount,
}: {
  contact: ChatContact;
  companyId: string;
  /** The person at the panel, the owner a new deal starts with. */
  userId: string;
  conversationId: string;
  /** Opened from elsewhere (the phone header's "Mais opções", 48-screen-layout 21): no button. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The open deals' count, for the menu item that replaces the button. */
  onCount?: (count: number) => void;
}) {
  const tr = useT();
  // Criterion 10: another person's change to this contact's deals refreshes the count; the
  // count is the server's, over every page (32-chat-deals-ids criterion 1).
  const all = useContactDeals(contact.id);
  const { deals, failed, reload: load } = all;
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const [creating, setCreating] = useState(false);
  const count = all.openTotal;
  useEffect(() => onCount?.(count), [onCount, count]);

  return (
    <>
      {openProp === undefined && (
        <button
          type="button"
          className="chat-deals-button"
          aria-haspopup="dialog"
          aria-label={count ? tr('sales.dealsCountOpen', { count }) : tr('common.deals')}
          onClick={() => setOpen(true)}
        >
          <Icon name="sales" size={16} />
          <span className="chat-deals-word">{tr('common.deals')}</span>
          {count > 0 && (
            <span className="count-badge" aria-hidden="true">
              {count}
            </span>
          )}
        </button>
      )}
      {open && !creating && (
        <DealsDialog
          contact={contact}
          companyId={companyId}
          deals={deals}
          failed={failed}
          reload={load}
          more={all.hasMore ? { busy: all.loadingMore, run: all.more } : null}
          onNew={() => setCreating(true)}
          onClose={() => setOpen(false)}
        />
      )}
      {creating && (
        <NewDealDialog
          companyId={companyId}
          userId={userId}
          contact={contact}
          conversationId={conversationId}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void load();
          }}
        />
      )}
    </>
  );
}

function DealsDialog({
  contact,
  companyId,
  deals,
  failed,
  reload,
  more,
  onNew,
  onClose,
}: {
  contact: ChatContact;
  companyId: string;
  deals: DealItem[] | null;
  failed: boolean;
  reload: () => Promise<void>;
  more: { busy: boolean; run: () => Promise<void> } | null;
  onNew: () => void;
  onClose: () => void;
}) {
  const tr = useT();
  // The funnels of the conversation's company, never of another one of the attendant's (11a).
  const { funnels, reload: reloadFunnels } = useFunnels(companyId);
  const several = (funnels?.length ?? 0) > 1;
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState<Record<string, string>>({});
  const listRef = useRef<HTMLUListElement | null>(null);
  const markMore = useMoreFocus(listRef, deals?.length ?? 0);

  async function move(deal: DealItem, stageId: string) {
    if (stageId === deal.stage.id) return;
    setError(null);
    setMoving((m) => ({ ...m, [deal.id]: stageId }));
    try {
      await api(`/deals/${deal.id}`, { method: 'PATCH', body: { stageId } });
      await reload();
    } catch (err) {
      // Criterion 11: the select goes back to the stage the deal is in.
      const gone =
        err instanceof ApiError && ['stage_gone', 'invalid_stage'].includes(err.code ?? '');
      setError(gone ? salesErrorText(tr, 'stage_gone') : tr('sales.theDealCouldntBeMoved'));
      if (gone) void reloadFunnels();
    } finally {
      setMoving((m) => {
        const { [deal.id]: _, ...rest } = m;
        return rest;
      });
    }
  }

  const title = tr('sales.dealsOfPerson', { person: personLabel(tr, contact) });
  return (
    <Modal label={title} onClose={onClose}>
      <div className="chat-deals">
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose}>
            <Icon name="close" size={18} />
            <span className="sr">{tr('common.close')}</span>
          </button>
        </header>
        <ErrorLine error={error} />
        {failed && (
          <p className="error" role="alert">
            {tr('sales.couldntLoadTheDeals')}{' '}
            <button type="button" onClick={() => void reload()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
        {!deals && !failed && (
          <p className="muted" aria-busy="true">
            {tr('common.loading')}
          </p>
        )}
        {deals && deals.length === 0 && <p className="empty">{tr('sales.noDealsYet')}</p>}
        {deals && deals.length > 0 && (
          <ul className="chat-deal-list" ref={listRef}>
            {deals.map((d) => (
              <li key={d.id}>
                <a href={`/sales/${d.id}`} target="_blank" rel="noopener" className="deal-title">
                  {d.title}
                </a>
                <span className="deal-meta">
                  <span className="deal-value">{moneyLabel(tr, d.valueCents)}</span>
                  {d.status !== 'open' && (
                    <span className={`chip deal-${d.status}`}>
                      {dealStatusLabels(tr)[d.status]}
                    </span>
                  )}
                  <span className="muted">{d.owner ? d.owner.name : tr('sales.noOwner')}</span>
                  {several && d.status === 'open' && (
                    <span className="muted">{d.pipeline.name}</span>
                  )}
                  <CloseDate deal={d} />
                </span>
                {d.status === 'open' && funnels ? (
                  <select
                    aria-label={tr('sales.stageOfD', { d: d.title })}
                    value={moving[d.id] ?? d.stage.id}
                    disabled={d.id in moving}
                    onChange={(e) => void move(d, e.target.value)}
                  >
                    <StageOptions funnels={funnels} current={d.stage} />
                  </select>
                ) : (
                  <span className="chip">{stageLabel(d, several)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {more && <MoreDeals busy={more.busy} onMore={more.run} mark={markMore} />}
        <div className="row-actions">
          <button type="button" className="primary" onClick={onNew}>
            <Icon name="plus" size={16} /> {tr('sales.newDeal')}
          </button>
          <a
            className="button"
            href={funnelHref(companyId, contact.id, deals?.[0]?.pipeline.id)}
            target="_blank"
            rel="noopener"
          >
            {tr('sales.seeAllInThePipeline')}
          </a>
        </div>
      </div>
    </Modal>
  );
}
