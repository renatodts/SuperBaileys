import { describe, expect, it } from 'vitest';
import {
  authorText,
  conversationsAbout,
  type Found,
  failedAs,
  keptSearch,
  neighbourTarget,
  nothingFound,
  part,
  targetsOf,
  withContact,
  withConversation,
  wordsOf,
} from '../lib/inbox-search';
import { shortcutAllowed } from '../lib/shortcuts';
import type { ConversationItem, FoundMessage } from '../lib/types';
import { en } from './tr';

// 123-inbox-search: what is asked, where the keys go and what a change does to the rows on screen.

const chat = (id: string, contactId = `p-${id}`) =>
  ({ id, contact: { id: contactId, name: id, phone: null }, unreadCount: 0 }) as ConversationItem;
const said = (messageId: string, c: ConversationItem): FoundMessage => ({
  conversation: c,
  message: {
    id: messageId,
    createdAt: '2026-12-24T10:00:00Z',
    author: { type: 'person', id: null, name: null },
    excerpt: [],
  },
});
const found = (): Found => ({
  q: 'ana',
  workspaceId: '',
  conversations: part('ready', [chat('a'), chat('b')]),
  contacts: part('ready', [
    { id: 'x', workspace: { id: 'w', name: 'W' }, name: 'X', phone: null, photo: null },
  ]),
  messages: part('ready', [said('m1', chat('b')), said('m2', chat('c'))]),
});

describe('what is asked (1, 4)', () => {
  it('waits for two characters, spaces apart', () => {
    expect(wordsOf(' a ')).toBeNull();
    expect(wordsOf(' an ')).toBe('an');
  });

  it('takes back only a search it kept itself', () => {
    expect(keptSearch(null)).toBeNull();
    expect(keptSearch({ __NA: true })).toBeNull();
    expect(keptSearch({ inboxSearch: { text: 'a' } })).toBeNull();
    expect(keptSearch({ inboxSearch: { text: 'ana', workspaceId: 'w' } })).toEqual({
      text: 'ana',
      workspaceId: 'w',
    });
  });

  it('tells a slow search and an index being built from a failure (12, 24)', () => {
    expect([failedAs('search_slow'), failedAs('search_preparing'), failedAs(undefined)]).toEqual([
      'slow',
      'preparing',
      'failed',
    ]);
  });
});

describe('the keys (19)', () => {
  it('go through the conversations, then the messages; the same conversation twice is two stops', () => {
    const stops = targetsOf(found());
    const b = { conversationId: 'b', messageId: null };
    const bAt = { conversationId: 'b', messageId: 'm1' };
    expect(neighbourTarget(stops, null, 'next')?.conversationId).toBe('a');
    expect(neighbourTarget(stops, null, 'prev')).toBeNull();
    expect(neighbourTarget(stops, b, 'next')).toEqual(bAt);
    expect(neighbourTarget(stops, bAt, 'prev')).toEqual(b);
    expect(neighbourTarget(stops, { conversationId: 'c', messageId: 'm2' }, 'next')).toBeNull();
  });

  it('typing in the search is typing: only the keys of the search act there', () => {
    expect(shortcutAllowed('next-conversation', 'search', false)).toBe(true);
    expect(shortcutAllowed('help', 'search', false)).toBe(false);
    expect(shortcutAllowed('record', 'search', false)).toBe(false);
  });
});

describe('a change while the results are on screen (22)', () => {
  it('knows the conversations of a contact and of an event', () => {
    expect(conversationsAbout(found(), { conversationId: 'b' })).toEqual(['b']);
    expect(conversationsAbout(found(), { contactId: 'p-c' })).toEqual(['c']);
    expect(conversationsAbout(found(), {})).toEqual([]);
  });

  it('updates a conversation where it is, in both lists, and takes out one that is gone', () => {
    const now = { ...chat('b'), unreadCount: 3 };
    const f = withConversation(found(), 'b', now);
    expect(f.conversations.items.map((c) => [c.id, c.unreadCount])).toEqual([
      ['a', 0],
      ['b', 3],
    ]);
    expect(f.messages.items[0]?.conversation.unreadCount).toBe(3);
    const gone = withConversation(found(), 'b', null);
    expect(targetsOf(gone).map((t) => t.conversationId)).toEqual(['a', 'c']);
    expect(withContact(found(), 'x', null).contacts.items).toEqual([]);
  });
});

it('is empty only when every part answered with nothing (21)', () => {
  const none = { ...found(), conversations: part('ready'), contacts: part('ready') } as Found;
  expect(nothingFound({ ...none, messages: part('ready') })).toBe(true);
  expect(nothingFound({ ...none, messages: part('loading') })).toBe(false);
  expect(nothingFound({ ...none, messages: part('preparing') })).toBe(false);
});

it('says who wrote a message, and nothing for the customer (7)', () => {
  const by = (type: FoundMessage['message']['author']['type'], id: string | null, name = 'Bia') =>
    authorText(en, { type, id, name }, 'me');
  expect(by('note', 'me')).toBe('Internal note');
  expect(by('user', 'me')).toBe('You');
  expect(by('user', 'other')).toBe('Bia');
  expect(authorText(en, { type: 'person', id: null, name: null }, 'me')).toBeNull();
});
