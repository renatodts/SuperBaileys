'use client';

import { Card } from '@superbaileys/ui';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { personLabel } from '../../lib/crm';
import type { PickedContact } from '../../lib/new-deal';
import {
  closeDateLabel,
  type DealItem,
  type DealPage,
  dealStatusLabels,
  hasMoreDeals,
  mergeDealPages,
  moneyLabel,
  stageLabel,
} from '../../lib/sales';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { Icon } from '../visual';
import { useFunnels } from './funnels';
import { NewDealDialog } from './new-deal';

/** The expected close date, marked in words when it has passed (63-sales-pipelines criterion 9). */
export function CloseDate({ deal }: { deal: DealItem }) {
  const tr = useT();
  if (!deal.expectedCloseOn) return null;
  return <span className={deal.late ? 'chip deal-late' : 'muted'}>{closeDateLabel(tr, deal)}</span>;
}

/** A deal's card or row text: title, contact, value, owner. Text only (criterion 36). */
export function DealSummary({
  deal,
  showStage,
}: {
  deal: DealItem;
  /** In a list; `funnel` names it too, in a company with several. */
  showStage?: 'stage' | 'funnel';
}) {
  const tr = useT();
  return (
    <>
      <strong className="deal-title">{deal.title}</strong>
      <span className="muted">{personLabel(tr, deal.contact)}</span>
      <span className="deal-meta">
        <span className="deal-value">{moneyLabel(tr, deal.valueCents)}</span>
        {showStage && <span className="chip">{stageLabel(deal, showStage === 'funnel')}</span>}
        {deal.status !== 'open' && (
          <span className={`chip deal-${deal.status}`}>{dealStatusLabels(tr)[deal.status]}</span>
        )}
        <span className="muted">{deal.owner ? deal.owner.name : tr('sales.noOwner')}</span>
        <CloseDate deal={deal} />
      </span>
    </>
  );
}

/**
 * Every deal of a contact, 50 at a time (32-chat-deals-ids criteria 1-3). Each load fetches pages
 * 1..n and replaces the list, so a deal that moved, closed or was deleted shows as the server has
 * it now; `more()` loads one page further; a realtime `deal` event reloads what is shown. An
 * answer to an older request never replaces a newer one.
 */
export function useContactDeals(contactId: string) {
  const [list, setList] = useState<ReturnType<typeof mergeDealPages> | null>(null);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // pages shown; pages the latest request asked for (a reload during "Carregar mais" keeps it)
  const pages = useRef(1);
  const wanted = useRef(1);
  const latest = useRef(0);

  const load = useCallback(
    async (n: number) => {
      const ticket = ++latest.current;
      wanted.current = n;
      try {
        const got = await Promise.all(
          Array.from({ length: n }, (_, i) =>
            api<DealPage>(`/deals?contactId=${contactId}&page=${i + 1}`),
          ),
        );
        if (ticket !== latest.current) return;
        pages.current = n;
        setList(mergeDealPages(got));
        setFailed(false);
      } catch {
        if (ticket === latest.current) setFailed(true);
      }
    },
    [contactId],
  );

  const reload = useCallback(() => load(wanted.current), [load]);

  useEffect(() => {
    pages.current = 1;
    wanted.current = 1;
    setList(null);
    void load(1);
  }, [load]);

  useRealtime(
    (e) => {
      if (e.kind === 'deal' && (!e.contactId || e.contactId === contactId)) void reload();
    },
    () => void reload(),
  );

  async function more() {
    setLoadingMore(true);
    try {
      await load(pages.current + 1);
    } finally {
      setLoadingMore(false);
    }
  }

  return {
    deals: list?.items ?? null,
    openTotal: list?.openTotal ?? 0,
    hasMore: !!list && hasMoreDeals(list),
    failed,
    loadingMore,
    reload,
    more,
  };
}

/**
 * Where the focus goes after "Carregar mais" (review finding 1): to the first deal the press
 * added, once the list has grown past it, whichever load brought it (a realtime reload can
 * overtake the press). Used by the component that owns the list, which stays mounted when the
 * button goes away.
 */
export function useMoreFocus(list: RefObject<HTMLUListElement | null>, count: number) {
  const from = useRef<number | null>(null);
  useEffect(() => {
    const at = from.current;
    if (at === null || count <= at) return;
    from.current = null;
    list.current?.children[at]?.querySelector<HTMLElement>('a, select, button')?.focus();
  }, [list, count]);
  return () => {
    from.current = list.current?.children.length ?? 0;
  };
}

/**
 * "Carregar mais" under a contact's deals (32-chat-deals-ids criterion 2). It stays focusable while
 * loading: a disabled button would drop the focus to the page (review finding 1).
 */
export function MoreDeals({
  busy,
  onMore,
  mark,
}: {
  busy: boolean;
  onMore: () => Promise<void>;
  mark: () => void;
}) {
  const tr = useT();
  return (
    <p className="more-deals">
      <button
        type="button"
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => {
          if (busy) return;
          mark();
          void onMore();
        }}
      >
        {busy ? tr('common.loading') : tr('common.loadMore')}
      </button>
    </p>
  );
}

/**
 * The deals of a contact (criteria 23, 24): open first, then newest change, each linked to its
 * page; with "Novo negócio" pre-filled with the contact and, from the chat, the conversation.
 */
export function ContactDeals({
  contact,
  userId,
  conversationId,
  onCreated,
  card,
}: {
  contact: PickedContact & { companyId: string };
  /** The person at the panel, the owner a new deal starts with. */
  userId: string;
  conversationId?: string;
  /** The contact page reloads, so "Excluir" goes away (criterion 34). */
  onCreated?: () => void;
  /** The contact page: a "Negócios" card with "Novo negócio" in its header (48-screen-layout 14). */
  card?: boolean;
}) {
  const tr = useT();
  const { deals, failed, hasMore, loadingMore, reload: load, more } = useContactDeals(contact.id);
  const several = (useFunnels(contact.companyId).funnels?.length ?? 0) > 1;
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLUListElement | null>(null);
  const markMore = useMoreFocus(listRef, deals?.length ?? 0);

  const newButton = (
    <button type="button" onClick={() => setCreating(true)}>
      <Icon name="plus" size={16} /> {tr('sales.newDeal')}
    </button>
  );
  const body = (
    <div className="contact-deals">
      {failed && (
        <p className="error" role="alert">
          {tr('sales.couldntLoadTheDeals')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!deals && !failed && (
        <p className="muted" aria-busy="true">
          {tr('common.loading')}
        </p>
      )}
      {deals && deals.length === 0 && <p className="empty">{tr('sales.noDeals')}</p>}
      {deals && deals.length > 0 && (
        <ul className="deal-list" ref={listRef}>
          {deals.map((d) => (
            <li key={d.id}>
              <a href={`/sales/${d.id}`}>
                <DealSummary deal={d} showStage={several ? 'funnel' : 'stage'} />
              </a>
            </li>
          ))}
        </ul>
      )}
      {hasMore && <MoreDeals busy={loadingMore} onMore={more} mark={markMore} />}
      {!card && newButton}
      {creating && (
        <NewDealDialog
          companyId={contact.companyId}
          userId={userId}
          contact={contact}
          {...(conversationId ? { conversationId } : {})}
          onClose={() => setCreating(false)}
          onCreated={() => {
            void load();
            onCreated?.();
          }}
        />
      )}
    </div>
  );
  return card ? (
    <Card title={tr('common.deals')} actions={newButton}>
      {body}
    </Card>
  ) : (
    body
  );
}
