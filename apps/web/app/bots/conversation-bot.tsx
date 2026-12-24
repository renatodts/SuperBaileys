'use client';

import { Switch, useToast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { botBlockedText } from '../../lib/bots';
import { api } from '../../lib/client';
import type { ConversationBot as Bot } from '../../lib/types';
import { useT } from '../i18n';

/**
 * "Bot in this conversation" in the chat's contact panel (12-bot-resolve criteria 12, 12a). What to do
 * with the bot after resolving is the person's own choice, in My profile.
 */
export function ConversationBot({
  conversationId,
  bot,
  ownerType,
  onChanged,
}: {
  conversationId: string;
  bot: Bot;
  ownerType: 'none' | 'user' | 'bot';
  onChanged: () => void;
}) {
  const tr = useT();
  const [on, setOn] = useState(!bot.off);
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');
  const say = useToast('success');
  useEffect(() => setOn(!bot.off), [bot.off]);

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    say(null);
    setOn(next);
    try {
      await api(`/conversations/${conversationId}/bot`, { method: 'PUT', body: { on: next } });
      say(tr('common.saved'));
      onChanged();
    } catch {
      setOn(!next);
      setError(tr('common.couldntSaveWhat', { what: tr('bots.botInThisConversation') }));
    } finally {
      setBusy(false);
    }
  }

  const blocked = on ? botBlockedText(tr, bot, ownerType) : null;
  return (
    <div className="bot-switch">
      <Switch
        label={tr('bots.botInThisConversation')}
        description={blocked ?? undefined}
        checked={on}
        busy={busy}
        onChange={(next) => void toggle(next)}
      />
    </div>
  );
}
