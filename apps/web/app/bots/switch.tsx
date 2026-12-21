'use client';

import { useState } from 'react';
import { api } from '../../lib/client';

/** "Não usar bot" (11-bot criterion 30): any member of the company switches it. */
export function BotSwitch({
  contactId,
  disabled,
  onChanged,
}: {
  contactId: string;
  disabled: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { botDisabled: next } });
      onChanged();
    } catch {
      setError('Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <label className="check">
        <input
          type="checkbox"
          checked={disabled}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Não usar bot
      </label>
      <span className="muted">O bot nunca responde a este contato.</span>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * "IA não altera este contato" (34-ai-extra-tools criteria 8, 8a): any member of the company.
 * Shown disabled while the company turned auto-fill off; the contact's own value is kept.
 */
export function AiAutofillSwitch({
  contactId,
  off,
  companyOn,
  onChanged,
}: {
  contactId: string;
  off: boolean;
  companyOn: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { aiAutofillOff: next } });
      onChanged();
    } catch {
      setError('Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <label className="check">
        <input
          type="checkbox"
          checked={off || !companyOn}
          disabled={busy || !companyOn}
          onChange={(e) => void toggle(e.target.checked)}
        />
        IA não altera este contato
      </label>
      <span className="muted">
        {companyOn
          ? 'O bot continua respondendo, mas a IA não salva campos nem mexe em etiquetas.'
          : 'Desligado para toda a empresa em Bots › Agentes de IA.'}
      </span>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
