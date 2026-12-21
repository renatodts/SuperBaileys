# History sync progress

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. criterion 12 says a member, test that a non-admin sees the block but not the button; 2. singular and plural in every count line, test n = 1; 3. copy changes (Sincronizando…, Em espera: limite por hora atingido (<used> de <cap> pedidos), Retoma às <HH:MM> in local time, Pedidos na última hora: … (o botão Sincronizar histórico recente usa até <adminPerHour>), admin-only retry hint, Não foi possível carregar o progresso do histórico.); 4. record the answers and two new Must never rows, carry them into AD-047" - conditions carried by criteria 12-16, 18, the Must never table, Answers and AD-047 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at b953e05
**Fix pass:** done - F1 requests over 24 h old are read again, so a job still queued (a number disconnected or stopped for a day) keeps the sync `paused` instead of `done`; with no job left they count as neither (`oldRequested`, db and api tests); F2 the gateway writes an interval-only wait with NX, so a live hourly-cap wait is never replaced and the block stays `waiting` with its resume time (gateway test); from the notes, a refetch that fails now shows the error line above the last data (criterion 16); other notes left open in `review.md`
**Side effects check:** all 18 rows walked against `bf9368d..HEAD` - applied: access (`GET /numbers/history-progress` 401, only visible numbers, in `history-api.test.ts`; RLS in `history-progress.test.ts`), realtime (kind `history` in `realtimeEventSchema` and the web `RealtimeEvent`, published by the worker and both history routes, tested in the worker and api; the inbox ignores it), migration (0030 additive with defaults, backfill tested), tenant isolation (columns on `wa_numbers`, already forced RLS), screen and copy (block on Numbers at 1280x800 and 390x844 in `e2e/tests/history.spec.ts`, Portuguese texts in `apps/web/lib/history.ts` with unit tests), docs, decisions (AD-047), deploy (checked after merge); not applicable: audit (no new action), error texts (no new code), queue (no new queue or payload; Redis keys documented), env vars (none), dependency, WhatsApp behaviour (pacing unchanged, `waitMs` equals `wait().ms` in the gateway test), contact data, logs (no new lines), paid service - gaps found and fixed: the web `RealtimeEvent` type in `chrome.tsx` needed the new kind; the extra column split company names, fixed with a min width
**Docs check:** re-read `docs/architecture.md` (inbound message, queues), `docs/decisions.md`, `.specs/STATE.md`, README (What it does, gateway section), `packages/db/AGENTS.md`, `packages/shared/AGENTS.md`, `apps/wa-gateway/AGENTS.md`, `apps/worker/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md`, `e2e/AGENTS.md` - updated architecture, decisions, STATE, README, db, shared and gateway AGENTS; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 2 - H1 an admin sync held by the hourly cap for over 60 min (or a number disconnected that long) read as `failed`, dropping `pending` to 0 and showing "with failures" instead of waiting/paused: a `requested` conversation over 60 min old now counts as pending while its job `hist-<id>` is still in the queue (criterion 5, a Must never row, an Out of scope row for the timeline); H2 the block showed `used of 40` while an admin sync waited at 20: the wait key carries the `cap` it waits for, the copy shows the button's cap and the waiting line shows `used of cap` (criteria 9, 12, Surface `waitCap`, door 3)

## Problem

A company admin who links a number, or presses "Sync recent history" on it, has no way to see
what the gradual history sync (26-history-sync, AD-045) is doing. The Numbers page shows the
connection and the gateway heartbeat only. History requests are paced (one every 15 s, at most
40 an hour per number, the admin button at most half of that), so a sync of 20 conversations
can sit for most of an hour waiting for the hourly cap, and nothing on screen says so: the admin
cannot tell a sync that is running from one that is waiting, finished or failing. In the first
production test (2026-12-21 06:15 UTC) 5 of 6 on-demand requests went unanswered by the phone,
and the only way to see it was the gateway log. Evidence: Renato's Backlog item `sync-progress`
(2026-12-21 06:24 UTC), paraphrased: show the history sync progress, for example on the Numbers
tab: state (running, waiting for the limit, done), conversations and messages already brought,
requests used in the hourly cap and the next window; a tweak on top of the gradual sync, without
redoing the queue or the limits. The ingest note refines it: per number, a "History sync" block
with the state (running, waiting for the hourly cap, done, with errors), conversations and
messages already brought, requests used in the hourly cap and when the next window opens; it
updates live through the existing realtime events (AD-016); read the counters the gradual sync
already keeps, and where one is missing add only the counter, without changing the queue or the
limits.

When this ships, each number on the Numbers page has a history sync block that says, in plain
Portuguese, whether history is coming in, waiting for the hourly cap (and when the next window
opens), paused because the number is disconnected, finished, or finished with conversations the
phone did not answer; how many conversations and messages history has brought so far; and how
many of the hour's requests are used. It changes while the admin watches, without a reload.

## Must never

| Must never                                                                                     | Mechanism                                                                                                                                                                     | Criterion |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The pacing changes (more requests reach WhatsApp, or the cap moves)                            | `HistoryPacer.waitMs` keeps its result; the new `HistoryPacer.wait` returns the same milliseconds plus why; the gateway only writes two read-only Redis keys beside it        | 9         |
| A message is counted twice, or a repeat batch moves the counters                               | counters move only by the rows `ingestInboundTx` actually inserted (a repeat returns null); history lane runs one batch at a time and the conversation row is locked          | 2, 3      |
| A user sees another company's or agency's sync progress                                        | the route reads through `scoped` (RLS on `wa_numbers` and `conversations`) and returns only visible numbers; Redis is read only for those ids                                 | 6         |
| The inbox, bot list or numbers banner reloads on every history batch of a big sync             | a new realtime kind `history` that only the Numbers page listens for; the inbox ignores it                                                                                    | 7, 8      |
| A request still waiting for the cap or for the number to reconnect is shown as a phone failure | a `requested` conversation over 60 min old counts as pending while its job `hist-<conversationId>` is still queued                                                            | 4, 5      |
| Opening or watching the Numbers page queues a history request or sends anything to WhatsApp    | the progress route and the page's refetches only read Postgres and Redis                                                                                                      | 6, 15     |
| A counter update blocks or drops a history batch                                               | the counters are written in the batch's own transaction; no counter check can reject a batch; the migration backfill computes an aggregate first and updates each number once | 1, 3      |
| Logs or events carry message text, phone numbers or jids                                       | the event carries ids only (AD-016); no new log line carries more than ids and counts                                                                                         | 7         |
| The Numbers page hammers the api during a first sync                                           | the page refetches progress at most once every 3 s on `history` events                                                                                                        | 8         |

## External behavior

None - no third party is called. The feature reads what our own gateway, worker and database
already hold; WhatsApp is not asked anything new.

## Shape

It reuses the history lane, the conversation request states (`historyStateOf`), the gateway's
Redis request log (`wa:history:<numberId>`) and the existing realtime fan-out; it adds only
counters on the number and two Redis keys the gateway writes. The rule that turns those inputs
into a state (`historyProgressOf`) and the counter updates live in `packages/db/src/history.ts`,
tested there; the gateway's wait reason lives in `apps/wa-gateway/src/history.ts`, tested there.

1. `wa.history.batch` -> `processWaHistory` (exists, worker) -> `ingestHistoryBatch` (exists) - also adds the inserted message count and the newly reached conversations to the number's counters (door 1), then the worker publishes one `history` realtime event (door 2)
2. `Session.processHistory` (exists, gateway) - when the pacer makes a job wait, writes `wa:history-wait:<numberId>` `{until, capped}` with the wait as TTL (door 3); on start the gateway writes `wa:history-limits` (door 3)
3. `GET /numbers/history-progress` (new, api) - for each visible number reads counters and request-state counts from Postgres, the hour's request count and the two keys from Redis, and returns `historyProgressOf(...)`
4. `POST /numbers/:id/history-sync` and `POST /conversations/:id/history` (exist) - also publish a `history` event after the commit
5. Numbers page (exists) - shows the block per number; refetches on `history` events (at most once per 3 s), every 30 s while running or waiting, and when the next window time passes

```mermaid
flowchart LR
    G["Session.processHistory (exists)"] -- 2. wa:history-wait, wa:history-limits --> R[(Redis)]
    G -- wa.history.batch --> W["processWaHistory, ingestHistoryBatch (exists)"]
    W -- 1. counters --> P[("wa_numbers (door 1)")]
    W -- 1. history event --> RT[realtime]
    API["3. GET /numbers/history-progress (new)"] --> P
    API --> R
    RT -- 5. history --> UI["Numbers page (exists)"]
    UI --> API
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stored data | three columns on `wa_numbers`; migration backfills `history_messages` and `history_conversations` from messages with `payload.history` (one pass at deploy); `history_last_at` starts null                                                                                          |
| readers     | Numbers page (new block); inbox `onEvent` ignores kind `history`; bots list only reacts to `number` (unchanged)                                                                                                                                                                     |
| shared code | `realtimeEventSchema.kind` gains `history` - parsers: `apps/api/src/realtime.ts` (forwards by agency/company, unchanged); `HistoryPacer.waitMs` callers `session.ts` processHistory and askAlt keep their result; `ingestHistoryBatch` callers: worker `processWaHistory`, db tests |

```mermaid
erDiagram
    wa_numbers ||--o{ conversations : "has"
    conversations ||--o{ messages : "has"
```

New: `wa_numbers.history_messages`, `history_conversations`, `history_last_at`; Redis keys
`wa:history-wait:<numberId>`, `wa:history-limits`; realtime kind `history`.

```mermaid
stateDiagram-v2
    [*] --> none
    none --> running : a batch arrives or a request is queued
    running --> waiting : a request waits for the hourly cap
    waiting --> running : the window opens
    running --> paused : number disconnected with requests pending
    paused --> running : number connected again
    running --> done : nothing pending, no batch for 2 min
    running --> error : nothing pending, a request failed in the last 24 h
    error --> running : new request
    done --> running : new batch or request
```

## Surface

| Route                           | In   | Out                                                                                                                                                                            | Status       | Who                                                              |
| ------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ---------------------------------------------------------------- |
| `GET /numbers/history-progress` | none | `[{numberId, state, conversations, messages, lastBatchAt, pending, failed, requestsUsed, requestsPerHour, adminPerHour, waitCap, nextWindowAt}]`, only numbers the caller sees | `200`, `401` | any member with a session; numbers of other companies are absent |

## Landing

| One-way door              | Literal shape                                                                                                                                                          | Alternative rejected                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1. counters on the number | `wa_numbers.history_messages integer not null default 0`, `history_conversations integer not null default 0`, `history_last_at timestamptz` (migration 0030, backfill) | counting `messages` with `payload ? 'history'` per request: no index by number, a scan of every message on each refetch      |
| 2. realtime kind          | `kind: 'history'` with `agencyId`, `companyId`, `numberId`                                                                                                             | reusing `number`: the inbox and bots list reload the numbers list on it, hundreds of times during a first sync               |
| 3. gateway pacing keys    | `wa:history-wait:<numberId>` = `{"until": <ms>, "capped": <bool>, "cap": <n>}` PX = wait; `wa:history-limits` = `{"perHour": n, "intervalMs": n}` no TTL               | reading the BullMQ delayed jobs from the api: ties the screen to job internals and does not say whether the cap is the cause |

- Nothing else in this change is hard to reverse

## Criteria

### S1: The block shows counters and state from stored data (P1)

An admin opens Numbers and sees, per number, what history brought and whether requests are pending.

**Acceptance Criteria**

1. WHEN a history batch stores messages THEN the worker SHALL add the number of rows it inserted to `wa_numbers.history_messages` and set `history_last_at` to now
   - a batch of 50 new messages -> +50; the same batch again -> +0 and `history_last_at` unchanged
2. WHEN a history batch stores the first history message of a conversation THEN the worker SHALL add 1 to `history_conversations`, and never again for that conversation
   - first batch of a chat -> +1; a second batch of the same chat -> +0; a batch of only repeats -> +0
3. WHEN the migration runs THEN `history_messages` and `history_conversations` SHALL equal the count of messages with `payload.history` and of distinct conversations holding one, per number
4. The api SHALL compute the state with `historyProgressOf` in this order: `paused` when requests are pending and the number is not `connected`; `waiting` when requests are pending and the gateway's wait key says `capped` with `until` in the future; `running` when requests are pending, or a batch arrived in the last 2 min; `error` when a request of the number failed in the last 24 h; `done` when history brought any message; else `none`
   - pending 3, connected, no wait key -> running; pending 3, wait capped until +10 min -> waiting with `nextWindowAt` = until; pending 3, wait key not capped (15 s interval) -> running; pending 3, disconnected -> paused; pending 0, last batch 1 min ago -> running; last batch 3 min ago, failed 2 -> error; failed 0, messages 120 -> done; nothing -> none
5. The api SHALL count as `pending` the number's conversations stored as `requested` whose request is under 60 min old or whose job `hist-<conversationId>` is still in the number's queue, and as `failed` those stored as `failed` with `history_at` in the last 24 h plus those stored as `requested` over 60 min old with no job left in the queue
   - requested 10 min ago -> pending; requested 90 min ago, job still delayed by the cap -> pending; requested 61 min ago, no job -> failed; failed 25 h ago -> neither
6. WHEN any member requests `GET /numbers/history-progress` THEN the api SHALL return one entry per number they can see, and none of another company or agency; without a session 401
7. WHEN the worker stores a history batch that changed anything, or the api queues history requests THEN a `history` realtime event SHALL be published after the commit with `agencyId`, `companyId` and `numberId` only
8. WHEN the Numbers page gets a `history` event THEN it SHALL refetch progress at most once every 3 s; the inbox SHALL ignore `history` events
9. WHEN the gateway delays a history job for pacing THEN it SHALL write `wa:history-wait:<numberId>` with `until` = now + wait, `cap` and `capped` = true when the hourly cap (not the interval) set the wait, with TTL = the wait; the wait itself SHALL equal what `waitMs` returned before this feature
   - 40 requests in the hour, source attendant -> capped, cap 40, until = oldest + 1 h; 20 requests, source admin -> capped, cap 20; 1 request 5 s ago -> not capped, 10 s
   - the key also carries `cap`, the cap the waiting job is held to (40 for an attendant, 20 for the button)
10. WHEN a gateway starts THEN it SHALL write `wa:history-limits` `{perHour, intervalMs}`; the api SHALL use 40 and 15000 when the key is missing

### S2: Requests in the hour and the next window, live (P1)

The admin sees how much of the hourly budget is used and when it opens again.

**Acceptance Criteria**

11. The api SHALL report as `requestsUsed` the count of the number's request times in the last hour in `wa:history:<numberId>`; `requestsPerHour` and `adminPerHour` (half, rounded down) come from `wa:history-limits`
    - 3 entries, one 61 min old -> 2
12. WHEN a member opens the Numbers page THEN each number they see SHALL show a "Sincronização do histórico" block with a state line, "<n> conversas · <m> mensagens trazidas" and "Pedidos na última hora: <used> de <perHour> (o botão Sincronizar histórico recente usa até <adminPerHour>)"; state texts: running "Sincronizando…", waiting "Em espera: limite por hora atingido (<used> de <cap> pedidos)", paused "Pausada: número desconectado", done "Concluída", error "Concluída com falhas", none "Nenhum histórico sincronizado ainda"
13. WHILE the state is `waiting` the block SHALL show "Retoma às <HH:MM>" from `nextWindowAt` in the browser's local time, and WHEN that time passes the page SHALL refetch progress
14. WHILE `pending` > 0 the block SHALL show "<pending> conversas na fila"; WHILE `failed` > 0 it SHALL show "<failed> conversas sem resposta do celular nas últimas 24 h" with the hint "Confira se o celular está ligado e com internet", and for a member who can manage the number "Confira se o celular está ligado e com internet e peça de novo em Sincronizar histórico recente."
15. WHILE the state is `running` or `waiting` the page SHALL refetch progress every 30 s
16. IF the progress request fails THEN the block SHALL show "Não foi possível carregar o progresso do histórico." and keep the rest of the Numbers page working
17. The block SHALL work at 1280x800 and 390x844 (the table's mobile card layout), and have an e2e test for a number with history

18. Every count line SHALL use the singular for 1: "1 conversa · 1 mensagem trazida", "1 conversa na fila", "1 conversa sem resposta do celular nas últimas 24 h"; a member who cannot manage the number SHALL see the block without the "Sincronizar histórico recente" button

## Side effects

| Item               | Applies? | Where                                                                                |
| ------------------ | -------- | ------------------------------------------------------------------------------------ |
| Access             | yes      | criterion 6, api test with two companies                                             |
| Realtime           | yes      | criteria 7, 8; new kind in `realtimeEventSchema`; api test of the publish            |
| Migration          | yes      | criterion 3; additive columns with defaults, old release unaffected                  |
| Tenant isolation   | yes      | columns on `wa_numbers`, already under forced RLS; no new table                      |
| Screen or control  | yes      | criteria 12-17; ui-guidelines; e2e at both sizes                                     |
| Copy               | yes      | criteria 12-14, 16                                                                   |
| Logs               | no       | no new log lines with content                                                        |
| Queue or job       | no       | no new queue or payload field; Redis keys documented in `docs/architecture.md`       |
| Env var            | no       | none added; limits read from what the gateway already has                            |
| WhatsApp behaviour | no       | nothing new reaches WhatsApp (criterion 9 keeps the pacing)                          |
| Deploy             | yes      | CI deploy job checked after merge                                                    |
| Docs               | yes      | `docs/architecture.md`, README numbers section, `apps/*/AGENTS.md` where they change |
| Decisions          | yes      | AD-047                                                                               |

## Out of scope

| Excluded                                                                    | Why                                                                                |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Changing the queue, the pacing or the limits                                | the request says so                                                                |
| A per-conversation list of what failed                                      | the block gives counts; the conversation timeline already shows its own state      |
| Progress inside the inbox or a conversation                                 | the request names the Numbers tab; the timeline has "Sincronizando…" already       |
| A retry button for failed conversations                                     | a new capability; "Sincronizar histórico recente" already asks again               |
| Changing what the conversation timeline shows for a request over 60 min old | `historyStateOf` stays as AD-045 set it; only the Numbers block looks at the queue |
| Totals of history pushed while the gateway ran before this feature          | backfill counts what is stored; `history_last_at` starts empty                     |

## Assumptions

| Assumption                    | Chosen default                               | Rationale   | Confirmed? |
| ----------------------------- | -------------------------------------------- | ----------- | ---------- |
| Who sees the block            | every member who sees the number (read only) | PO proxy Q1 | y          |
| Window for "with errors"      | failures of the last 24 h                    | PO proxy Q2 | y          |
| "Running" from pushed history | a batch in the last 2 min                    | PO proxy Q3 | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 who sees the block: "every member who sees the number, read-only. The numbers list is already visible to them, and the 5-of-6 unanswered problem is something attendants run into too. The \"Sincronizar histórico recente\" button stays admin-only." - criteria 6, 12, 18
- Q2 window for failures: "yes, failures in the last 24 h. Older failures say nothing about the current sync, and 24 h matches the existing \"exhausted reads idle after 24 h\" rule in AD-045." - criteria 4, 5
- Q3 pushed history running window: "yes, running while a batch arrived in the last 2 min." - criterion 4
- Q4 must never: "confirm all seven rows and add two. Opening or watching the Numbers page never queues a history request or sends anything to WhatsApp. A counter update never blocks or drops a history batch." - Must never table, criteria 1, 3, 6, 15
- Copy review: "Running: \"Sincronizando…\", with the ellipsis, to match the timeline. Waiting: \"Em espera: limite por hora atingido (<used> de <cap> pedidos)\". Next window: \"Retoma às <HH:MM>\", in local time. Requests line: \"Pedidos na última hora: <used> de <perHour> (o botão Sincronizar histórico recente usa até <adminPerHour>)\". Load error: \"Não foi possível carregar o progresso do histórico.\"" - criteria 12, 13, 16, 18

## Differences from the source

None - the product matches the source

## Sources

- Renato's Backlog item `sync-progress` (dashboard artifact, 2026-12-21) - non-binding - user: "Por exemplo, na aba Números" - informs where and what the block shows
