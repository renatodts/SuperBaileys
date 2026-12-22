'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { ContactDetail } from '../../../lib/crm';
import { useNumbers } from '../../chrome';
import { ErrorLine, Modal } from '../../ui';
import { Icon } from '../../visual';
import { errorOf } from '../tags';

/**
 * "Iniciar conversa" (61-crm-tools S1): opens the chat of this contact on one of the company's
 * numbers. Nothing is sent; the attendant writes the first message in the inbox.
 */
export function StartConversation({ contact }: { contact: ContactDetail }) {
  const { numbers } = useNumbers();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [holder, setHolder] = useState<string | null>(null);
  if (!contact.phone && !contact.onWhatsApp) return null;
  const usable = (numbers ?? []).filter(
    (n) =>
      n.company.id === contact.company.id &&
      n.desiredState === 'running' &&
      n.status === 'connected',
  );

  async function start(numberId: string) {
    setBusy(true);
    setError(null);
    setHolder(null);
    try {
      const r = await api<{ id: string }>(`/contacts/${contact.id}/conversations`, {
        method: 'POST',
        body: { numberId },
      });
      window.location.href = `/?c=${r.id}`;
    } catch (err) {
      setError(errorOf(err));
      if (err instanceof ApiError && err.code === 'contact_exists') {
        setHolder(String(err.body.contactId ?? ''));
      }
      setBusy(false);
    }
  }

  function press() {
    const only = usable.length === 1 ? usable[0] : undefined;
    setError(null);
    setHolder(null);
    if (only) void start(only.id);
    else {
      setPicked(usable[0]?.id ?? '');
      setChoosing(true);
    }
  }

  const problem = (
    <>
      <ErrorLine error={error} />
      {holder && (
        <p>
          <a href={`/contacts/${holder}`}>Abrir o outro contato</a>
        </p>
      )}
    </>
  );
  return (
    <div className="start-conversation">
      <button
        type="button"
        className="primary"
        disabled={busy || usable.length === 0}
        onClick={press}
      >
        <Icon name="chat" />
        {busy ? 'Abrindo…' : 'Iniciar conversa'}
      </button>
      {numbers && usable.length === 0 && (
        <p className="muted">
          Conecte um número da empresa em <a href="/numbers">Números</a> para iniciar a conversa.
        </p>
      )}
      {!choosing && problem}
      {choosing && (
        <Modal
          label="Iniciar conversa"
          title="Iniciar conversa"
          onClose={() => setChoosing(false)}
          footer={
            <>
              <button
                type="button"
                className="primary"
                disabled={busy || !picked}
                onClick={() => void start(picked)}
              >
                {busy ? 'Abrindo…' : 'Abrir conversa'}
              </button>
              <button type="button" onClick={() => setChoosing(false)}>
                Cancelar
              </button>
            </>
          }
        >
          <div className="stack">
            <label>
              Número da empresa
              <select value={picked} onChange={(e) => setPicked(e.target.value)}>
                {usable.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </select>
            </label>
            {problem}
          </div>
        </Modal>
      )}
    </div>
  );
}
