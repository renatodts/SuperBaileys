# Search conversations and contacts in the inbox

**Approved**: 2026-12-24 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES" (the changes are in 1, 2, 4 to 7, 18 to 20, 22 and 23)

**Break the plan:** round 1 - critical: 1, high: 4 - a message with few newer ones marked those as read, on WhatsApp too: the conversation is read only with its last message in view (18);
the workspace picked was filtered after the limit: the read runs only in that workspace (20); the typed text went into the access log of a proxy: it goes in the body of a POST (12);
the link to Contacts found something else there: "Load more" in its place (4); the index was built with every table locked: it is built after the start, with nothing locked (23, 24)

**Docs check:** user guide, architecture, decisions, STATE, UI guidelines, CHANGELOG, AGENTS of db, api, web and ui - the search and its rules added; nothing else was false

**Side effects check:** the table below, re-read against the diff - each row is covered; realtime kinds and queues are the same

**Review:** sent at 5171d96 - not ready: 2 high, 1 medium, 2 low (`review.md`)

**Fix pass:** done - all five, each probe now a test: nothing on its way counts as read; the messages on screen are asked for again after a change (`/search/messages/again`); names fold the letters of any language; the words are cut without `to_tsvector`; the row of a conversation always leads to its end. Of the notes, an erased message leaves an open chat and the chip widens only the search

**Visual review:** approved by a fresh reader on real screenshots (1280x800 and 390x844, light and dark) - then: the field no longer moves when "Filters" goes away, room under each heading, and the day stays in sight over an old message

## Problem

The inbox is the first page people see, and the only way to find someone there is to scroll. The list shows 50 conversations a page, one view at a time, and "All" leaves the resolved ones out.
To find a person by name one goes to Contacts, opens the contact, then the conversation. What was said in a conversation cannot be found at all: whoever remembers "the customer who asked about the blue candle" opens conversations one by one.
Renato, 2026-12-24: "Do you know what is missing? A useful way to search conversations / contacts on the first page of the inbox!"

When this ships, one field over the list finds a person or group by name or phone, a contact who never wrote, and any message by its words, also in resolved conversations. Choosing a message opens the conversation at that message.

## Must never

| Must never                                                                         | Mechanism                                                                                                                                                                            | Criterion |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Someone finds a conversation, contact or message of a workspace that is not theirs | every read runs inside `withTenant`; the index function returns ids only, filters by `app_workspace_ids()` itself, and its ids are read again through tables with row level security | 3, 8      |
| A deleted message, or a line only admins may see, is found                         | the partial index and the query leave out `deleted_at` and `kind = 'event'` (calls of flows to other systems are events)                                                             | 9         |
| An erased person is found                                                          | nothing is copied: the index is over `messages`, the names are read from `contacts`; both rows are deleted by `eraseContact`                                                         | 10        |
| Storing a message fails because of the index                                       | the text is cut before it is normalized, and `to_tsvector` drops a word that is too long instead of failing; tested with 65,000 characters without a space                           | 11        |
| A search over a million messages holds the database                                | GIN index; `statement_timeout` of 5 s for the search alone, answered as `search_slow`                                                                                                | 12, 23    |
| Opening a message marks as read what the customer wrote after it and nobody saw    | opened at a message, nothing is read while the last message is out of view, however few come after it                                                                                | 18        |
| What was typed in the search ends in a log                                         | the words go in the body of a POST, never in an address, which a proxy may log; the api has no request log and answers a failed query without its parameters                         | 12        |
| Updating stops the installation while a large index is built                       | `CREATE INDEX CONCURRENTLY` after the api started, outside the migration that locks every table                                                                                      | 23, 24    |

## External behavior

None - no third party is touched.

## Shape

Reuses `listConversations`, the rows of the list, `ChatScroll` and the folding of names of the CRM. The rules (what matches, order, paging, excerpt) run in `packages/db`, tested with two workspaces.

1. `apps/web/app/inbox-search.tsx` (new) - the field and the results in place of the views, filters and list while there is text; asks 250 ms after the last key
2. `apps/api/src/search-routes.ts` (new) - three reads inside `withTenant`
3. `packages/db/src/search.ts` (new) - people and groups (`listConversations` with a new condition), contacts with no conversation, messages
4. `search_messages()` and the index `messages_search_idx` (doors 1 and 2), which `ensureSearchIndex` (new, `packages/db/src/search-index.ts`) builds when the api starts - conversation, message and time of the newest match of each conversation
5. `packages/db/src/inbox.ts` `listMessages` (exists) - also a stretch around a message, and the one after it
6. `apps/web/app/inbox.tsx` `Chat` (exists) - opens at a message, goes on to newer ones, goes to the latest

```mermaid
sequenceDiagram
    participant U as inbox-search.tsx
    participant A as search-routes.ts
    participant S as search.ts
    participant P as search_messages()
    participant C as Chat, inbox.tsx
    participant L as listMessages, inbox.ts
    U->>A: 1. words
    A->>S: 2. words, workspace, cursor
    S->>P: 3. words
    P-->>S: 4. ids of conversations and messages
    S-->>U: rows and excerpts, read under row level security
    U->>C: open at a message
    C->>L: 5. GET messages around it
    L-->>C: 6. the stretch, and whether there is older and newer
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stored data | the migration only adds functions; the index over `messages` is built in the background: about 30 s and 42 MB for a million messages in a measurement of 2026-12-24; the version before goes on writing with no change                          |
| shared code | `listMessages` - `routes.ts` (3) and tests: the new option is optional; `ChatScroll` - `inbox.tsx`, `builder.tsx`, both `tester.tsx`, `history.tsx`: new optional props, nothing changes without them; `listConversations` - `routes.ts`, tests |
| readers     | none reads anything new                                                                                                                                                                                                                         |

```mermaid
erDiagram
    conversations ||--o{ messages : "holds"
    contacts ||--o{ conversations : "has"
    wa_groups ||--o{ conversations : "has"
```

New: nothing stored - an index and three functions.

States of the open conversation:

```mermaid
stateDiagram-v2
    [*] --> Latest : opened from the list
    [*] --> Stretch : opened at an old message
    Stretch --> Stretch : scrolls, older or newer messages
    Stretch --> Latest : reaches the end, "go to the latest" or sends a message
```

## Surface

| Route                             | In                                       | Out                                                                                                                 | Status                                               | Who                                             |
| --------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| `POST /search/conversations`      | `q`, `workspaceId?`, `cursor?`, `limit?` | `items: ConversationItem[]`, `nextCursor`                                                                           | 200, 400, 401                                        | any member; only the workspaces the person sees |
| `POST /search/contacts`           | `q`, `workspaceId?`, `offset?`, `limit?` | `items: ContactItem[]` with no conversation, `more: boolean`                                                        | 200, 400, 401                                        | the same                                        |
| `POST /search/messages`           | `q`, `workspaceId?`, `cursor?`, `limit?` | `items: {conversation, message: {id, createdAt, author: {type, id, name}, excerpt: {text, hit}[]}}[]`, `nextCursor` | 200, 400, 401, 503 `search_slow`, `search_preparing` | the same                                        |
| `POST /search/messages/again`     | `q`, `ids` (up to 200)                   | the `items` that the words still find, as they are now                                                              | 200, 400, 401                                        | the same                                        |
| `GET /conversations/:id/messages` | adds `around` or `after` (a message id)  | adds `hasNewer`                                                                                                     | 200, 400, 401, 404                                   | as today                                        |

## Landing

| One-way door | Literal shape                                                                                                                                                                                                                                                                                               | Alternative rejected                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Index     | `CREATE INDEX CONCURRENTLY messages_search_idx ON messages USING gin (message_search(workspace_id, text, payload)) WHERE deleted_at IS NULL AND kind <> 'event'`; `message_search` is immutable: words of text, caption, file name and transcript, with no case or accents, plus one word for the workspace | `pg_trgm`: an extension the person who installs may not be allowed to create, and a much larger index; a column of its own: rewrites the table. An outside search engine: one more service and a copy that must be erased |
| 2. Function  | `search_messages(words text, before_at, before_id, max_rows)` `SECURITY DEFINER`, returns ids and times, filters by `app_workspace_ids()`                                                                                                                                                                   | the plain query: row level security keeps PostgreSQL from using the index with an operator that is not leakproof - measured 14 s instead of 0.2 s                                                                         |
| 3. AD-146    | how a search over messages is written, and that the inbox search looks everywhere                                                                                                                                                                                                                           | each search inventing its own                                                                                                                                                                                             |

## Criteria

### S1: find a person or a group (P1)

1. WHEN someone types 2 characters or more in the field under the title, "Search", THEN the inbox SHALL show, 250 ms after the last key, the results in place of the views, the filters, "Receive conversations", the first steps and the list; with 1 character the list stays as it is, with no message.
   Emptying the field, its X or Esc in it brings the list back as it was, with its view and filters.
2. "Conversations" SHALL have every conversation, of any status, view, department and tag, whose contact's name or group's subject has all the typed words, in any order, or whose phone matches; newest activity first. Each row is the row of the list, with its status.
   - "silva ana" → "Ana Paula Silva"; "jose" → "José"; "ana%" → only a name with "%"
   - a resolved conversation → found; a contact with conversations on two numbers → two rows
   - "(11) 98765-4321", "11987654321", "+55 11 98765-4321" and "4321" → `5511987654321`; the same number stored without the ninth digit → found by the full number
   - the phone is searched from 3 digits: "11" → no phone; text with a letter never looks at the phone: "order 4321" → not the contact above
3. Nothing of a workspace the person does not see SHALL come in any of the three lists; an archived workspace drops out.
4. "Contacts without a conversation" SHALL have the contacts that match the same way and have none, by name; choosing one opens its page, which starts the conversation, and the browser's Back returns to the same search, whose words are kept in the history state, never in the address.
5. WHEN someone chooses a conversation THEN it SHALL open beside the results, which stay with their loaded pages and scroll position, the open one marked; on a phone the way back returns to the same place. Esc in the chat never clears the search.
6. The first answer SHALL show up to 4 conversations, 2 contacts and 20 messages; "Load more", only when there is more, brings 20, 10 and 20. Conversations and contacts appear together and messages come last, so nothing moves when they arrive.

### S2: find what was said (P1)

7. "Messages" SHALL have, for each conversation, its newest message that has all the typed words, newest first, with the person, the time, who wrote it and an excerpt with the words highlighted. A word matches the start of a word of the message, with no case or accents; text, caption, file name, audio transcript and internal notes count.
   - "vela azu" → "Velas azuis chegaram?"; "zuis" → no; "vela" and "azul" in two messages of the conversation → no
   - "order 12-34" → "order 12/34"; a word of one character counts only beside a longer one, and alone searches no message
   - who wrote it: "Internal note" for a note, "You" or the colleague's name for what was sent, the participant's name in a group, nothing for the customer
   - the excerpt has about 120 characters around the first match, with names in place of the codes of mentions in groups
8. `search_messages` SHALL return only rows of `app_workspace_ids()`; with none set, nothing.
9. A message deleted by its author, a line of the system and a call of a flow to another system SHALL never be found, by an admin either.
10. After `eraseContact`, the person's name, phone and messages SHALL not be found.
11. A message of any content SHALL be stored as before: 65,000 characters with no space, only emoji, other alphabets.
12. IF the search of messages takes over 5 s THEN the api SHALL answer 503 `search_slow` and the screen SHALL ask for one more word in "Messages", with the other two lists standing. No answer, address or log carries the typed text.
13. An answer to what was typed before SHALL never replace the one of what is typed now.

### S3: open at the message (P1)

14. WHEN someone chooses a message THEN its conversation SHALL open with that message in the middle, highlighted for some seconds, whatever its age; in the conversation already open too, keeping what is being typed.
15. `around` SHALL give up to 25 messages before, the message and up to 25 after, oldest first, with `hasMore` and `hasNewer`; `after` the next 50; an id of another conversation → 400.
16. WHILE there are newer messages than the ones on screen, scrolling down SHALL bring them, and the round arrow SHALL go to the latest ones.
17. WHILE that lasts, a message that arrives or is sent SHALL not be drawn right after an old one; sending goes to the latest ones.
18. A conversation opened at a message SHALL not be marked as read, in the panel or on WhatsApp, WHILE its last message is out of view, however few came after the one found. In view, also right after opening, it is read as always.

- 12 unread after the message, all in the first answer, the last below the fold → still 12 unread; scrolled to the end → read; a short conversation that fits → read

### S4: at hand (P2)

19. Alt + K SHALL put the cursor in the search, by the rules of the shortcuts (AD-037), and be in their list. While a search is on, Alt + ↑/↓ go through its conversations and then its messages, and Enter in the field opens the first row when the results are those of the words in the field; neither over a draft, a file, a reply or a recording.
20. The workspace picked in the filters SHALL be a chip under the field, and nothing of the others is read. Removing the chip widens this search only. With nothing found, the empty state offers "Search in all workspaces".
21. Nothing found → one empty state; each part has its skeleton and its own "Try again"; a list with nothing is not shown while another has something.
22. While a search is on, a change SHALL update the rows on screen without reordering or adding any; the rows of an erased person leave at once.

### S5: ready on its own (P1)

23. WHEN the api starts and the index does not exist, or a build that was stopped left it invalid, THEN it SHALL be built with no table locked against reads or writes, while the api already answers; two api processes starting together build it once; a failure is logged with its code and tried again at growing intervals of at most one hour.
24. WHILE it is not ready, `POST /search/messages` SHALL answer 503 `search_preparing` without reading messages, and the screen SHALL say that the search of messages will be ready in a few minutes, with "Try again" and the other two lists working.

## Out of scope

| Excluded                                         | Why                                                                                 |
| ------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Search by meaning, or tolerant of typing errors  | needs embeddings or an extension; the words of the message are what people remember |
| Search inside one conversation                   | another control in another place; the list already takes one to the newest match    |
| E-mail, custom fields, tags, deals               | not asked for; the tag filter and Sales have their own ways                         |
| A person and a word together, as in "Ana candle" | a second way of matching; after real use                                            |
| Older messages still only on the phone           | they are not stored; "Earlier messages" of the conversation asks WhatsApp for them  |

## Assumptions

| Assumption                                        | Chosen default                     | Rationale                                                                                | Confirmed?            |
| ------------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------- | --------------------- |
| Does the search obey the view (Mine, Waiting...)? | no: everywhere the person can see  | who searches does not know where it is; a department never limits who sees               | y (proxy, 2026-12-24) |
| Does it obey the workspace filter?                | yes, as a visible chip             | who serves many workspaces works on one at a time                                        | y (proxy, 2026-12-24) |
| One result per conversation or per message        | per conversation, its newest match | a repeated word would fill the list with one customer                                    | y (proxy, 2026-12-24) |
| Do internal notes count?                          | yes                                | everyone who opens the conversation reads them                                           | y (proxy, 2026-12-24) |
| Contact with no conversation                      | opens the contact's page           | it already picks the number and asks WhatsApp; opening from the list would repeat it     | y (proxy, 2026-12-24) |
| Shortcut                                          | Alt + K                            | free in the registry and in the browsers; `/` opens the quick replies in the message box | y (proxy, 2026-12-24) |

**Open questions:** none - all resolved or logged above.

## Side effects

| Item              | Applies?                                       | Where                 |
| ----------------- | ---------------------------------------------- | --------------------- |
| Tenant isolation  | yes: a `SECURITY DEFINER` function             | 3, 8                  |
| Access            | yes: three routes, two options of one          | 3, 15                 |
| Error texts       | `search_slow`, `search_preparing`              | 12, 24                |
| Realtime          | listens, publishes nothing                     | 22                    |
| Migration         | functions only, nothing removed or locked long | doors 1 and 2, 11, 23 |
| Screen or control | yes                                            | 1, 14, 19, 21         |
| Copy              | both catalogs                                  | S1 to S4              |
| Contact data      | none stored anew: the index follows the rows   | 10                    |
| Logs              | the typed text is content                      | 12                    |
| Docs              | architecture, db and web AGENTS, decisions     | S4                    |
| Decisions         | AD-146                                         | door 3                |

## Answers

From the product-owner proxy, 2026-12-24:

- "The search ignores the view, the department and the tag" - criterion 2
- "The picked workspace is a chip under the field. Removing it widens this search only" - criterion 20
- One result per conversation; notes count "but they must be recognisable" - criterion 7
- Order right, but "Contacts" reads as if people were missing: "Contacts without a conversation"; 4, 2 and 20 rows, so the messages are in sight - criteria 4, 6
- "The words, the results, the loaded pages and the scroll position stay" - criterion 5
- "Cut the type one more text", "The phone is searched from 3 digits", "The end counts as reached when the last message is in view", "does not reorder them or insert new ones", "tried again while the api runs" - criteria 1, 2, 18, 22, 23
- Does Renato need to decide: "No." - no contradiction with the vision, no cost, reversible - Out of scope

## Differences from the source

None - the request came with no image.

## Sources

- Renato's message of 2026-12-24 in the thread - binding - quoted in English under Problem
