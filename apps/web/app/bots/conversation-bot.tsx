'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { botBlockedText, botOnResolveLabels } from '../../lib/bots';
import { api } from '../../lib/client';
import type { ConversationBot as Bot, BotOnResolve } from '../../lib/types';
import { useT } from '../i18n';

/**
 * "Bot in this conversation" and "When resolving" in the chat's contact panel (12-bot-resolve criteria
 * 12, 12a, 14): the switch writes the conversation, the select the user's own preference.
 */
export function ConversationBot({
  conversationId,
  bot,
  ownerType,
  pref,
  onPrefChange,
  onChanged,
}: {
  conversationId: string;
  bot: Bot;
  ownerType: 'none' | 'user' | 'bot';
  pref: BotOnResolve;
  onPrefChange: (v: BotOnResolve) => void;
  onChanged: () => void;
}) {
  const tr = useT();
  const [on, setOn] = useState(!bot.off);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOn(!bot.off), [bot.off]);

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    setOn(next);
    try {
      await api(`/conversations/${conversationId}/bot`, { method: 'PUT', body: { on: next } });
      onChanged();
    } catch {
      setOn(!next);
      setError(tr('common.couldntSave'));
    } finally {
      setBusy(false);
    }
  }

  async function choose(next: BotOnResolve) {
    const before = pref;
    setError(null);
    onPrefChange(next);
    try {
      await api('/me/preferences', { method: 'PATCH', body: { botOnResolve: next } });
    } catch {
      onPrefChange(before);
      setError(tr('common.couldntSave'));
    }
  }

  const blocked = on ? botBlockedText(tr, bot, ownerType) : null;
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.botInThisConversation')}
        checked={on}
        busy={busy}
        onChange={(next) => void toggle(next)}
      />
      {blocked && <span className="muted">{blocked}</span>}
      <label className="bot-pref">
        {tr('bots.whenResolving')}
        <select value={pref} onChange={(e) => void choose(e.target.value as BotOnResolve)}>
          {(Object.keys(botOnResolveLabels(tr)) as BotOnResolve[]).map((k) => (
            <option key={k} value={k}>
              {botOnResolveLabels(tr)[k]}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
