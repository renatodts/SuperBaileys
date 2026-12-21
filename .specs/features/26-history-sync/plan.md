# Gradual WhatsApp history sync

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Store every chat in the pushed history set, newest first, as a resolved conversation with up to `WA_HISTORY_PER_CHAT` messages. `WA_HISTORY_DAYS` and `WA_HISTORY_CHATS` may only set the order or priority of the lane, never drop data. Update criterion 1, its examples and the Assumptions row to match. 2. Remove or narrow the "bootstrap skipped" out-of-scope row, and add the Must never row above. 3. Reword AD-045 so it states the 24 h wake exception. 4. Keep README step 10 as a go-live blocker owned by Renato." - conditions carried by criterion 1, the Must never row "History WhatsApp pushed is discarded by our own caps", the narrowed Out of scope row, AD-045 and README step 10 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at f16a4f5
**Fix pass:** done - F1 a refresh of the newest page no longer turns "Mensagens anteriores" back on once every stored page is loaded (`reachedTop`), so "Sincronizando…" stays on top; F2 only the person's own wheel, touch, key or pointer movement on the timeline lets a scroll to the top ask WhatsApp, never the automatic scroll on open; both became e2e tests in `e2e/tests/history.spec.ts`; from the notes, `history_unavailable` no longer blames the connection; other notes left open in `review.md`
**Side effects check:** all 18 rows walked against `02b0e56..HEAD` - applied: audit sentence (`number.history_sync` in `auditSentence`, guarded by the audit-sentences test), tenant isolation (three columns on `conversations`, already under forced RLS; CHECK in migration 0026), access (both routes 401/403/404 in `history-api.test.ts`), error texts (`history_exhausted`, `history_unavailable`, `not_connected` in `errorText`), queue (`wa-history-<numberId>`, `wa-history-inbound` with schemas, job options and `docs/architecture.md#queues`), realtime (`conversation` after a request, `message` per stored batch), env vars (`WA_HISTORY_*` in config with defaults, `.env.example`, `docker-compose.yml`, README; the Coolify apps need nothing because the defaults are the intended values), migration (0026 additive), screen and copy (timeline top and number dialog in `e2e/tests/history.spec.ts` at 1280x800 and 390x844), WhatsApp behaviour (README real-phone step 10), contact data (more messages and contacts, covered by backlog `lgpd`), logs (counts and ids only), docs, decisions (AD-045); no dependency or paid service - gaps found and fixed: `whatsappUnreadFor` shared the read-receipt filter (fixed through `unmarkedInbound`), e2e seed number needed `connected`
**Docs check:** re-read `docs/architecture.md` (queues, inbound message), `docs/decisions.md`, `.specs/STATE.md`, README (gateway section, real-phone check), `apps/wa-gateway/AGENTS.md`, `apps/worker/AGENTS.md`, `packages/db/AGENTS.md`, `packages/shared/AGENTS.md`, `e2e/AGENTS.md` - updated where they changed; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 1 - high: 6 - C1 Baileys merges every history notification of the first link into one buffered set carrying the last chunk's `syncType` (so a `PUSH_NAME` tail would drop the bootstrap for good): the gateway no longer filters on `syncType`, it classifies each chat (pending on-demand answer or recency window), criterion 1 and the External behavior row; H1 history keys carry no LID/phone alternate: the gateway passes the history chat's `pnJid`/`lidJid` as `chatJidAlt` and history mode accepts it on the business's own messages too (criterion 4), on-demand answers match either form (criterion 18); H2 a page of only stubs or reactions marked `exhausted` or never moved the anchor: emptiness counts raw WhatsApp items, the oldest raw key is kept as `history_anchor` (door 1) and used when older than the oldest stored message, `exhausted` reads as `idle` after 24 h (criteria 18-20); H3 customer messages missed while a number was unlinked landed resolved and unread 0: a synced inbound message newer than the conversation's last message and at most 24 h old wakes it like a live one (criterion 6), still never a bot or a read receipt; H4 the admin button could eat the attendant's budget: attendant requests run at a higher priority, the button takes at most 20 conversations and never more than half the hourly cap, a waiting request reads as failed only after 60 min (criteria 13, 20, 24); H5 a kept failed job blocked its id for a day: the history queue removes failed jobs, a thrown fetch publishes `outcome: failed` (criterion 16); H6 the hourly count lived in memory: it is a Redis sorted set per number, and a re-run job does not ask again within the timeout (criteria 12, 13, 17); also `whatsappUnreadFor` now skips history through the shared `unmarkedInbound` filter (criterion 8), and one-to-one "Baixar" uses the contact's jid (criterion 10)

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

| Must never                                                                                       | Mechanism                                                                                                                                                                                                                                                                                                                                                                           | Criterion      |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| The number gets flagged for hammering WhatsApp with history requests                             | every on-demand request goes through the number's `wa-history-<numberId>` queue: one in flight, at least `WA_HISTORY_INTERVAL_S` (15) s apart, at most `WA_HISTORY_PER_HOUR` (40) per rolling hour per number, counted in Redis so a restart keeps the count; a re-run job never asks twice; the full sync stays off (`syncFullHistory: false`, Baileys' default refusal of `FULL`) | 11, 12, 13, 17 |
| A conversation is asked twice in a row (repeat scrolls, two attendants, the admin button on top) | job id = conversation id; the API answers 202 without queuing while `requested`                                                                                                                                                                                                                                                                                                     | 14             |
| The admin button starves the attendant's scroll                                                  | attendant jobs have priority; the button takes at most 20 conversations and half the hourly cap                                                                                                                                                                                                                                                                                     | 13, 24         |
| A failed request blocks a conversation for a day                                                 | history jobs are removed on failure; a thrown fetch publishes `outcome: failed`                                                                                                                                                                                                                                                                                                     | 16             |
| Synced messages send read receipts (blue ticks for old messages)                                 | `payload.history = true`; the shared `unmarkedInbound` filter skips it                                                                                                                                                                                                                                                                                                              | 8              |
| Synced messages trigger a bot or an AI agent                                                     | the history lane never calls `botOnInbound`                                                                                                                                                                                                                                                                                                                                         | 7              |
| Old messages reopen resolved conversations, put them in "waiting" or count as unread             | only an inbound message newer than the conversation's last message and at most 24 h old wakes it; a conversation created by older messages starts `resolved` with no unread                                                                                                                                                                                                         | 5, 6           |
| A customer who wrote while the number was unlinked is never answered                             | the 24 h wake rule                                                                                                                                                                                                                                                                                                                                                                  | 6              |
| History WhatsApp pushed is discarded by our own caps                                             | every pushed chat is published, newest first; only messages past the newest 30 of a chat wait for scroll-up                                                                                                                                                                                                                                                                         | 1              |
| The first link's history is thrown away for good (Baileys never sends it again)                  | no history set is dropped by `syncType`; each chat is classified on its own                                                                                                                                                                                                                                                                                                         | 1              |
| The same person becomes two contacts and two conversations (LID vs phone number)                 | the history chat's `pnJid` / `lidJid` reach `findOrCreateContact` as the alternate form                                                                                                                                                                                                                                                                                             | 4              |
| A conversation is marked "nothing older" while WhatsApp has older messages                       | emptiness counts raw WhatsApp items; the anchor moves past unstorable items; `exhausted` expires after 24 h                                                                                                                                                                                                                                                                         | 18, 20         |
| A message is stored twice                                                                        | the `(wa_number_id, wa_message_id)` unique index and `onConflictDoNothing`                                                                                                                                                                                                                                                                                                          | 9              |
| Old media downloads in bulk                                                                      | synced media starts `on_demand`; it downloads only on "Baixar"                                                                                                                                                                                                                                                                                                                      | 10             |
| The live inbox slows down while a big first sync is stored                                       | its own `wa-history-inbound` lane                                                                                                                                                                                                                                                                                                                                                   | 2              |
| History asks WhatsApp for one group's metadata per synced group                                  | history never calls `fetchGroup`; groups the number is not in today are skipped                                                                                                                                                                                                                                                                                                     | 3              |
| A synced message overwrites the preview or order of a newer one                                  | `greatest(...)` and the preview `case` already in `ingestInbound`                                                                                                                                                                                                                                                                                                                   | 5              |
| Someone without the right syncs a number's history or another company's conversation             | admin route requires a company admin of the number; conversation route 404s an invisible conversation                                                                                                                                                                                                                                                                               | 19, 25         |
| Message text or phone numbers reach the logs                                                     | ids and counts only (AD-006)                                                                                                                                                                                                                                                                                                                                                        | 26             |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                                                                   | Verified by | Evidence                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| With `syncFullHistory: false` and the default `shouldSyncHistoryMessage`, Baileys processes the `INITIAL_BOOTSTRAP`, `INITIAL_STATUS_V3`, `RECENT`, `PUSH_NAME`, `NON_BLOCKING_DATA` and `ON_DEMAND` notifications and refuses `FULL`, emitting `messaging-history.set { chats, contacts, messages, syncType, ... }` | doc         | baileys 7.2.4 `lib/Defaults/index.js` lines 35-43 and 65-69, `lib/Socket/chats.js` lines 1220-1224, `lib/Utils/process-message.js` lines 415-443, read 2026-12-21 |
| On a first link Baileys buffers events until the app-state sync ends and merges every history notification into one set whose `syncType` is the last chunk's; a live upsert whose key is already in that set is absorbed into it                                                                                     | doc         | `lib/Socket/chats.js` ~1375 and 1283-1295, `lib/Utils/event-buffer.js` 276-347, 313-316, 466-495 (break round 1, C1) - so `syncType` is never used to drop a set  |
| History message keys carry no `remoteJidAlt`; the LID/phone link of a history chat is on the chat object (`pnJid`, `lidJid`)                                                                                                                                                                                         | doc         | `lib/Utils/decode-wa-message.js` 209, `lib/Utils/history.js` 60-77 (break round 1, H1)                                                                            |
| A processed non-`ON_DEMAND` notification is recorded in `creds.processedHistoryMessages`, so a reconnect or restart does not replay the bootstrap                                                                                                                                                                    | doc         | `lib/Utils/process-message.js` lines 421-428                                                                                                                      |
| History messages are `WAMessage`s with the same `key` / `message` / `messageTimestamp` / `pushName` shape as `messages.upsert`, so `toInbound` normalizes them (group messages carry `key.participant`)                                                                                                              | doc         | `lib/Utils/history.js` `processHistoryMessage` (`chat.messages[].message` pushed as is), read 2026-12-21                                                          |
| `fetchMessageHistory(count, oldestMsgKey, oldestMsgTimestamp)` sends a `HISTORY_SYNC_ON_DEMAND` peer-data request to the business's phone (chat jid, oldest id, fromMe, timestamp in ms, count) and returns the request id; the messages arrive later as `messaging-history.set` with `syncType ON_DEMAND`           | doc         | `lib/Socket/messages-recv.js` lines 258-273, `lib/Utils/history.js` line 54                                                                                       |
| The phone answers an on-demand request only while it is online; WhatsApp caps how much one request returns (we ask 50)                                                                                                                                                                                               | assumed     | blocks go-live: README real-phone check step 10 (new), run by Renato; until then the timeout path (criterion 15) covers a phone that never answers                |
| Whether the phone answers "nothing older" with an empty `ON_DEMAND` notification or not at all                                                                                                                                                                                                                       | assumed     | blocks go-live: same step 10; both paths are built (criteria 15, 18) so neither answer breaks the screen                                                          |
| Messages the business sends from the panel come back in history with the same message id                                                                                                                                                                                                                             | doc         | Baileys sends with the id it generated (`generateMessageIDV2`), and history carries the original key; dedupe on `wa_message_id` covers it                         |

## Shape

This reuses `toInbound` (normalize), `ingestInbound` (contacts, conversations, groups, media
status, dedupe), the per-number queue pattern of sends and read receipts, the on-demand media
download of 24-wa-groups ("Baixar"), and the realtime `conversation` event. Every rule that
changes an outcome (what a synced message may change, which conversations the admin button picks,
the request state machine, the pacing) lives in `packages/db/src/history.ts` (new),
`packages/shared` and `apps/wa-gateway/src/history.ts` (new), all reached by their package tests.

1. WhatsApp pushes history -> `session.ts` (exists) `messaging-history.set` listener -> `history.ts`
   (new, gateway) groups the set's messages by chat, whatever its `syncType`: a chat with a
   pending on-demand request keeps everything and answers it; every other chat keeps its last
   `WA_HISTORY_PER_CHAT` (30) messages, chats newest first (no chat is dropped)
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

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a message can now be older than the conversation in the panel; `payload.history = true` marks a message stored from history (read receipts branch on it)                                                                                                                                                                                                                                                                                                                                                   |
| stored data | nothing to migrate: new columns default to `idle`; existing rows are unchanged                                                                                                                                                                                                                                                                                                                                                                                                                             |
| readers     | the timeline (`listMessages`) already orders by `created_at` (= WhatsApp time), so older rows fall in place; the conversation list orders by `last_message_at` (greatest), unchanged; the contact history page (`contacts/[id]/history.tsx`) reads the same timeline and needs nothing; conversation detail gains `history`                                                                                                                                                                                |
| shared code | `ingestInbound(appDb, e, options)` gains `options.history` - callers (`grep -rn "ingestInbound"`): `apps/worker/src/wa.ts` (live lane, unchanged), db tests; `collectReadReceipts` gains a filter - callers: `apps/api/src/routes.ts` (read on open), its tests; `requestMediaFetch` (`groups.ts`) also accepts one-to-one conversations - callers: `apps/api/src/media-routes.ts` (or wherever "Baixar" posts), tests; `SocketLike` gains `fetchMessageHistory` - callers: `socket.ts`, `test/harness.ts` |

```mermaid
erDiagram
    wa_numbers ||--o{ conversations : "has"
    conversations ||--o{ messages : "holds"
    contacts ||--o{ conversations : "counterpart"
    wa_groups ||--o{ conversations : "counterpart"
```

New: `conversations.history_state` (`idle | requested | failed | exhausted`, default `idle`),
`conversations.history_at` (when the state last changed, nullable) and
`conversations.history_anchor` (jsonb `{ waMessageId, fromMe, timestampMs }`, the oldest raw item
WhatsApp returned, nullable) (door 1).

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> requested : scroll to top / admin button
    failed --> requested : "Tentar de novo" / scroll / admin button
    requested --> idle : batch received (older messages stored)
    requested --> exhausted : ON_DEMAND answer with nothing older
    requested --> failed : timeout or fetch error, or requested for more than 60 min (read as failed)
    exhausted --> idle : 24 h later (read as idle)
```

## Surface

| Route                              | In                                                                  | Out                           | Status                                                                                                                                            | Who                                   |
| ---------------------------------- | ------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `POST /conversations/:id/history`  | `{}`                                                                | `{ history: { state, at } }`  | `202`, `409 history_exhausted`, `409 history_unavailable` (no stored WhatsApp message to anchor on, or the number is not connected), `401`, `404` | anyone who can see the conversation   |
| `POST /numbers/:id/history-sync`   | `{ days, conversations }` (days 7, 30 or 90; conversations 1 to 20) | `{ queued: n }`               | `202`, `400 invalid_request`, `409 not_connected`, `401`, `403` (not a company admin), `404`                                                      | company admin of the number's company |
| `GET /conversations/:id` (changed) | -                                                                   | adds `history: { state, at }` | `200`, `401`, `404`                                                                                                                               | as today                              |

## Landing

| One-way door                  | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Alternative rejected                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. conversation history state | migration adds `conversations.history_state text not null default 'idle' check (history_state in ('idle','requested','failed','exhausted'))` `history_at timestamptz` and `history_anchor jsonb`                                                                                                                                                                                                                                                                                                                     | a Redis key per conversation: lost on restart and invisible to the timeline query; a separate table: one row per conversation anyway, more joins |
| 2. queue contracts            | `wa-history-<numberId>` job `wa.history.fetch { tenant, numberId, conversationId, chatJid, chatJidAlt?, anchor: { waMessageId, fromMe, timestampMs }, count: 50, source: 'attendant' \| 'admin' }`, job id `hist-<conversationId>`, priority 1 (attendant) or 10 (admin), removed on completion and on failure; `wa-history-inbound` job `wa.history.batch { tenant, numberId, chatJid, conversationId?, outcome?: 'received' \| 'empty' \| 'timeout' \| 'failed', oldest?: anchor, messages: WaInbound[] (<= 50) }` | history on `wa-inbound` with a flag: the bootstrap's thousands of messages would queue in front of live customer messages                        |
| 3. AD-045                     | history is stored only from what WhatsApp pushes (every pushed chat, its last 30 messages) or a paced on-demand request; never the full sync; synced messages are `payload.history`, never mark read and never trigger bots, and wake a conversation only when a customer message is newer than what is stored and at most 24 h old                                                                                                                                                                                  | -                                                                                                                                                |

- Nothing else in this change is hard to reverse

## Criteria

### S1: The first link fills the inbox with recent conversations (P1)

A number's history push lands as recent conversations and their last messages, quietly.

**Acceptance Criteria**

1. WHEN the gateway receives `messaging-history.set`, whatever its `syncType`, THEN for every chat with no pending on-demand request it SHALL publish one `wa.history.batch` with that chat's newest `WA_HISTORY_PER_CHAT` (default 30) messages that `toInbound` accepts, chats ordered by their newest message, newest first; no chat is dropped for its age or count
   - a chat last active 2 years ago -> published after the recent ones; a chat with 80 messages -> its newest 30; the 400th chat -> published; a merged set whose `syncType` is `PUSH_NAME` but holds bootstrap messages -> published
2. The gateway SHALL publish history batches only to `wa-history-inbound`, and the worker SHALL consume that lane with concurrency 1, separate from `wa-inbound` and `wa-group-inbound`
3. IF a history chat is a group the number is not in today (absent from the session's group list once the first group fetch finished) THEN the gateway SHALL skip it; history SHALL never call `groupMetadata`
4. WHEN a history message's key has no `remoteJidAlt` and its chat carries `pnJid` or `lidJid` THEN the gateway SHALL send the other form as `chatJidAlt`, and history ingest SHALL use it to find or fill the contact also for the business's own messages
   - a CSV contact with only a phone jid and a history chat `@lid` with `pnJid` -> the same contact gains the lid, one conversation
5. WHEN the worker stores a history batch THEN each new message SHALL be stored with `payload.history = true`; a message older than the conversation's last message or more than 24 hours old SHALL NOT change the conversation's `status`, owner, `unread_count` or `bot_hold`; a conversation created only by such messages SHALL start `resolved` with `unread_count` 0; `last_message_at` and the preview move only forward
6. WHEN a history batch holds a customer message newer than the conversation's last message and at most 24 hours old THEN the conversation SHALL count it as unread and wake as a live customer message does (resolved -> waiting)
   - unlinked for two days, the customer wrote 3 hours ago -> waiting, unread 1; wrote 30 hours ago -> stays resolved, unread 0
7. The history lane SHALL NOT call the bot (`botOnInbound`) for any message
8. The read-receipt filter `unmarkedInbound` (used by `collectReadReceipts` and `whatsappUnreadFor`) SHALL NOT select a message with `payload.history = true`
9. IF a history message's WhatsApp id is already stored for the number THEN the system SHALL store nothing for it
10. WHEN a history message carries a fetchable file THEN its media SHALL start `on_demand` (also in one-to-one conversations), and "Baixar" SHALL queue the existing media fetch for it, addressed to the contact's jid in a one-to-one conversation

### S2: Scrolling up fetches older messages, paced (P1)

**Acceptance Criteria**

11. WHEN a `wa.history.fetch` job runs THEN the gateway holding the number's lock SHALL call `fetchMessageHistory(50, { remoteJid: chatJid, id, fromMe }, timestampMs)` once, with at most one request in flight per number
12. The gateway SHALL start a number's history requests at least `WA_HISTORY_INTERVAL_S` (default 15) seconds apart, measured from a Redis record per number that survives a restart
13. IF a number already made `WA_HISTORY_PER_HOUR` (default 40) requests in the last 60 minutes (Redis sorted set `wa:history:<numberId>`) THEN its next job SHALL wait until the oldest of them is an hour old without calling WhatsApp; attendant jobs SHALL run before admin jobs (priority 1 vs 10), and an admin job SHALL wait while the number made half the cap or more in the last hour
    - 40 requests in 50 min -> the 41st waits ~10 min; 20 in the last hour and an admin job -> it waits; an attendant job -> runs
14. WHILE a conversation's job is waiting or running, a new request for it SHALL NOT queue a second job (job id `hist-<conversationId>`), and `POST /conversations/:id/history` SHALL answer 202 with the current state
15. IF no answer for the chat arrives within `WA_HISTORY_TIMEOUT_S` (default 45) THEN the gateway SHALL publish a batch with `outcome: timeout`, and the worker SHALL set `history_state = failed`; a late answer is still stored
16. IF `fetchMessageHistory` throws THEN the gateway SHALL publish `outcome: failed` (worker: `history_state = failed`), and the job SHALL be removed so a new request can queue it again
17. IF a job runs again (stalled after a restart) while its request is less than `WA_HISTORY_TIMEOUT_S` old THEN the gateway SHALL NOT call WhatsApp again and SHALL wait for that answer or time out
18. WHEN an answer for the chat (matched by the job's `chatJid` or `chatJidAlt`) arrives THEN the gateway SHALL publish it with the job's conversation id, `oldest` (the oldest raw item WhatsApp returned) and `outcome: received`, or `outcome: empty` when it holds no raw item older than the anchor; the worker SHALL store `history_anchor = oldest` and set `history_state` to `idle` for `received` and `exhausted` for `empty`
    - 50 raw items, all call stubs -> `received`, nothing stored, `history_anchor` moves back; 0 raw items -> `empty`
19. `POST /conversations/:id/history` SHALL set `history_state = requested` and queue the job with the older of the oldest stored message with a WhatsApp id and `history_anchor` as anchor; 404 for a conversation the caller cannot see; `409 history_exhausted` when exhausted; `409 history_unavailable` when there is no anchor or the number is not `connected`
20. `GET /conversations/:id` SHALL report a conversation `requested` for more than 60 minutes as `failed`, and one `exhausted` for more than 24 hours as `idle`; both accept a new request
21. WHEN an attendant scrolls the timeline to its top THEN the panel SHALL load the next stored page if there is one; when there is none and the state is `idle` or `failed`, it SHALL call `POST /conversations/:id/history` once and show "Sincronizando…" at the top while the state is `requested`; opening a conversation never requests by itself
22. The top of the timeline SHALL show, when no stored page is left: `idle` -> a "Buscar mensagens anteriores" button; `requested` -> "Sincronizando…"; `failed` -> "Não foi possível buscar mensagens anteriores agora." and a "Tentar de novo" button; `exhausted` -> "Não há mensagens mais antigas no WhatsApp."; a realtime `conversation` event refetches the older page and the state

### S3: "Sincronizar histórico recente" on the number (P2)

**Acceptance Criteria**

23. WHEN a company admin presses "Sincronizar histórico recente" on a connected number THEN the panel SHALL ask the period (7, 30 or 90 days, default 30) and how many conversations (1-20, default 10), and on "Sincronizar" call `POST /numbers/:id/history-sync` and show "<n> conversas na fila de sincronização." (or "Nenhuma conversa para sincronizar." for 0)
24. `pickHistoryConversations` SHALL pick the number's conversations with `last_message_at` within the period, newest first, up to the quantity, skipping `exhausted` (fresh), `requested` (fresh), those with no anchor, and those whose anchor is already older than the period start; each picked conversation gets criterion 19's request as an admin job
    - 3 conversations, one exhausted, one with history older than the period -> queued 1
25. `POST /numbers/:id/history-sync` SHALL answer 403 for a non-admin, 404 for an invisible number, 409 `not_connected` unless the number is `connected`, 400 for days outside 7/30/90 or conversations outside 1-20, and write the audit row `number.history_sync` with `{ days, conversations, queued }`
26. New log lines in the gateway and worker SHALL carry ids and counts only (no text, no phone numbers)

## Out of scope

| Excluded                                                | Why                                                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The full history sync (`syncFullHistory: true`)         | Renato's anti-ban concern; on-demand covers older messages                                                  |
| Paging the admin button until the period is filled      | one page per conversation per press keeps the hourly budget predictable; pressing again continues           |
| Chats WhatsApp never pushed in the first link's history | nothing on our side can name them; they appear when someone writes again, then scroll-up fetches their past |
| Edits, deletions and reactions inside history           | history carries messages as they are now; `toInbound` already skips protocol messages                       |
| Contact names from the phone's address book in history  | contacts keep the push-name rule of 03-inbox                                                                |
| A progress bar for the first sync                       | the inbox fills as batches land; no product ask for it                                                      |

## Assumptions

| Assumption                    | Chosen default                                                                                                  | Rationale                                                                | Confirmed? |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| Bootstrap window              | every pushed chat, newest first, its last 30 messages (`WA_HISTORY_PER_CHAT`)                                   | PO: storing a push costs no request, and a dropped chat is lost for good | y          |
| Pacing                        | 15 s between requests, 40 per hour per number (admin at most half), 50 messages per request (env-configurable)  | slower than a person scrolling, enough for an attendant's day            | ny         |
| History-created conversations | `resolved`, no unread, except a customer message under 24 h newer than what is stored wakes it                  | the backlog must not flood "waiting"                                     | ny         |
| Scroll trigger                | the user's scroll to the top, plus a button; never on open                                                      | opening many short chats must not spend the hourly budget                | ny         |
| Admin button                  | 7/30/90 days (default 30), 1-20 conversations (default 10), one page each, company admin only, number connected | "limit of period and quantity"                                           | ny         |
| Old media                     | `on_demand`, "Baixar" in one-to-one chats too                                                                   | ingest note                                                              | ny         |

**Open questions:** none - all resolved or logged above; the two `assumed` External behavior rows are `blocks go-live` (README real-phone step 10, run by Renato).

## Answers

- Q1 bootstrap window: "Partly approved. Keep 30 messages per chat and the env vars. Do not throw away chats Baileys has already pushed, whether they are past 300 or older than 30 days. Store every pushed chat, newest first, as a resolved conversation with its last messages." - criterion 1, Must never, Assumptions
- Q2 pacing: "Approved." - criteria 12, 13
- Q3 history-created conversations: "Approved. [...] the AD-045 text says synced messages "never wake, notify". It must name this 24 h exception" - criteria 5, 6, AD-045
- Q4 scroll trigger: "Approved." - criterion 21
- Q5 admin button: "Approved." - criteria 23-25
- Q6 old media: "Approved. [...] Optional: show the thumbnail WhatsApp includes with the message, if there is one" - criterion 10 (thumbnail left to the existing media rendering)
- Q7 must never / out of scope: "Remove that row, or reduce it to "chats WhatsApp never pushed". Add a "Must never" row: "History WhatsApp pushed is discarded by our own caps". README real-phone step 10 stays a go-live blocker that Renato must run himself." - Out of scope, Must never, External behavior

## Side effects

| Item                    | Applies?                                             | Where                                                       |
| ----------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| Audit sentence          | yes                                                  | `number.history_sync`, criterion 25                         |
| Tenant isolation        | yes, columns on `conversations` (forced RLS already) | door 1                                                      |
| Access                  | yes                                                  | criteria 19, 25                                             |
| Error texts             | yes                                                  | `history_exhausted`, `history_unavailable`, `not_connected` |
| Queue or job            | yes                                                  | door 2, criteria 2, 11-18; `docs/architecture.md#queues`    |
| Realtime                | yes                                                  | criterion 22 (existing `conversation` kind)                 |
| Env var                 | yes                                                  | `WA_HISTORY_*` in config, `.env.example`, compose, README   |
| Migration               | yes, additive                                        | door 1                                                      |
| Screen or control       | yes                                                  | criteria 21-23, e2e at both sizes                           |
| Copy                    | yes                                                  | criteria 22, 23                                             |
| WhatsApp behaviour      | yes                                                  | README real-phone step 10                                   |
| Contact data            | yes, more messages and contacts stored               | already covered by backlog `lgpd` (ingest note)             |
| Logs                    | yes                                                  | criterion 26                                                |
| Deploy, Docs, Decisions | yes                                                  | AD-045                                                      |

## Differences from the source

None - the request has no capture.

## Sources

- Dashboard Backlog `zpa48cjbfwtligjv06d3`, Renato, with its 2026-12-21 ingest note - binding - scope (a)-(d), media, must-nots

## Fixes after merge

- 2026-12-21, first production test: 5 of 6 on-demand requests got no answer from the phone
  (only `history request timed out` in the gateway log). Fix: an unanswered one-to-one request
  asks once more under the chat's other form (phone number or LID), only when the pacing allows
  it at once and counted in it, so a request costs WhatsApp at most two asks; every ask logs its
  jid form, whether an alt exists, the anchor's direction and age (no jid, AD-006); the failed
  state tells the attendant to keep WhatsApp open on the phone.
