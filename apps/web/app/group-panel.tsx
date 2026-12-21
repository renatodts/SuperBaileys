'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/client';
import { participantsLabel } from '../lib/groups';
import type { GroupPanel as GroupPanelData } from '../lib/types';
import { useRealtime } from './chrome';
import { GroupBotSection } from './group-bot';
import { Icon } from './visual';

const ADMIN_LABEL: Record<GroupPanelData['participants'][number]['admin'], string | null> = {
  superadmin: 'admin',
  admin: 'admin',
  member: null,
};

/**
 * The group beside a conversation (24-wa-groups criterion 19): name, description and
 * participants, admins first; a participant who is a CRM contact links to the contact.
 */
export function GroupPanel({
  conversationId,
  onClose,
}: {
  conversationId: string;
  onClose: () => void;
}) {
  const [group, setGroup] = useState<GroupPanelData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroup(await api<GroupPanelData>(`/conversations/${conversationId}/group`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [conversationId]);

  useEffect(() => {
    setGroup(null);
    void load();
  }, [load]);

  // A group update publishes `conversation` for its conversation (criterion 23).
  useRealtime(
    (e) => {
      if (e.conversationId === conversationId && e.kind === 'conversation') void load();
    },
    () => void load(),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="contact-panel" aria-label="Grupo">
      <header>
        <h2>Grupo</h2>
        <button type="button" className="icon-button" onClick={onClose}>
          <Icon name="close" size={18} />
          <span className="sr">Fechar</span>
        </button>
      </header>
      {failed && (
        <p className="error" role="alert">
          Não foi possível carregar o grupo.{' '}
          <button type="button" onClick={() => void load()}>
            Tentar de novo
          </button>
        </p>
      )}
      {!group && !failed && (
        <p className="muted" aria-busy="true">
          Carregando…
        </p>
      )}
      {group && (
        <>
          <div className="panel-who">
            <strong>{group.subject || 'Grupo'}</strong>
            <span className="muted">{participantsLabel(group.size)}</span>
          </div>
          {group.description && <p className="group-description">{group.description}</p>}
          <GroupBotSection
            conversationId={conversationId}
            group={group}
            onSaved={() => void load()}
          />
          <section aria-label="Participantes do grupo">
            <h3>Participantes</h3>
            {group.participants.length === 0 ? (
              <p className="muted">Nenhum participante conhecido ainda.</p>
            ) : (
              <ul className="participants">
                {group.participants.map((p) => (
                  <li key={p.jid}>
                    <span className="who">
                      {p.contactId ? <a href={`/contacts/${p.contactId}`}>{p.name}</a> : p.name}
                      {p.phone && p.phone !== p.name && <span className="muted"> {p.phone}</span>}
                    </span>
                    {ADMIN_LABEL[p.admin] && <span className="tag">{ADMIN_LABEL[p.admin]}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
