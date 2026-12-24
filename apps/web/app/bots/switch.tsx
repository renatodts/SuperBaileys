'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';

/**
 * "The bot answers this contact" (11-bot criterion 30): any member of the workspace switches it. A switch says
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
  const say = useToast('success');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    say(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { botDisabled: next } });
      say(tr('common.saved'));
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
 * "AI can change this contact" (34-ai-extra-tools criteria 8, 8a): any member of the workspace.
 * Shown disabled while the workspace turned auto-fill off; the contact's own value is kept.
 */
export function AiAutofillSwitch({
  contactId,
  off,
  workspaceOn,
  onChanged,
}: {
  contactId: string;
  off: boolean;
  workspaceOn: boolean;
  onChanged: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');
  const say = useToast('success');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    say(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { aiAutofillOff: next } });
      say(tr('common.saved'));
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
          workspaceOn ? tr('bots.savesFieldsAndTags') : tr('bots.turnedOffForTheWholeWorkspace')
        }
        checked={workspaceOn && !off}
        busy={busy}
        disabled={!workspaceOn}
        onChange={(on) => void toggle(!on)}
      />
    </div>
  );
}

/** "Send to AI" (93-privacy criterion 30): any member of the workspace. */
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
  const say = useToast('success');
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    say(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { aiOff: next } });
      say(tr('common.saved'));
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
