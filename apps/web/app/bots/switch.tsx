'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';

/**
 * "The bot answers this contact" (11-bot criterion 30): any member of the company switches it. A switch says
 * what happens when it is on, so the stored "off" values are shown turned around.
 */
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
      setError(tr('common.couldntSaveWhat', { what: tr('bots.botAnswersThisContact') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.botAnswersThisContact')}
        description={tr('bots.offOnlyPeopleAnswer')}
        checked={!disabled}
        busy={busy}
        onChange={(on) => void toggle(!on)}
      />
    </div>
  );
}

/**
 * "AI can change this contact" (34-ai-extra-tools criteria 8, 8a): any member of the company.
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
      setError(tr('common.couldntSaveWhat', { what: tr('bots.aiCanChangeThisContact') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.aiCanChangeThisContact')}
        description={
          companyOn ? tr('bots.savesFieldsAndTags') : tr('bots.turnedOffForTheWholeCompany')
        }
        checked={companyOn && !off}
        busy={busy}
        disabled={!companyOn}
        onChange={(on) => void toggle(!on)}
      />
    </div>
  );
}

/** "Send to AI" (93-privacy criterion 30): any member of the company. */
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
      setError(tr('common.couldntSaveWhat', { what: tr('privacy.sendToAi') }));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-switch">
      <Switch
        label={tr('privacy.sendToAi')}
        description={tr('privacy.sendToAiAbout')}
        checked={!off}
        busy={busy}
        onChange={(on) => void toggle(!on)}
      />
    </div>
  );
}
