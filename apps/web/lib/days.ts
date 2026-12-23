import { dateText } from './dates';
import type { Translate } from './i18n';

// The days of a conversation (95-ux-review criterion 3), in the time zone of who reads it.

const dayOf = (at: string) => new Date(at).toDateString();

/** Whether a message starts a day, after the one above it. */
export const startsDay = (at: string, before: string | undefined): boolean =>
  before === undefined || dayOf(at) !== dayOf(before);

/** "Today", "Yesterday" or the date, on the line above a day's first message. */
export function dayLabel(tr: Translate, at: string, now = new Date()): string {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayOf(at) === now.toDateString()) return tr('chat.today');
  if (dayOf(at) === yesterday.toDateString()) return tr('chat.yesterday');
  return dateText(tr, at);
}
