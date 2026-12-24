// The search of the inbox (123-inbox-search, AD-145): what is asked, what is on screen and what opens.
// Pure, so it is tested; `app/inbox-search.tsx` asks and draws.

import type { Translate } from './i18n';
import type { ConversationItem, FoundContact, FoundMessage } from './types';

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;
export const SEARCH_PAUSE_MS = 250;
/** Rows of the first answer and of each "Load more" (criterion 6): the messages stay in sight. */
export const ROWS = {
  conversations: { first: 4, more: 20 },
  contacts: { first: 2, more: 10 },
  messages: { first: 20, more: 20 },
} as const;
export type FoundKind = keyof typeof ROWS;

/** What is asked for, or null while it is too short: the list stays as it is (criterion 1). */
export function wordsOf(typed: string): string | null {
  const q = typed.trim();
  return q.length < SEARCH_MIN ? null : q;
}

export interface Part<T> {
  state: 'loading' | 'ready' | 'failed' | 'slow' | 'preparing';
  items: T[];
  /** Where "Load more" goes on; null when that is all. */
  next: string | number | null;
  more: 'idle' | 'loading' | 'failed';
}

export interface Found {
  /** The words and the workspace these results are of. */
  q: string;
  workspaceId: string;
  conversations: Part<ConversationItem>;
  contacts: Part<FoundContact>;
  messages: Part<FoundMessage>;
}

export const part = <T>(state: Part<T>['state'], items: T[] = []): Part<T> => ({
  state,
  items,
  next: null,
  more: 'idle',
});

export const failedAs = (code: string | undefined): Part<never>['state'] =>
  code === 'search_slow' ? 'slow' : code === 'search_preparing' ? 'preparing' : 'failed';

/** Every part answered, and none has anything to show. */
export const nothingFound = (f: Found): boolean =>
  [f.conversations, f.contacts, f.messages].every((p) => p.state === 'ready' && !p.items.length);

/** What a row opens: the conversation, or one of its messages. */
export interface Target {
  conversationId: string;
  messageId: string | null;
}

/** Where Alt + ↑/↓ stop: the conversations, then the messages (criterion 19). */
export const targetsOf = (f: Found): Target[] => [
  ...f.conversations.items.map((c) => ({ conversationId: c.id, messageId: null })),
  ...f.messages.items.map((m) => ({
    conversationId: m.conversation.id,
    messageId: m.message.id,
  })),
];

export const sameTarget = (a: Target | null, b: Target | null): boolean =>
  !!a && !!b && a.conversationId === b.conversationId && a.messageId === b.messageId;

/** None past either end; with nothing of the results open, down opens the first one. */
export function neighbourTarget(
  targets: readonly Target[],
  open: Target | null,
  dir: 'next' | 'prev',
): Target | null {
  const at = targets.findIndex((t) => sameTarget(t, open));
  if (at === -1) return dir === 'next' ? (targets[0] ?? null) : null;
  return targets[dir === 'next' ? at + 1 : at - 1] ?? null;
}

/** The conversations found by name that a change may be about: all those of a contact, or one. */
export function conversationsAbout(
  f: Found,
  of: { conversationId?: string | undefined; contactId?: string | undefined },
): string[] {
  return f.conversations.items
    .filter((c) => c.id === of.conversationId || (!!of.contactId && c.contact?.id === of.contactId))
    .map((c) => c.id);
}

/** The messages on screen that a change may be about; a contact may have written in any group. */
export function messagesAbout(
  f: Found,
  of: { conversationId?: string | undefined; contactId?: string | undefined },
): string[] {
  return f.messages.items
    .filter(
      ({ conversation: c }) =>
        c.id === of.conversationId ||
        (!!of.contactId && (!!c.group || c.contact?.id === of.contactId)),
    )
    .map((m) => m.message.id);
}

/** The same rows with these messages as they are now, or without those no longer found (criterion 22). */
export function withMessages(f: Found, asked: readonly string[], now: FoundMessage[]): Found {
  const items = f.messages.items.flatMap((m) =>
    asked.includes(m.message.id) ? (now.find((n) => n.message.id === m.message.id) ?? []) : m,
  );
  return { ...f, messages: { ...f.messages, items } };
}

/** The same rows in the same order, with this conversation as it is now, or without it. */
export function withConversation(f: Found, id: string, now: ConversationItem | null): Found {
  return {
    ...f,
    conversations: {
      ...f.conversations,
      items: f.conversations.items.flatMap((c) => (c.id === id ? (now ?? []) : c)),
    },
  };
}

export function withContact(
  f: Found,
  id: string,
  now: { name: string | null; phone: string | null } | null,
): Found {
  const items = f.contacts.items.flatMap((c) =>
    c.id === id ? (now ? { ...c, name: now.name, phone: now.phone } : []) : c,
  );
  return { ...f, contacts: { ...f.contacts, items } };
}

/** Who wrote a message found: null for the customer, whose name is already in the row. */
export function authorText(
  tr: Translate,
  author: FoundMessage['message']['author'],
  me: string,
): string | null {
  switch (author.type) {
    case 'note':
      return tr('inbox.internalNote');
    case 'user':
      return author.id === me ? tr('inbox.youSent') : (author.name ?? tr('inbox.someone'));
    case 'bot':
      return author.name ?? tr('common.bot');
    case 'phone':
      return tr('inbox.sentFromThePhone');
    default:
      return author.name;
  }
}

/** What the page keeps in its place of the browser's history: never in the address (criterion 4). */
export interface KeptSearch {
  text: string;
  /** The workspace picked in the filters, and whether this search left it aside. */
  workspaceId: string;
  everywhere: boolean;
}

export function keptSearch(state: unknown): KeptSearch | null {
  const kept = (state as { inboxSearch?: Partial<KeptSearch> } | null)?.inboxSearch;
  if (typeof kept?.text !== 'string' || !wordsOf(kept.text)) return null;
  return {
    text: kept.text.slice(0, SEARCH_MAX),
    workspaceId: typeof kept.workspaceId === 'string' ? kept.workspaceId : '',
    everywhere: kept.everywhere === true,
  };
}
