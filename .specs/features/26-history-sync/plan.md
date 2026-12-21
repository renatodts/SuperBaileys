# Gradual WhatsApp history sync

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** pending

## Problem

When a company links a WhatsApp number, the inbox shows only messages that arrive after the link.
The gateway ignores the history WhatsApp pushes on the first link (Baileys
`messaging-history.set`, `apps/wa-gateway/src/session.ts` has no listener for it), so an attendant
opening a conversation with a long-time customer sees an empty timeline and has to pick up the
phone to read what was said yesterday. There is no way to ask for older messages either. Asking
WhatsApp for a lot of history at once is what an automation does, and Renato fears it gets the
number flagged. Evidence: Renato's Backlog item "Gateway Baileys adjustment: gradual history sync"
(dashboard Backlog `zpa48cjbfwtligjv06d3`, 2026-12-21), paraphrased: hitting the history hard can
look like a bot; start with the most recent conversations and only their last messages; when the
attendant scrolls up past what is stored, show a "Syncing..." line and fetch more; never end up
without the history; and a button in the number's admin to sync recent history. The ingest note
refines it: (a) recency first, using what Baileys already delivers, never forcing the full sync;
(b) on demand while scrolling, with `fetchMessageHistory` of Baileys 7.2.4, deduplicated by
message id; (c) the admin button with a period and a quantity limit; (d) anti-ban pacing: a
paced queue per number (interval between requests and an hourly cap), never sweeping every
conversation at once, repeated requests for one conversation wait; old media stored as metadata
and downloaded when someone opens it, reusing the inbox media flow; synced messages never send
read receipts and never trigger bots or AI agents.

When this ships, a newly linked number fills the inbox with its most recent conversations and
their last messages, without anything turning "waiting" or unread. In a conversation, an
attendant who scrolls to the top of what is stored sees "Sincronizando…" and older messages
appear a few seconds later; when WhatsApp has nothing older, the timeline says so. A company
admin can press "Sincronizar histórico recente" on a number to fill in the recent conversations,
paced so that WhatsApp is asked at most a fixed number of times an hour.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| The number gets flagged for hammering WhatsApp with history requests | every on-demand request goes through the number's `wa-history-<numberId>` queue: one request in flight, at least `WA_HISTORY_INTERVAL_S` (15) seconds apart and at most `WA_HISTORY_PER_HOUR` (40) per rolling hour per number; the full history sync stays off (`syncFullHistory: false`, Baileys' default refusal of `FULL`) | 9, 10, 11 |
| A conversation is asked twice in a row (repeat scrolls, two attendants, the admin button on top) | the job id is the conversation id, so a second request while one waits is the same job; the API answers 202 without queuing while the conversation is `requested` | 12 |
| Synced messages send read receipts (customer sees blue ticks for old messages) | ingest marks every synced message `payload.history = true`; `collectReadReceipts` skips them | 6 |
| Synced messages trigger a bot or an AI agent | the history lane never calls `botOnInbound` | 5 |
| Old messages reopen resolved conversations, put them in "waiting" or count as unread | history ingest never touches `status`, owner, `unread_count` or `bot_hold`; a conversation it creates starts `resolved` with no unread | 4 |
| A message is stored twice | the existing `(wa_number_id, wa_message_id)` unique index and `onConflictDoNothing` | 7 |
| Old media downloads in bulk (bandwidth, storage, WhatsApp media requests) | a synced message's media starts `on_demand`; it downloads only when an attendant presses "Baixar" | 8 |
| The live inbox slows down while a big first sync is stored | history goes to its own `wa-history-inbound` lane, never `wa-inbound` / `wa-group-inbound` | 2 |
| History asks WhatsApp for one group's metadata per synced group | history events never call `fetchGroup`; groups the number is not in today are skipped | 3 |
| A synced message overwrites the preview or order of a newer one | `last_message_at = greatest(...)` and the preview `case` already in `ingestInbound` | 4 |
| Someone without the right syncs a number's history or another company's conversation | admin route requires `canManage` on the number (company admin); conversation route requires seeing the conversation (404 otherwise) | 15, 21 |
| Message text or phone numbers reach the logs | new log lines carry ids and counts only (AD-006) | 22 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| With `syncFullHistory: false` and the default `shouldSyncHistoryMessage`, Baileys processes the `INITIAL_BOOTSTRAP`, `RECENT`, `PUSH_NAME`, `NON_BLOCKING_DATA` and `ON_DEMAND` notifications and refuses `FULL`; each processed notification is emitted once as `messaging-history.set { chats, contacts, messages, syncType, progress, chunkOrder, peerDataRequestSessionId }` | doc | baileys 7.2.4 `lib/Defaults/index.js` lines 65-69, `lib/Socket/chats.js` lines 1220-1224, `lib/Utils/process-message.js` lines 415-443, `lib/Types/Events.d.ts` lines 23-34, read 2026-12-21 |
| A processed non-`ON_DEMAND` notification is recorded in `creds.processedHistoryMessages`, so a reconnect or restart does not replay the bootstrap | doc | `lib/Utils/process-message.js` lines 421-428 |
| History messages are `WAMessage`s with the same `key` / `message` / `messageTimestamp` / `pushName` shape as `messages.upsert`, so `toInbound` normalizes them (group messages carry `key.participant`) | doc | `lib/Utils/history.js` `processHistoryMessage` (`chat.messages[].message` pushed as is), read 2026-12-21 |
| `fetchMessageHistory(count, oldestMsgKey, oldestMsgTimestamp)` sends a `HISTORY_SYNC_ON_DEMAND` peer-data request to the business's phone (chat jid, oldest id, fromMe, timestamp in ms, count) and returns the request id; the messages arrive later as `messaging-history.set` with `syncType ON_DEMAND` | doc | `lib/Socket/messages-recv.js` lines 258-273, `lib/Utils/history.js` line 54 |
| The phone answers an on-demand request only while it is online; WhatsApp caps how much one request returns (we ask 50) | assumed | blocks go-live: README real-phone check step 10 (new), run by Renato; until then the timeout path (criterion 13) covers a phone that never answers |
| Whether the phone answers "nothing older" with an empty `ON_DEMAND` notification or not at all | assumed | blocks go-live: same step 10; both paths are built (criteria 13, 14) so neither answer breaks the screen |
| Messages the business sends from the panel come back in history with the same message id | doc | Baileys sends with the id it generated (`generateMessageIDV2`), and history carries the original key; dedupe on `wa_message_id` covers it |

## Shape

This reuses `toInbound` (normalize), `ingestInbound` (contacts, conversations, groups, media
status, dedupe), the per-number queue pattern of sends and read receipts, the on-demand media
download of 24-wa-groups ("Baixar"), and the realtime `conversation` event. Every rule that
changes an outcome (what a synced message may change, which conversations the admin button picks,
the request state machine, the pacing) lives in `packages/db/src/history.ts` (new),
`packages/shared` and `apps/wa-gateway/src/history.ts` (new), all reached by their package tests.

1. WhatsApp pushes history -> `session.ts` (exists) `messaging-history.set` listener -> `history.ts`
   (new, gateway) keeps `INITIAL_BOOTSTRAP` / `RECENT` chats with a message in the last
   `WA_HISTORY_DAYS` (30) days, newest chats first, at most `WA_HISTORY_CHATS` (300) chats per
   session and the last `WA_HISTORY_PER_CHAT` (30) messages of each; `ON_DEMAND` keeps everything
   -> one `wa.history.batch` job per chat on `wa-history-inbound` (door 2)
2. Attendant scrolls to the top -> web `inbox.tsx` (exists) -> `POST /conversations/:id/history`
   (new) -> `requestHistory` in `packages/db/src/history.ts` (new) sets the conversation's
   `history_state = requested` (door 1) and returns the anchor (oldest stored message key) ->
   api queues `wa.history.fetch` on `wa-history-<numberId>` (door 2), job id = conversation id
3. Admin presses "Sincronizar histórico recente" -> web `numbers/numbers.tsx` (exists) ->
   `POST /numbers/:id/history-sync` (new) -> `pickHistoryConversations` (new) -> step 2's request
   for each picked conversation
4. `session.ts` (exists) consumes `wa-history-<numberId>` while it holds the number's lock (one
   at a time, paced) -> `sock.fetchMessageHistory(50, anchor key, anchor ms)` -> waits up to
   `WA_HISTORY_TIMEOUT_S` (45) for the `ON_DEMAND` answer for that chat -> step 1's batch with
   `outcome: received | empty | timeout` and the conversation id
5. worker (exists) `wa-history-inbound` -> `ingestHistoryBatch` (new, db) stores each message
   through `ingestInbound` in history mode, then moves `history_state` (`received` -> idle,
   `empty` -> exhausted, `timeout` -> failed) -> realtime `conversation` event (exists)
6. out: the timeline refetches older messages; the conversation list shows the conversations the
   bootstrap created, ordered by `last_message_at` as today

```mermaid
flowchart LR
    WA[(WhatsApp)] -- "1. messaging-history.set" --> GW[session.ts + history.ts]
    WEB[inbox.tsx exists] -- "2. POST /conversations/:id/history" --> API[api routes]
    ADM[numbers.tsx exists] -- "3. POST /numbers/:id/history-sync" --> API
    API -- "requestHistory (door 1)" --> DB[(Postgres)]
    API -- "2. wa-history-numberId (door 2)" --> GW
    GW -- "4. fetchMessageHistory, paced" --> WA
    GW -- "1, 4. wa-history-inbound batch (door 2)" --> WK[worker]
    WK -- "5. ingestHistoryBatch" --> DB
    WK -- "6. realtime conversation" --> WEB
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | a message can now be older than the conversation in the panel; `payload.history = true` marks a message stored from history (read receipts branch on it) |
| stored data | nothing to migrate: new columns default to `idle`; existing rows are unchanged |
| readers | the timeline (`listMessages`) already orders by `created_at` (= WhatsApp time), so older rows fall in place; the conversation list orders by `last_message_at` (greatest), unchanged; the contact history page (`contacts/[id]/history.tsx`) reads the same timeline and needs nothing; conversation detail gains `history` |
| shared code | `ingestInbound(appDb, e, options)` gains `options.history` - callers (`grep -rn "ingestInbound"`): `apps/worker/src/wa.ts` (live lane, unchanged), db tests; `collectReadReceipts` gains a filter - callers: `apps/api/src/routes.ts` (read on open), its tests; `requestMediaFetch` (`groups.ts`) also accepts one-to-one conversations - callers: `apps/api/src/media-routes.ts` (or wherever "Baixar" posts), tests; `SocketLike` gains `fetchMessageHistory` - callers: `socket.ts`, `test/harness.ts` |

```mermaid
erDiagram
    wa_numbers ||--o{ conversations : "has"
    conversations ||--o{ messages : "holds"
    contacts ||--o{ conversations : "counterpart"
    wa_groups ||--o{ conversations : "counterpart"
```

New: `conversations.history_state` (`idle | requested | failed | exhausted`, default `idle`) and
`conversations.history_at` (when the state last changed, nullable) (door 1).

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> requested : scroll to top / admin button
    failed --> requested : "Tentar de novo" / scroll / admin button
    requested --> idle : batch received (older messages stored)
    requested --> exhausted : ON_DEMAND answer with nothing older
    requested --> failed : gateway timeout, or requested for more than 15 min (read as failed)
    exhausted --> [*]
```

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `POST /conversations/:id/history` | `{}` | `{ history: { state, at } }` | `202`, `409 history_exhausted`, `409 history_unavailable` (no stored WhatsApp message to anchor on, or the number is not connected), `401`, `404` | anyone who can see the conversation |
| `POST /numbers/:id/history-sync` | `{ days, conversations }` (days 7, 30 or 90; conversations 1 to 50) | `{ queued: n }` | `202`, `400 invalid_request`, `409 not_connected`, `401`, `403` (not a company admin), `404` | company admin of the number's company |
| `GET /conversations/:id` (changed) | - | adds `history: { state, at }` | `200`, `401`, `404` | as today |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. conversation history state | migration adds `conversations.history_state text not null default 'idle' check (history_state in ('idle','requested','failed','exhausted'))` and `history_at timestamptz` | a Redis key per conversation: lost on restart and invisible to the timeline query; a separate table: one row per conversation anyway, more joins |
| 2. queue contracts | `wa-history-<numberId>` job `wa.history.fetch { tenant, numberId, conversationId, chatJid, anchor: { waMessageId, fromMe, timestampMs }, count: 50 }`, job id `hist-<conversationId>`; `wa-history-inbound` job `wa.history.batch { tenant, numberId, chatJid, syncType, conversationId?, outcome?: 'received' \| 'empty' \| 'timeout', messages: WaInbound[] (<= 50) }` | history on `wa-inbound` with a flag: the bootstrap's thousands of messages would queue in front of live customer messages |
| 3. AD-045 | history is stored only from what WhatsApp pushes or a paced on-demand request; never the full sync; synced messages are `payload.history` and never wake, notify, mark read or trigger bots | - |

- Nothing else in this change is hard to reverse

## Criteria

### S1: The first link fills the inbox with recent conversations (P1)

A number's history push lands as recent conversations and their last messages, quietly.

**Acceptance Criteria**

1. WHEN the gateway receives `messaging-history.set` with `syncType` `INITIAL_BOOTSTRAP` or `RECENT` THEN it SHALL publish, for each chat whose newest message is at most `WA_HISTORY_DAYS` (default 30) days old, one `wa.history.batch` with that chat's newest `WA_HISTORY_PER_CHAT` (default 30) messages that `toInbound` accepts, chats newest first, stopping after `WA_HISTORY_CHATS` (default 300) chats per session
   - a chat last active 29 days ago -> published; 31 days ago -> skipped; a chat with 80 messages -> its newest 30; the 301st chat of a session -> skipped
2. The gateway SHALL publish history batches only to `wa-history-inbound`, and the worker SHALL consume that lane with concurrency 1, separate from `wa-inbound` and `wa-group-inbound`
3. IF a history chat is a group the number is not in today (absent from the session's group list once the first group fetch finished) THEN the gateway SHALL skip it; history SHALL never call `groupMetadata`
4. WHEN the worker stores a history batch THEN each new message SHALL be stored with `payload.history = true`, SHALL NOT change the conversation's `status`, owner, `unread_count` or `bot_hold`, and a conversation the batch creates SHALL start `resolved` with `unread_count` 0; `last_message_at` and the preview move only forward
   - history message newer than the stored last message -> preview updated, status unchanged; older -> nothing on the conversation changes
5. The history lane SHALL NOT call the bot (`botOnInbound`) for any message
6. `collectReadReceipts` SHALL NOT return a message with `payload.history = true`
7. IF a history message's WhatsApp id is already stored for the number THEN the system SHALL store nothing for it and count it as a repeat
8. WHEN a history message carries a fetchable file THEN its media SHALL start `on_demand` (also in one-to-one conversations), and "Baixar" SHALL queue the existing media fetch for it

### S2: Scrolling up fetches older messages, paced (P1)

**Acceptance Criteria**

9. WHEN a `wa.history.fetch` job runs THEN the gateway holding the number's lock SHALL call `fetchMessageHistory(50, { remoteJid: chatJid, id, fromMe }, timestampMs)` once, with at most one request in flight per number
10. The gateway SHALL start a number's history requests at least `WA_HISTORY_INTERVAL_S` (default 15) seconds apart
11. IF a number already made `WA_HISTORY_PER_HOUR` (default 40) requests in the last 60 minutes THEN its next job SHALL wait until the oldest of them is an hour old, without calling WhatsApp
    - 40 requests in 50 min -> the 41st waits ~10 min; 39 -> runs after the interval
12. WHILE a conversation's job is waiting or running, a new request for it SHALL NOT queue a second job (job id `hist-<conversationId>`), and `POST /conversations/:id/history` SHALL answer 202 with the current state
13. IF no `ON_DEMAND` answer for the chat arrives within `WA_HISTORY_TIMEOUT_S` (default 45) THEN the gateway SHALL publish a batch with `outcome: timeout`, and the worker SHALL set `history_state = failed`; a late answer is still stored
14. WHEN the `ON_DEMAND` answer for the chat arrives THEN the gateway SHALL publish it with the job's conversation id and `outcome: received`, or `outcome: empty` when it holds no message older than the anchor; the worker SHALL set `history_state` to `idle` for `received` and `exhausted` for `empty`
15. `POST /conversations/:id/history` SHALL set `history_state = requested` and queue the job with the oldest stored message that has a WhatsApp id as anchor; 404 for a conversation the caller cannot see; `409 history_exhausted` when exhausted; `409 history_unavailable` when no stored message has a WhatsApp id or the number is not `connected`
16. A conversation `requested` for more than 15 minutes SHALL be reported as `failed` by `GET /conversations/:id` and SHALL accept a new request
17. WHEN an attendant scrolls the timeline to its top THEN the panel SHALL load the next stored page if there is one; when there is none and the state is `idle` or `failed`, it SHALL call `POST /conversations/:id/history` once and show "Sincronizando…" at the top while the state is `requested`; opening a conversation never requests by itself
18. The top of the timeline SHALL show, when no stored page is left: `idle` -> a "Buscar mensagens anteriores" button; `requested` -> "Sincronizando…"; `failed` -> "Não foi possível buscar mensagens anteriores agora." and a "Tentar de novo" button; `exhausted` -> "Não há mensagens mais antigas no WhatsApp."; a realtime `conversation` event refetches the older page and the state

### S3: "Sincronizar histórico recente" on the number (P2)

**Acceptance Criteria**

19. WHEN a company admin presses "Sincronizar histórico recente" on a connected number THEN the panel SHALL ask the period (7, 30 or 90 days, default 30) and how many conversations (1-50, default 20), and on "Sincronizar" call `POST /numbers/:id/history-sync` and show "<n> conversas na fila de sincronização." (or "Nenhuma conversa para sincronizar." for 0)
20. `pickHistoryConversations` SHALL pick the number's conversations with `last_message_at` within the period, newest first, up to the quantity, skipping `exhausted`, `requested` (not stale), those with no stored WhatsApp message, and those whose oldest stored message is already older than the period start; each picked conversation gets criterion 15's request
    - 3 conversations, one exhausted, one with history older than the period -> queued 1
21. `POST /numbers/:id/history-sync` SHALL answer 403 for a non-admin, 404 for an invisible number, 409 `not_connected` unless the number is `connected`, 400 for days outside 7/30/90 or conversations outside 1-50, and write the audit row `number.history_sync` with `{ days, conversations, queued }`
22. New log lines in the gateway and worker SHALL carry ids and counts only (no text, no phone numbers)

## Out of scope

| Excluded | Why |
| --- | --- |
| The full history sync (`syncFullHistory: true`) | Renato's anti-ban concern; on-demand covers older messages |
| Paging the admin button until the period is filled | one page per conversation per press keeps the hourly budget predictable; pressing again continues |
| History of conversations the bootstrap skipped (older than 30 days or past 300 chats) | they appear when the customer writes again, then scroll-up fetches their past |
| Edits, deletions and reactions inside history | history carries messages as they are now; `toInbound` already skips protocol messages |
| Contact names from the phone's address book in history | contacts keep the push-name rule of 03-inbox |
| A progress bar for the first sync | the inbox fills as batches land; no product ask for it |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Bootstrap window | 30 days, 300 chats, 30 messages per chat (env-configurable) | "only the most recent and their last messages" | n |
| Pacing | 15 s between requests, 40 per hour per number, 50 messages per request (env-configurable) | slower than a person scrolling, enough for an attendant's day | n |
| History-created conversations | `resolved`, no unread | the backlog must not flood "waiting" | n |
| Scroll trigger | the user's scroll to the top, plus a button; never on open | opening many short chats must not spend the hourly budget | n |
| Admin button | 7/30/90 days (default 30), 1-50 conversations (default 20), one page each, company admin only, number connected | "limit of period and quantity" | n |
| Old media | `on_demand`, "Baixar" in one-to-one chats too | ingest note | n |

**Open questions:** all Assumptions rows above (open), asked to the product-owner proxy; the two `assumed` External behavior rows are `blocks go-live` (README real-phone step 10, Renato).

## Answers

none yet

## Side effects

| Item | Applies? | Where |
| --- | --- | --- |
| Audit sentence | yes | `number.history_sync`, criterion 21 |
| Tenant isolation | yes, columns on `conversations` (forced RLS already) | door 1 |
| Access | yes | criteria 15, 21 |
| Error texts | yes | `history_exhausted`, `history_unavailable`, `not_connected` |
| Queue or job | yes | door 2, criteria 2, 9-14; `docs/architecture.md#queues` |
| Realtime | yes | criterion 18 (existing `conversation` kind) |
| Env var | yes | `WA_HISTORY_*` in config, `.env.example`, compose, README |
| Migration | yes, additive | door 1 |
| Screen or control | yes | criteria 17-19, e2e at both sizes |
| Copy | yes | criteria 18, 19 |
| WhatsApp behaviour | yes | README real-phone step 10 |
| Contact data | yes, more messages and contacts stored | already covered by backlog `lgpd` (ingest note) |
| Logs | yes | criterion 22 |
| Deploy, Docs, Decisions | yes | AD-045 |

## Differences from the source

None - the request has no capture.

## Sources

- Dashboard Backlog `zpa48cjbfwtligjv06d3`, Renato, with its 2026-12-21 ingest note - binding - scope (a)-(d), media, must-nots
