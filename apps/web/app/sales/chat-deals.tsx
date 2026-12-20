'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import {
  type Board,
  DEAL_STATUS_LABEL,
  type DealItem,
  type DealPage,
  funnelHref,
  moneyLabel,
  openDealCount,
} from '../../lib/sales';
import { useRealtime } from '../chrome';
import { ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import { NewDealDialog, personLabel } from './deals';

interface ChatContact {
  id: string;
  name: string | null;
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
  conversationId,
}: {
  contact: ChatContact;
  companyId: string;
  conversationId: string;
}) {
  const [deals, setDeals] = useState<DealItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setDeals((await api<DealPage>(`/deals?contactId=${contact.id}`)).items);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [contact.id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Criterion 10: another person's change to this contact's deals refreshes the count.
  useRealtime(
    (e) => {
      if (e.kind === 'deal' && (!e.contactId || e.contactId === contact.id)) void load();
    },
    () => void load(),
  );

  const count = deals ? openDealCount(deals) : 0;

  return (
    <>
      <button
        type="button"
        className="chat-deals-button"
        aria-haspopup="dialog"
        aria-label={count ? `Negócios: ${count} abertos` : 'Negócios'}
        onClick={() => setOpen(true)}
      >
        <Icon name="sales" size={16} />
        <span className="chat-deals-word">Negócios</span>
        {count > 0 && (
          <span className="count-badge" aria-hidden="true">
            {count}
          </span>
        )}
      </button>
      {open && !creating && (
        <DealsDialog
          contact={contact}
          companyId={companyId}
          deals={deals}
          failed={failed}
          reload={load}
          onNew={() => setCreating(true)}
          onClose={() => setOpen(false)}
        />
      )}
      {creating && (
        <NewDealDialog
          companyId={companyId}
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
  onNew,
  onClose,
}: {
  contact: ChatContact;
  companyId: string;
  deals: DealItem[] | null;
  failed: boolean;
  reload: () => Promise<void>;
  onNew: () => void;
  onClose: () => void;
}) {
  const [stages, setStages] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState<Record<string, string>>({});

  // The funnel of the conversation's company, never another one of the attendant's (11a).
  useEffect(() => {
    void api<Board>(`/board?companyId=${companyId}`)
      .then((b) => setStages(b.stages.map((s) => ({ id: s.id, name: s.name }))))
      .catch(() => setStages([]));
  }, [companyId]);

  async function move(deal: DealItem, stageId: string) {
    if (stageId === deal.stage.id) return;
    setError(null);
    setMoving((m) => ({ ...m, [deal.id]: stageId }));
    try {
      await api(`/deals/${deal.id}`, { method: 'PATCH', body: { stageId } });
      await reload();
    } catch {
      // Criterion 11: the select goes back to the stage the deal is in.
      setError('Não foi possível mover o negócio.');
    } finally {
      setMoving((m) => {
        const { [deal.id]: _, ...rest } = m;
        return rest;
      });
    }
  }

  const title = `Negócios de ${personLabel(contact)}`;
  return (
    <Modal label={title} onClose={onClose}>
      <div className="chat-deals">
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose}>
            <Icon name="close" size={18} />
            <span className="sr">Fechar</span>
          </button>
        </header>
        <ErrorLine error={error} />
        {failed && (
          <p className="error" role="alert">
            Não foi possível carregar os negócios.{' '}
            <button type="button" onClick={() => void reload()}>
              Tentar de novo
            </button>
          </p>
        )}
        {!deals && !failed && (
          <p className="muted" aria-busy="true">
            Carregando…
          </p>
        )}
        {deals && deals.length === 0 && <p className="empty">Nenhum negócio ainda.</p>}
        {deals && deals.length > 0 && (
          <ul className="chat-deal-list">
            {deals.map((d) => (
              <li key={d.id}>
                <a href={`/sales/${d.id}`} target="_blank" rel="noopener" className="deal-title">
                  {d.title}
                </a>
                <span className="deal-meta">
                  <span className="deal-value">{moneyLabel(d.valueCents)}</span>
                  {d.status !== 'open' && (
                    <span className={`chip deal-${d.status}`}>{DEAL_STATUS_LABEL[d.status]}</span>
                  )}
                  <span className="muted">{d.owner ? d.owner.name : 'Sem responsável'}</span>
                </span>
                {d.status === 'open' && stages.length > 0 ? (
                  <select
                    aria-label={`Etapa de ${d.title}`}
                    value={moving[d.id] ?? d.stage.id}
                    disabled={d.id in moving}
                    onChange={(e) => void move(d, e.target.value)}
                  >
                    {!stages.some((s) => s.id === d.stage.id) && (
                      <option value={d.stage.id}>{d.stage.name}</option>
                    )}
                    {stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="chip">{d.stage.name}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="row-actions">
          <button type="button" className="primary" onClick={onNew}>
            <Icon name="plus" size={16} /> Novo negócio
          </button>
          <a
            className="button"
            href={funnelHref(companyId, contact.id)}
            target="_blank"
            rel="noopener"
          >
            Ver todos no funil
          </a>
        </div>
      </div>
    </Modal>
  );
}
