import { numberText } from './dates';
import type { MessageKey, Translate } from './i18n';

// Removing a WhatsApp number (128-remove-number, AD-148): what its dialog says.

export interface NumberRemovalPreview {
  label: string;
  phone: string | null;
  counts: { conversations: number; open: number; messages: number; files: number };
  uses: {
    bot: string | null;
    department: string | null;
    webhooks: { name: string; flow: string }[];
    store: boolean;
  };
}

/** What is deleted for good, one line for each kind there is; empty without history (criterion 14). */
export function removedLines(tr: Translate, c: NumberRemovalPreview['counts']): string[] {
  const line = (key: MessageKey, n: number) =>
    n > 0 ? [tr(key, { n, count: numberText(tr, n), openCount: numberText(tr, c.open) })] : [];
  return [
    ...line(
      c.open > 0 ? 'numbers.removedConversationsOpen' : 'numbers.removedConversations',
      c.conversations,
    ),
    ...line('numbers.removedMessages', c.messages),
    ...line('numbers.removedFiles', c.files),
  ];
}

/** What uses the number and stops, by name. */
export function stoppedLines(tr: Translate, u: NumberRemovalPreview['uses']): string[] {
  return [
    ...(u.bot ? [tr('numbers.stopsBot', { name: u.bot })] : []),
    ...(u.department ? [tr('numbers.stopsDepartment', { name: u.department })] : []),
    ...u.webhooks.map((w) => tr('numbers.stopsWebhook', { name: w.name, flow: w.flow })),
    ...(u.store ? [tr('numbers.stopsStore')] : []),
  ];
}
