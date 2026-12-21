'use client';

import { Switch } from '@superbaileys/ui';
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
      <Switch
        label="Não usar bot"
        description="O bot nunca responde a este contato."
        checked={disabled}
        busy={busy}
        onChange={(next) => void toggle(next)}
      />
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
      <Switch
        label="IA não altera este contato"
        description={
          companyOn
            ? 'O bot continua respondendo, mas a IA não salva campos nem mexe em etiquetas.'
            : 'Desligado para toda a empresa em Bots › Agentes de IA.'
        }
        checked={off || !companyOn}
        busy={busy}
        disabled={!companyOn}
        onChange={(next) => void toggle(next)}
      />
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
