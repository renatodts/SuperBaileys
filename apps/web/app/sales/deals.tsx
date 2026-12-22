'use client';

import { Card } from '@superbaileys/ui';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { type ContactPage, contactName, phoneLabel } from '../../lib/crm';
import {
  closeDateLabel,
  DEAL_STATUS_LABEL,
  type DealItem,
  type DealPage,
  hasMoreDeals,
  keepPlace,
  mergeDealPages,
  moneyLabel,
  parseMoney,
  salesErrorText,
  stageLabel,
} from '../../lib/sales';
import { useRealtime } from '../chrome';
import { ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import { useFunnels } from './funnels';

/** A contact's name, or its phone when it has none. */
export const personLabel = (c: { name: string | null; phone: string | null }) =>
  c.name?.trim() ? contactName(c.name) : phoneLabel(c.phone);

/** The expected close date, marked in words when it has passed (63-sales-pipelines criterion 9). */
export function CloseDate({ deal }: { deal: DealItem }) {
  if (!deal.expectedCloseOn) return null;
  return <span className={deal.late ? 'chip deal-late' : 'muted'}>{closeDateLabel(deal)}</span>;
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
  return (
    <>
      <strong className="deal-title">{deal.title}</strong>
      <span className="muted">{personLabel(deal.contact)}</span>
      <span className="deal-meta">
        <span className="deal-value">{moneyLabel(deal.valueCents)}</span>
        {showStage && <span className="chip">{stageLabel(deal, showStage === 'funnel')}</span>}
        {deal.status !== 'open' && (
          <span className={`chip deal-${deal.status}`}>{DEAL_STATUS_LABEL[deal.status]}</span>
        )}
        <span className="muted">{deal.owner ? deal.owner.name : 'Sem responsável'}</span>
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
        {busy ? 'Carregando…' : 'Carregar mais'}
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
  contact: { id: string; name: string | null; phone: string | null; companyId: string };
  /** The person at the panel, the owner a new deal starts with. */
  userId: string;
  conversationId?: string;
  /** The contact page reloads, so "Excluir" goes away (criterion 34). */
  onCreated?: () => void;
  /** The contact page: a "Negócios" card with "Novo negócio" in its header (48-screen-layout 14). */
  card?: boolean;
}) {
  const { deals, failed, hasMore, loadingMore, reload: load, more } = useContactDeals(contact.id);
  const several = (useFunnels(contact.companyId).funnels?.length ?? 0) > 1;
  const [creating, setCreating] = useState(false);
  const listRef = useRef<HTMLUListElement | null>(null);
  const markMore = useMoreFocus(listRef, deals?.length ?? 0);

  const newButton = (
    <button type="button" onClick={() => setCreating(true)}>
      <Icon name="plus" size={16} /> Novo negócio
    </button>
  );
  const body = (
    <div className="contact-deals">
      {failed && (
        <p className="error" role="alert">
          Não foi possível carregar os negócios.{' '}
          <button type="button" onClick={() => void load()}>
            Tentar de novo
          </button>
        </p>
      )}
      {!deals && !failed && (
        <p className="muted" aria-busy="true">
          Carregando…
        </p>
      )}
      {deals && deals.length === 0 && <p className="empty">Nenhum negócio</p>}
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
            setCreating(false);
            void load();
            onCreated?.();
          }}
        />
      )}
    </div>
  );
  return card ? (
    <Card title="Negócios" actions={newButton}>
      {body}
    </Card>
  ) : (
    body
  );
}

interface PickedContact {
  id: string;
  name: string | null;
  phone: string | null;
}

/**
 * "Novo negócio" (criteria 7, 25): from the board the person picks a contact of the company;
 * from a contact or the chat it comes filled in, with the contact's name (or phone) as title.
 */
export function NewDealDialog({
  companyId,
  userId,
  contact,
  conversationId,
  pipelineId: onScreen,
  onClose,
  onCreated,
}: {
  companyId: string;
  userId: string;
  contact?: PickedContact;
  conversationId?: string;
  /** The funnel on screen, where the form starts (63-sales-pipelines criterion 8). */
  pipelineId?: string | undefined;
  onClose: () => void;
  onCreated: (id: string, pipelineId: string) => void;
}) {
  const [picked, setPicked] = useState<PickedContact | null>(contact ?? null);
  const [title, setTitle] = useState(contact ? personLabel(contact) : '');
  const [value, setValue] = useState('');
  // reading the funnels creates the first one (criterion 26)
  const { funnels, reload } = useFunnels(companyId);
  const [want, setWant] = useState<{ pipelineId?: string | undefined; stageId?: string }>({
    pipelineId: onScreen,
  });
  const place = keepPlace(funnels ?? [], want);
  const stages = funnels?.find((p) => p.id === place.pipelineId)?.stages ?? [];
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [ownerId, setOwnerId] = useState(userId);
  const [closeOn, setCloseOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<{ id: string; name: string }[]>(`/companies/${companyId}/assignees`)
      .then(setPeople)
      .catch(() => setPeople([]));
  }, [companyId]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!picked) return setError('Escolha o contato.');
    if (!title.trim()) return setError('Dê um título ao negócio.');
    const money = parseMoney(value);
    if (!money.ok) return setError('Valor inválido. Use, por exemplo, 1.234,56.');
    setBusy(true);
    try {
      const res = await api<{ id: string }>('/deals', {
        method: 'POST',
        body: {
          contactId: picked.id,
          title: title.trim(),
          valueCents: money.cents,
          ...(conversationId ? { conversationId } : {}),
          // without the list of funnels, still the one the form was opened from
          ...(place.stageId ? place : onScreen ? { pipelineId: onScreen } : {}),
          // without the list of people, the api keeps the person as the owner
          ...(people.length > 0 ? { ownerUserId: ownerId || null } : {}),
          expectedCloseOn: closeOn || null,
        },
      });
      onCreated(res.id, place.pipelineId);
    } catch (err) {
      // the stage or funnel may be gone: show the ones there are now, keeping what was typed
      void reload();
      setError(
        err instanceof ApiError ? salesErrorText(err.code, err.body) : salesErrorText(undefined),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="Novo negócio" onClose={onClose}>
      <form className="deal-form" onSubmit={(e) => void save(e)}>
        <h2>Novo negócio</h2>
        {contact ? (
          <p className="muted">
            Contato: <strong>{personLabel(contact)}</strong>
          </p>
        ) : (
          <ContactPicker
            companyId={companyId}
            picked={picked}
            onPick={(c) => {
              setPicked(c);
              if (!title.trim()) setTitle(personLabel(c));
            }}
          />
        )}
        <label>
          Título
          <input
            value={title}
            maxLength={120}
            required
            onChange={(e) => setTitle(e.target.value)}
          />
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
        {funnels && funnels.length > 1 && (
          <label>
            Funil
            <select
              value={place.pipelineId}
              onChange={(e) => setWant({ pipelineId: e.target.value })}
            >
              {funnels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {stages.length > 0 && (
          <label>
            Etapa
            <select
              value={place.stageId}
              onChange={(e) => setWant({ pipelineId: place.pipelineId, stageId: e.target.value })}
            >
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {people.length > 0 && (
          <label>
            Responsável
            <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">Sem responsável</option>
              {people.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Previsão de fechamento
          <input type="date" value={closeOn} onChange={(e) => setCloseOn(e.target.value)} />
        </label>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={busy}>
            Criar negócio
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ContactPicker({
  companyId,
  picked,
  onPick,
}: {
  companyId: string;
  picked: PickedContact | null;
  onPick: (c: PickedContact) => void;
}) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<PickedContact[] | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ companyId });
      if (q.trim()) p.set('q', q.trim());
      void api<ContactPage>(`/contacts?${p}`)
        .then((r) => setFound(r.items.slice(0, 8)))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, companyId]);

  return (
    <fieldset className="contact-picker">
      <legend>Contato</legend>
      {picked && (
        <p>
          <strong>{personLabel(picked)}</strong>{' '}
          <span className="muted">{phoneLabel(picked.phone)}</span>
        </p>
      )}
      <input
        type="search"
        aria-label="Buscar contato"
        placeholder="Buscar por nome ou telefone"
        value={q}
        maxLength={100}
        onChange={(e) => setQ(e.target.value)}
      />
      {found && found.length === 0 && <p className="muted">Nenhum contato encontrado.</p>}
      {found && found.length > 0 && (
        <ul className="picker-list">
          {found.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-pressed={picked?.id === c.id}
                onClick={() => onPick({ id: c.id, name: c.name, phone: c.phone })}
              >
                {contactName(c.name)} <span className="muted">{phoneLabel(c.phone)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
