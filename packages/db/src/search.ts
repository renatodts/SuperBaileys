import { and, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Tx } from './client.js';
import { photoVersion } from './contact-photo.js';
import { foldSql } from './contacts.js';
import { type ExcerptPart, excerptOf, plain, typedWords } from './excerpt.js';
import { nameBook, previewMentions, type SenderRef } from './groups.js';
import {
  type ConversationItem,
  conversationsById,
  InboxError,
  listConversations,
} from './inbox.js';
import { normalizePhone, phoneVariants } from './phone.js';
import { contacts, messages, users, waGroups, workspaces } from './schema.js';
import { SEARCH_INDEX } from './search-index.js';
import { escapeLike } from './text.js';

// The search of the inbox (125-inbox-search, AD-146): people and groups by name or phone, and what was
// said. It runs in the caller's tenant scope and looks at every status, view and department.

export const SEARCH_MAX = 100;
/** Results of a kind in one answer. */
export const SEARCH_PAGE = 20;
/** Fewer digits than this are found in too many phones. */
export const PHONE_DIGITS_MIN = 3;
/** The words of a message search: more only make it slower. */
const WORDS_MAX = 8;
export const SEARCH_TIMEOUT_MS = 5000;

/** The parts of a typed phone to look for: in it as typed, and both forms of the ninth digit. */
export function phoneSearch(q: string): { within: string[]; whole: string[] } | null {
  if (/\p{L}/u.test(q)) return null;
  const digits = q.replace(/\D/g, '');
  if (digits.length < PHONE_DIGITS_MIN) return null;
  const whole = normalizePhone(q);
  // a mobile typed without its area code, in a contact stored without the ninth digit
  const short = /^9(\d{8})$/.exec(digits)?.[1];
  return { within: [digits, ...(short ? [short] : [])], whole: whole ? phoneVariants(whole) : [] };
}

/** A stored name as `plain` makes the typed one; `foldSql` knows only the letters of some languages. */
const plainSql = (name: unknown) =>
  sql`regexp_replace(lower(normalize(${name}, NFKD)), '[\\u0300-\\u036f]', '', 'g')`;

/** Whose name has every typed word, in any order, or whose phone matches (criterion 2). */
function personMatches(q: string, name: unknown, phone?: unknown): SQL | undefined {
  const words = plain(q).split(/\s+/).filter(Boolean);
  if (!words.length) return sql`false`;
  const named = and(...words.map((w) => sql`${plainSql(name)} like ${`%${escapeLike(w)}%`}`));
  const typed = phone ? phoneSearch(q) : null;
  if (!typed) return named;
  return or(
    named,
    ...typed.within.map((d) => sql`${phone} like ${`%${d}%`}`),
    ...(typed.whole.length ? [inArray(contacts.phone, typed.whole)] : []),
  );
}

export interface SearchInput {
  q: string;
  limit: number;
}

/** Conversations of any status by the contact's name or phone, or the group's subject. */
export function searchConversations(tx: Tx, input: SearchInput & { cursor?: string }) {
  return listConversations(tx, {
    view: 'any',
    userId: '',
    who: or(
      personMatches(input.q, contacts.name, contacts.phone),
      personMatches(input.q, waGroups.subject),
    ),
    limit: input.limit,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  });
}

export interface FoundContact {
  id: string;
  workspace: { id: string; name: string };
  name: string | null;
  phone: string | null;
  photo: string | null;
}

/** Contacts that match and have no conversation yet (criterion 4), by name. */
export async function searchContacts(
  tx: Tx,
  input: SearchInput & { offset?: number },
): Promise<{ items: FoundContact[]; more: boolean }> {
  const rows = await tx
    .select({
      id: contacts.id,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      name: contacts.name,
      phone: contacts.phone,
      photoKey: contacts.photoKey,
      photoCheckedAt: contacts.photoCheckedAt,
    })
    .from(contacts)
    .innerJoin(workspaces, eq(workspaces.id, contacts.workspaceId))
    .where(
      and(
        personMatches(input.q, contacts.name, contacts.phone),
        sql`not exists (select 1 from conversations c join wa_numbers n on n.id = c.wa_number_id
          where c.contact_id = ${contacts.id} and n.removing_at is null)`,
      ),
    )
    .orderBy(
      sql`(${contacts.name} is null or btrim(${contacts.name}) = '')`,
      foldSql(contacts.name),
      sql`${contacts.phone} nulls last`,
      contacts.id,
    )
    .limit(input.limit + 1)
    .offset(input.offset ?? 0);
  return {
    items: rows.slice(0, input.limit).map((r) => ({
      id: r.id,
      workspace: { id: r.workspaceId, name: r.workspaceName },
      name: r.name,
      phone: r.phone,
      photo: photoVersion(r),
    })),
    more: rows.length > input.limit,
  };
}

/** Who wrote a message found: nothing (`null` name of a `person`) for the customer of a one-to-one chat. */
export interface FoundAuthor {
  type: 'note' | 'user' | 'bot' | 'phone' | 'person';
  id: string | null;
  name: string | null;
}

export interface FoundMessage {
  conversation: ConversationItem;
  message: { id: string; createdAt: string; author: FoundAuthor; excerpt: ExcerptPart[] };
}

const messageCursor = (at: string, id: string) => Buffer.from(`${at}|${id}`).toString('base64url');

function readCursor(cursor: string): { at: string; id: string } {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!at || !id || !/^[0-9a-f-]{36}$/i.test(id) || !/^\d{4,6}-\d\d-\d\dT[\d:.]+Z$/.test(at))
    throw new InboxError(400, 'invalid_request');
  return { at, id };
}

const codeOf = (err: unknown) =>
  (err as { cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code;

/**
 * The newest message with every typed word, for each conversation, newest first (criterion 7). It needs
 * the index: without it (criterion 24) nothing is read, and over 5 s (criterion 12) it gives up.
 */
export async function searchMessages(
  tx: Tx,
  input: SearchInput & { cursor?: string; timeoutMs?: number },
): Promise<{ items: FoundMessage[]; nextCursor: string | null }> {
  const words = typedWords(input.q).slice(0, WORDS_MAX);
  if (!words.some((w) => [...w].length > 1)) return { items: [], nextCursor: null };
  const from = input.cursor ? readCursor(input.cursor) : null;
  const [index] = await tx.execute<{ valid: boolean }>(sql`
    select indisvalid as valid from pg_index where indexrelid = to_regclass(${`public.${SEARCH_INDEX}`})`);
  if (!index?.valid) throw new InboxError(503, 'search_preparing');
  await tx.execute(
    sql`select set_config('statement_timeout', ${String(input.timeoutMs ?? SEARCH_TIMEOUT_MS)}, true)`,
  );
  const found = await tx
    .execute<{ conversation_id: string; message_id: string; at: string }>(sql`
      select conversation_id, message_id,
        to_char(at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
      from search_messages(${words.join(' ')}, ${from?.at ?? null}::timestamptz, ${from?.id ?? null}::uuid, ${input.limit + 1})`)
    .catch((err: unknown) => {
      if (codeOf(err) === '57014') throw new InboxError(503, 'search_slow');
      throw err;
    });
  await tx.execute(sql`select set_config('statement_timeout', '0', true)`);
  const page = found.slice(0, input.limit);
  const last = page.at(-1);
  return {
    items: await shownAs(
      tx,
      words,
      page.map((f) => f.message_id),
    ),
    nextCursor:
      found.length > input.limit && last ? messageCursor(last.at, last.conversation_id) : null,
  };
}

/**
 * Of messages found before, those that the words still find, as they are now (criterion 22): one that was
 * deleted, or whose author was erased, is not among them.
 */
export async function stillFound(
  tx: Tx,
  input: { q: string; ids: readonly string[] },
): Promise<FoundMessage[]> {
  const words = typedWords(input.q).slice(0, WORDS_MAX);
  if (!words.length || !input.ids.length) return [];
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        inArray(messages.id, [...input.ids]),
        isNull(messages.deletedAt),
        ne(messages.kind, 'event'),
        sql`message_search(${messages.workspaceId}, ${messages.text}, ${messages.payload}) @@
          (select string_agg(quote_literal(x) || ':*', ' & ')
            from unnest(string_to_array(search_words(${words.join(' ')}), ' ')) x)::tsquery`,
      ),
    );
  const has = new Set(rows.map((r) => r.id));
  return shownAs(
    tx,
    words,
    input.ids.filter((id) => has.has(id)),
  );
}

/** Messages as the results show them, in the order of the ids. */
async function shownAs(
  tx: Tx,
  words: readonly string[],
  ids: readonly string[],
): Promise<FoundMessage[]> {
  const authors = alias(users, 'authors');
  const rows = ids.length
    ? await tx
        .select({ m: messages, authorName: authors.name })
        .from(messages)
        .leftJoin(authors, eq(authors.id, messages.authorUserId))
        .where(inArray(messages.id, [...ids]))
    : [];
  const byId = new Map(rows.map((r) => [r.m.id, r]));
  const chats = await conversationsById(
    tx,
    rows.map((r) => r.m.conversationId),
  );
  const items: FoundMessage[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    const conversation = row && chats.get(row.m.conversationId);
    if (!row || !conversation) continue;
    const { m, authorName } = row;
    const p = m.payload as {
      caption?: string;
      media?: { fileName?: string };
      transcript?: { text?: string };
      mentions?: string[];
      sender?: SenderRef;
      aiAgentName?: string;
    };
    const groupId = conversation.group?.id;
    const said = async (text: string | null | undefined) =>
      groupId ? await previewMentions(tx, groupId, text, p.mentions) : text;
    const texts = [
      await said(m.text),
      await said(p.caption),
      p.media?.fileName,
      p.transcript?.text,
    ].filter((t): t is string => !!t?.trim());
    const hitsOf = (t: string) => {
      const own = typedWords(t);
      return words.filter((w) => own.some((o) => o.startsWith(w))).length;
    };
    // the text with most of the words; the first one of a tie
    const best = texts.reduce((a, b) => (hitsOf(b) > hitsOf(a) ? b : a), texts[0] ?? '');
    let author: FoundAuthor = { type: 'person', id: null, name: null };
    if (m.kind === 'note') author = { type: 'note', id: m.authorUserId, name: authorName };
    else if (m.authorType === 'bot')
      author = { type: 'bot', id: null, name: p.aiAgentName ?? null };
    else if (m.authorType === 'phone') author = { type: 'phone', id: null, name: null };
    else if (m.authorType === 'user')
      author = { type: 'user', id: m.authorUserId, name: authorName };
    else if (groupId && p.sender) {
      const book = await nameBook(tx, groupId, [p.sender], { onlyExtra: true });
      author = { type: 'person', id: null, name: book.nameOf(p.sender) };
    }
    items.push({
      conversation,
      message: {
        id: m.id,
        createdAt: m.createdAt.toISOString(),
        author,
        excerpt: excerptOf(best, words),
      },
    });
  }
  return items;
}
