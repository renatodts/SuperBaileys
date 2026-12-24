// Special messages in the bubble (62-special-messages). Pure, covered by test/special.test.ts.

import { dateTimeText } from './dates';
import type { Translate } from './i18n';

export interface MenuAction {
  type: 'reply' | 'url' | 'call' | 'copy';
  text: string;
  value?: string;
}

export interface MenuCard {
  title?: string;
  body?: string;
  footer?: string;
  actions?: MenuAction[];
}

export type Special =
  | (MenuCard & {
      type: 'menu';
      menuLabel?: string;
      sections?: { title?: string; rows: { title: string; description?: string }[] }[];
      cards?: MenuCard[];
    })
  | { type: 'poll'; question: string; options: string[]; multiple: boolean; votes?: number[] }
  | {
      type: 'event';
      name: string;
      description?: string;
      place?: string;
      startsAt?: string;
      endsAt?: string;
      link?: string;
      canceled?: boolean;
    }
  | { type: 'contacts'; contacts: { name: string; phones: string[] }[] }
  | { type: 'choice'; description: string }
  | { type: 'phone_only' };

/** The card says it all, so the equivalent text is not repeated under it. */
export const replacesText = (s: Special | null | undefined): boolean =>
  !!s && s.type !== 'choice' && s.type !== 'phone_only';

/** An address the panel may open: only http(s), shown by its host (criterion 2). */
export function safeLink(value: string | undefined): { href: string; host: string } | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:'
      ? { href: u.href, host: u.host }
      : null;
  } catch {
    return null;
  }
}

export const votesText = (tr: Translate, n: number) => tr('chat.nVotes', { n });

/** "12/22/2026, 2:00 PM" or "12/22/2026, 2:00 PM to 12/22/2026, 3:00 PM", in the reader's time zone. */
export function eventWhen(
  tr: Translate,
  startsAt: string | undefined,
  endsAt: string | undefined,
): string | null {
  if (!startsAt) return null;
  return endsAt
    ? tr('chat.datetimeToDatetime2', {
        dateTime: dateTimeText(tr, startsAt),
        dateTime2: dateTimeText(tr, endsAt),
      })
    : dateTimeText(tr, startsAt);
}
