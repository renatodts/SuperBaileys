// Who is viewing a conversation and the customer typing (57-inbox-replies S3, S4). Pure rules.

import type { Translate } from './i18n';

export type Typing = 'composing' | 'recording' | 'paused';

/** The open chat tells the api it is being looked at this often. */
export const VIEWING_BEAT_MS = 20_000;
/** With no pointer, key, scroll or touch for this long, nobody is looking (criterion 25). */
export const IN_USE_MS = 5 * 60_000;
/** A typing sign with nothing after it is over (criterion 19). */
export const TYPING_SHOWN_MS = 20_000;

/** Whether somebody is at this page: the tab is visible and was used in the last minutes. */
export const inUse = (s: { visible: boolean; lastUsedAt: number; now: number }): boolean =>
  s.visible && s.now - s.lastUsedAt < IN_USE_MS;

/** "Ana is viewing", "Ana and Bruno are viewing", "Ana, Bruno and 2 more are viewing". */
export function viewersText(tr: Translate, names: readonly string[]): string | null {
  const [a, b] = names;
  if (!a) return null;
  if (!b) return tr('inbox.aIsViewing', { a });
  if (names.length === 2) return tr('inbox.aAndBAreViewing', { a, b });
  return tr('inbox.aBAndNamesMoreAre', { a, b, names: names.length - 2 });
}

export function typingText(tr: Translate, state: Typing | null): string | null {
  if (state === 'composing') return tr('inbox.typing');
  if (state === 'recording') return tr('inbox.recordingAudio');
  return null;
}
