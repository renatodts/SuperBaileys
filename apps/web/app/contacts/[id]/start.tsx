'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { ContactDetail } from '../../../lib/crm';
import { numbersHref } from '../../../lib/numbers';
import { useNumbers } from '../../chrome';
import { rich, useT } from '../../i18n';
import { ErrorLine, Modal } from '../../ui';
import { Icon } from '../../visual';
import { errorOf } from '../tags';

/**
 * "Start conversation" (61-crm-tools S1): opens the chat of this contact on one of the workspace's
 * numbers. Nothing is sent; the attendant writes the first message in the inbox.
 */
export function StartConversation({ contact }: { contact: ContactDetail }) {
  const tr = useT();
  const { numbers } = useNumbers();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [holder, setHolder] = useState<string | null>(null);
  if (!contact.phone && !contact.onWhatsApp) return null;
  const latest = contact.conversations[0];
  // with a conversation open on a number, only the others start one (95-ux-review criterion 5)
  const usable = (numbers ?? []).filter(
    (n) =>
      n.workspace.id === contact.workspace.id &&
      n.desiredState === 'running' &&
      n.status === 'connected' &&
      !contact.conversations.some((c) => c.number.id === n.id),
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
      setError(errorOf(tr, err));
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
          <a href={`/contacts/${holder}`}>{tr('contacts.openTheOtherContact')}</a>
        </p>
      )}
    </>
  );
  return (
    <div className="start-conversation">
      {latest && (
        <a className="button primary" href={`/?c=${latest.id}`}>
          <Icon name="chat" />
          {tr('contacts.openConversation')}
        </a>
      )}
      {(!latest || usable.length > 0) && (
        <button
          type="button"
          className={latest ? undefined : 'primary'}
          disabled={busy || usable.length === 0}
          onClick={press}
        >
          {!latest && <Icon name="chat" />}
          {busy
            ? tr('contacts.opening')
            : latest
              ? tr('contacts.startOnAnotherNumber')
              : tr('contacts.startConversation')}
        </button>
      )}
      {!latest && numbers && usable.length === 0 && (
        <p className="muted">
          {rich(
            tr,
            'contacts.connectOneOfTheWorkspacesNumbers',
            {},
            { a: (c) => <a href={numbersHref(contact.workspace.id)}>{c}</a> },
          )}
        </p>
      )}
      {!choosing && problem}
      {choosing && (
        <Modal
          label={tr('contacts.startConversation')}
          title={tr('contacts.startConversation')}
          onClose={() => setChoosing(false)}
          footer={
            <>
              <button
                type="button"
                className="primary"
                disabled={busy || !picked}
                onClick={() => void start(picked)}
              >
                {busy ? tr('contacts.opening') : tr('contacts.openConversation')}
              </button>
              <button type="button" onClick={() => setChoosing(false)}>
                {tr('common.cancel')}
              </button>
            </>
          }
        >
          <div className="stack">
            <label>
              {tr('contacts.workspaceNumber')}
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
