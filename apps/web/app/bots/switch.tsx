'use client';

import { useState } from 'react';
import { api } from '../../lib/client';

/** "Não usar bot" (10-bot criterion 30): any member of the company switches it. */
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
