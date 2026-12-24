'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/client';
import { phoneLabel } from '../lib/crm';
import { contactLabel } from '../lib/format';
import {
  authorText,
  conversationsAbout,
  type Found,
  type FoundKind,
  failedAs,
  type KeptSearch,
  keptSearch,
  messagesAbout,
  nothingFound,
  type Part,
  part,
  ROWS,
  SEARCH_MAX,
  SEARCH_PAUSE_MS,
  sameTarget,
  type Target,
  withContact,
  withConversation,
  withMessages,
  wordsOf,
} from '../lib/inbox-search';
import { severalWorkspaces } from '../lib/mode';
import { ariaKeys } from '../lib/shortcuts';
import type { ConversationItem, FoundContact, FoundMessage, Me } from '../lib/types';
import type { RealtimeEvent } from './chrome';
import { ContactAvatar } from './contacts/avatar';
import { photoSrc } from './contacts/photo';
import { ConversationRow } from './conversation-row';
import { useT } from './i18n';
import { ConversationsSkeleton } from './skeletons';
import { Icon } from './visual';

// The search over the conversation list (123-inbox-search, AD-145): people, contacts and what was said.
// What is typed goes in the body of a request and in the history state of the page, never in an address.

type Item = ConversationItem | FoundContact | FoundMessage;

async function ask<T extends Item>(
  kind: FoundKind,
  of: { q: string; workspaceId: string },
  limit: number,
  from?: string | number,
): Promise<Part<T>> {
  const r = await api<{ items: T[]; nextCursor?: string | null; more?: boolean }>(
    `/search/${kind}`,
    {
      method: 'POST',
      body: {
        q: of.q,
        limit,
        ...(of.workspaceId ? { workspaceId: of.workspaceId } : {}),
        ...(from === undefined ? {} : kind === 'contacts' ? { offset: from } : { cursor: from }),
      },
    },
  );
  // contacts go on by how many are here, counted when asked: one may have left the screen
  return { ...part('ready', r.items), next: r.more ? 0 : (r.nextCursor ?? null) };
}

const first = <T extends Item>(kind: FoundKind, of: { q: string; workspaceId: string }) =>
  ask<T>(kind, of, ROWS[kind].first).catch(
    (err: unknown): Part<T> => part(failedAs(err instanceof ApiError ? err.code : undefined)),
  );

const idOf = (kind: FoundKind, item: Item) =>
  kind === 'messages' ? (item as FoundMessage).conversation.id : (item as { id: string }).id;

const change = (f: Found, kind: FoundKind, next: Partial<Part<Item>>): Found => ({
  ...f,
  [kind]: { ...f[kind], ...next },
});

function keep(search: KeptSearch | null) {
  const { inboxSearch: _, ...state } = window.history.state ?? {};
  // the router keeps its own things there
  window.history.replaceState(search ? { ...state, inboxSearch: search } : state, '');
}

export function useInboxSearch(picked: string, onRestore: (workspaceId: string) => void) {
  const [text, setText] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const words = wordsOf(text);
  const workspaceId = everywhere ? '' : picked;
  const input = useRef<HTMLInputElement | null>(null);
  // an answer of what was typed before is never shown (criterion 13)
  const asked = useRef(0);
  const shown = useRef(found);
  shown.current = found;
  const typed = useRef({ text, workspaceId: picked, everywhere });
  typed.current = { text, workspaceId: picked, everywhere };

  // back from another page: the same search, in the same workspace
  const restore = useRef(onRestore);
  restore.current = onRestore;
  useEffect(() => {
    const kept = keptSearch(window.history.state);
    if (!kept) return;
    restore.current(kept.workspaceId);
    setText(kept.text);
    setEverywhere(kept.everywhere);
  }, []);

  const run = useCallback(async (q: string, workspaceId: string) => {
    asked.current += 1;
    const mine = asked.current;
    keep(typed.current);
    const of = { q, workspaceId };
    const said = first<FoundMessage>('messages', of);
    // together, and the messages under them last: nothing on screen moves down (criterion 6)
    const [conversations, contacts] = await Promise.all([
      first<ConversationItem>('conversations', of),
      first<FoundContact>('contacts', of),
    ]);
    if (mine !== asked.current) return;
    setFound({ ...of, conversations, contacts, messages: part('loading') });
    const messages = await said;
    if (mine === asked.current) setFound((f) => f && { ...f, messages });
  }, []);

  useEffect(() => {
    asked.current += 1;
    if (!words) {
      setFound(null);
      return;
    }
    const wait = setTimeout(() => void run(words, workspaceId), SEARCH_PAUSE_MS);
    return () => clearTimeout(wait);
  }, [words, workspaceId, run]);

  const clear = useCallback(() => {
    setText('');
    setEverywhere(false);
    keep(null);
  }, []);

  function type(next: string) {
    if (!wordsOf(next)) {
      if (words) keep(null);
      setEverywhere(false);
    }
    setText(next);
  }

  async function retry(kind: FoundKind) {
    const f = shown.current;
    if (!f) return;
    const mine = asked.current;
    setFound((now) => now && change(now, kind, part('loading')));
    const again = await first<Item>(kind, f);
    if (mine === asked.current) setFound((now) => now && change(now, kind, again));
  }

  async function more(kind: FoundKind) {
    const f = shown.current;
    if (!f || f[kind].next === null || f[kind].more === 'loading') return;
    const mine = asked.current;
    const from = kind === 'contacts' ? f.contacts.items.length : (f[kind].next as string);
    setFound((now) => now && change(now, kind, { more: 'loading' }));
    const page = await ask<Item>(kind, f, ROWS[kind].more, from).catch(() => null);
    if (mine !== asked.current) return;
    setFound((now) => {
      if (!now) return now;
      if (!page) return change(now, kind, { more: 'failed' });
      const has = new Set((now[kind].items as Item[]).map((i) => idOf(kind, i)));
      return change(now, kind, {
        items: [...now[kind].items, ...page.items.filter((i) => !has.has(idOf(kind, i)))],
        next: page.next,
        more: 'idle',
      });
    });
  }

  // Live (criterion 22): only the rows on screen, each read again, in the place where it is.
  const changed = useRef({
    conversations: new Set<string>(),
    contacts: new Set<string>(),
    messages: new Set<string>(),
  });
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current);
    },
    [],
  );
  const reread = useCallback((conversations: string[], contacts: string[], messages: string[]) => {
    for (const id of conversations) changed.current.conversations.add(id);
    for (const id of contacts) changed.current.contacts.add(id);
    for (const id of messages) changed.current.messages.add(id);
    if (!conversations.length && !contacts.length && !messages.length) return;
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      const now = changed.current;
      changed.current = { conversations: new Set(), contacts: new Set(), messages: new Set() };
      const ids = [...now.messages].slice(0, 200);
      const of = shown.current?.q;
      if (ids.length && of)
        void api<{ items: FoundMessage[] }>('/search/messages/again', {
          method: 'POST',
          body: { q: of, ids },
        }).then(
          (r) => setFound((f) => (f?.q === of ? withMessages(f, ids, r.items) : f)),
          () => undefined,
        );
      const read = <T,>(path: string, put: (value: T | null) => void) =>
        api<T>(path).then(put, (err: unknown) => {
          if (err instanceof ApiError && err.status === 404) put(null);
        });
      for (const id of now.conversations)
        void read<ConversationItem>(`/conversations/${id}`, (c) =>
          setFound((f) => f && withConversation(f, id, c)),
        );
      for (const id of now.contacts)
        void read<FoundContact>(`/contacts/${id}`, (c) =>
          setFound((f) => f && withContact(f, id, c)),
        );
    }, 150);
  }, []);
  const onEvent = useCallback(
    (e: RealtimeEvent) => {
      const f = shown.current;
      if (!f || (e.kind !== 'conversation' && e.kind !== 'message' && e.kind !== 'contact')) return;
      reread(
        conversationsAbout(f, e),
        f.contacts.items.filter((c) => c.id === e.contactId).map((c) => c.id),
        messagesAbout(f, e),
      );
    },
    [reread],
  );
  /** After a cut in the stream: any of them may have changed. */
  const rereadAll = useCallback(() => {
    const f = shown.current;
    if (!f) return;
    reread(
      f.conversations.items.map((c) => c.id),
      f.contacts.items.map((c) => c.id),
      f.messages.items.map((m) => m.message.id),
    );
  }, [reread]);

  return {
    input,
    text,
    type,
    clear,
    on: words !== null,
    found,
    /** The results are of the words in the field now. */
    current: !!found && found.q === words && found.workspaceId === workspaceId,
    workspaceId,
    widen: () => {
      setEverywhere(true);
      input.current?.focus();
    },
    retry: (kind: FoundKind) => void retry(kind),
    more: (kind: FoundKind) => void more(kind),
    onEvent,
    rereadAll,
  };
}
export type InboxSearch = ReturnType<typeof useInboxSearch>;

/** The field, under the title. Its X and Esc bring the list back (criterion 1). */
export function SearchField({
  search,
  me,
  onEnter,
}: {
  search: InboxSearch;
  me: Me;
  onEnter: () => void;
}) {
  const tr = useT();
  const only = search.on ? me.workspaces.find((w) => w.id === search.workspaceId) : undefined;
  return (
    <>
      <search className="inbox-search">
        <Icon name="search" size={16} />
        <input
          ref={search.input}
          type="search"
          aria-label={tr('inbox.search')}
          aria-keyshortcuts={ariaKeys('search')}
          placeholder={tr('inbox.searchHint')}
          autoComplete="off"
          enterKeyHint="search"
          maxLength={SEARCH_MAX}
          value={search.text}
          onChange={(e) => search.type(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape' && search.text) {
              e.preventDefault();
              e.stopPropagation();
              search.clear();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              onEnter();
            }
          }}
        />
        {search.text && (
          <button
            type="button"
            className="link"
            aria-label={tr('inbox.clearSearch')}
            onClick={() => {
              search.clear();
              search.input.current?.focus();
            }}
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </search>
      {only && (
        <span className="chips">
          <span className="chip">
            <span className="chip-text">{only.name}</span>
            <button
              type="button"
              aria-label={tr('inbox.onlyInWorkspace', { workspace: only.name })}
              onClick={search.widen}
            >
              ×
            </button>
          </span>
        </span>
      )}
    </>
  );
}

export function SearchResults({
  search,
  me,
  open,
  onOpen,
}: {
  search: InboxSearch;
  me: Me;
  open: Target | null;
  onOpen: (target: Target) => void;
}) {
  const tr = useT();
  const { found } = search;
  if (!found)
    return (
      <div className="search-results">
        <ConversationsSkeleton />
      </div>
    );
  if (nothingFound(found))
    return (
      <div className="empty" role="status">
        <Icon name="search" size={28} />
        <strong>{tr('inbox.nothingFound')}</strong>
        <span>{tr('inbox.tryAnotherSearch')}</span>
        {search.workspaceId && (
          <button type="button" onClick={search.widen}>
            {tr('inbox.searchAllWorkspaces')}
          </button>
        )}
      </div>
    );
  const row = (target: Target) => ({
    me,
    open: sameTarget(target, open),
    onOpen: () => onOpen(target),
  });
  return (
    <div
      className="search-results"
      aria-busy={!search.current || found.messages.state === 'loading'}
    >
      <Group
        title={tr('common.conversations')}
        kind="conversations"
        of={found.conversations}
        search={search}
      >
        {found.conversations.items.map((c) => (
          <li key={c.id}>
            <ConversationRow c={c} {...row({ conversationId: c.id, messageId: null })} />
          </li>
        ))}
      </Group>
      <Group
        title={tr('inbox.contactsWithoutConversation')}
        kind="contacts"
        of={found.contacts}
        search={search}
      >
        {found.contacts.items.map((c) => (
          <li key={c.id}>
            <a className="thread-row" href={`/contacts/${c.id}`}>
              <ContactAvatar name={contactLabel(tr, c)} photo={photoSrc(c)} />
              <span className="row1">
                <span className="name">{contactLabel(tr, c)}</span>
              </span>
              {c.name && c.phone && <span className="preview">{phoneLabel(tr, c.phone)}</span>}
              {severalWorkspaces(me) && (
                <span className="meta">
                  <span className="tag">{c.workspace.name}</span>
                </span>
              )}
            </a>
          </li>
        ))}
      </Group>
      <Group title={tr('inbox.messages')} kind="messages" of={found.messages} search={search}>
        {found.messages.items.map(({ conversation: c, message: m }) => {
          const who = authorText(tr, m.author, me.user.id);
          return (
            <li key={c.id}>
              <ConversationRow
                c={c}
                {...row({ conversationId: c.id, messageId: m.id })}
                said={{
                  at: m.createdAt,
                  text: (
                    <>
                      {who && <b>{who}: </b>}
                      {m.excerpt.map((x, i) =>
                        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces never change place
                        x.hit ? <mark key={i}>{x.text}</mark> : x.text,
                      )}
                    </>
                  ),
                }}
              />
            </li>
          );
        })}
      </Group>
    </div>
  );
}

const PROBLEM = {
  failed: 'inbox.couldntSearch',
  slow: 'inbox.searchTooSlow',
  preparing: 'inbox.searchPreparing',
} as const;

/** One kind of result, on screen only when it has something to say (criterion 21). */
function Group({
  title,
  kind,
  of,
  search,
  children,
}: {
  title: string;
  kind: FoundKind;
  of: Part<unknown>;
  search: InboxSearch;
  children: ReactNode;
}) {
  const tr = useT();
  if (of.state === 'ready' && !of.items.length) return null;
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {of.state === 'loading' ? (
        <ConversationsSkeleton n={3} />
      ) : of.state !== 'ready' ? (
        <div className="search-problem" role="status">
          <p>{tr(PROBLEM[of.state])}</p>
          <button type="button" onClick={() => search.retry(kind)}>
            {tr('common.tryAgain')}
          </button>
        </div>
      ) : (
        <ul>{children}</ul>
      )}
      {of.next !== null && (
        <div className="search-more">
          {of.more === 'failed' && <p role="alert">{tr('inbox.couldntLoadMore')}</p>}
          <button
            type="button"
            className="link"
            disabled={of.more === 'loading'}
            onClick={() => search.more(kind)}
          >
            {tr('common.loadMore')}
          </button>
        </div>
      )}
    </section>
  );
}
