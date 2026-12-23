'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';

/** "Don't use bot" (11-bot criterion 30): any member of the company switches it. */
export function BotSwitch({
  contactId,
  disabled,
  onChanged,
}: {
  contactId: string;
  disabled: boolean;
  onChanged: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { botDisabled: next } });
      onChanged();
    } catch {
      setError(tr('common.couldntSaveWhat', { what: tr('bots.dontUseBot') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.dontUseBot')}
        description={tr('bots.theBotNeverAnswersThisContact')}
        checked={disabled}
        busy={busy}
        onChange={(next) => void toggle(next)}
      />
    </div>
  );
}

/**
 * "AI doesn't change this contact" (34-ai-extra-tools criteria 8, 8a): any member of the company.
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
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { aiAutofillOff: next } });
      onChanged();
    } catch {
      setError(tr('common.couldntSaveWhat', { what: tr('bots.aiDoesntChangeThisContact') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.aiDoesntChangeThisContact')}
        description={
          companyOn ? tr('bots.theBotKeepsAnsweringButThe') : tr('bots.turnedOffForTheWholeCompany')
        }
        checked={off || !companyOn}
        busy={busy}
        disabled={!companyOn}
        onChange={(next) => void toggle(next)}
      />
    </div>
  );
}

/** "Don't send to AI" (93-privacy criterion 30): any member of the company. */
export function AiOffSwitch({
  contactId,
  off,
  onChanged,
}: {
  contactId: string;
  off: boolean;
  onChanged: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { aiOff: next } });
      onChanged();
    } catch {
      setError(tr('common.couldntSaveWhat', { what: tr('privacy.aiOff') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('privacy.aiOff')}
        description={tr('privacy.aiOffAbout')}
        checked={off}
        busy={busy}
        onChange={(next) => void toggle(next)}
      />
    </div>
  );
}
