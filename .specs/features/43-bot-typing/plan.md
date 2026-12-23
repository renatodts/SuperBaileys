# Bot "simulate an attendant": typing indicator and reply delay

> Superseded in part by AD-068 (2026-12-21): "typing…" showed on no phone without `available`, so the gateway now marks the number online around bot typing only. Rows 45 and criterion 13 below describe the first version.

**Approved**: 2026-12-21 - product-owner proxy: "VERDICT: APPROVE with conditions 1. Change the cancelled-bubble copy to \"Not sent: the bot stopped in this conversation\", and handle the overdue countdown (no negative or stuck \"answers in 0:00\"). 2. Add the three Must never rows from Q6, each with a criterion and a db or worker test. 3. Fix the \"Changes underneath\" domain row to match criterion 3a. 4. Record Q1 to Q5 under Answers as confirmed by the PO proxy, and mark the Assumptions (3..12 s, 50 ms per character, 1..2 s gap) as confirmed. The real-phone check of the indicator (README step 11) stays blocks-go-live, for Renato to run." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none (renumbered from 42-bot-typing / AD-058 at merge time: 42-cloudflare-preset and its AD-058 landed meanwhile)
**Review:** sent at ab6eaaa - fresh reviewer sub-agent on `de6b95b..ab6eaaa`; verdict: changes requested, 2 findings (the docs commit cut the plan's body; no `paused` presence after a cancel although Answers said taken), no behaviour bug
**Fix pass:** done - finding 1: plan body restored from 4665970 with the later lines re-applied; finding 2: the PO's optional `paused` is declined in Answers and criterion 13 (a cancel from `setOwner` or a switch has no worker step to send it; the indicator fades within about 10 s); note fixed in passing: the editor keeps the saved range when the switch is off, so hidden empty fields no longer refuse the save; the e2e seed conversation is resolved and two days old so the Alt+arrow specs keep their list (full e2e 98 passed); other notes left as notes (see review.md)
**Break the plan:** round 1 - critical: 1 - high: 6 - C1 a customer message sent during the wait was taken as the answer to a question not yet delivered: while a run has planned messages, a flow step consumes no answer (criterion 6a), an AI step waits until they are due (6b), handoff keywords still work (6c), new Must never row; H1 `created_at = dueAt` made the AI read a planned reply after a later customer question ("no new message") and broke timeline paging: `created_at` stays the insert time (criterion 4); H2 marking `queued` before `enqueueSend` could lose a message on a crash: the send step queues first (idempotent `clientMessageId`, AD-011 `wa:sent` key) and marks after (criterion 7); H3 phone replies and agent-off after a run's end escaped the cancel: `endRun` cancels on `human`, `conversation_off`, `agent_off`, and the send guard also checks phone messages and the run's agent still active and linked (criteria 9, 10); H4 bridged flows read the entry agent's switch: the switch of the flow the run is on after the turn decides (criterion 3); H5 the AI-agent switch of the Ingest: asked to the PO proxy (Q1); H6 split texts would hit `max_messages` and the group hourly cap sooner: one turn still counts as one message for both (criterion 3a)
**Side effects check:** all rows of `docs/side-effects.md` walked against `origin/main..HEAD` - applied: audit (`bot_agent.update` field `simulate`, generic sentence), access (no new route; `PATCH` field under the existing checks), error texts (`invalid_reply_delay` in `botErrorText`), queue or job (`bot.say` on `bot-events`, `wa-presence-<numberId>`, schemas in `packages/shared`, listed in `docs/architecture.md#queues`), realtime (`message` after a planned turn, a send and a cancel; ids only), migration (0037: additive columns with defaults and a CHECK), screen or control (editor switch and range, bubble lines; e2e `bot-typing.spec.ts` at 1280x800 and 390x844, screenshots checked), copy (Portuguese, PO Q4 wording), WhatsApp behaviour (presence `composing`, separate messages, delays: README real-phone step 11 for Renato), logs (presence lines carry the job id only), decisions (AD-059; AD-027 and AD-032 clauses point at it); no env var, dependency, contact data store or paid service. Gap found and fixed: the 07-read-receipts gateway test asserted "no presence call at all"; its claim narrows to "never `available`" with AD-059 (test comment says so).
**Docs check:** re-read README Bots section and go-live steps, `docs/architecture.md` (bot turn, queues), `packages/db/AGENTS.md`, `packages/shared/AGENTS.md`, `apps/worker/AGENTS.md`, `apps/wa-gateway/AGENTS.md`, `e2e/AGENTS.md`, `apps/web/AGENTS.md`, `docs/decisions.md` - updated README (Simulate an attendant, step 11), architecture (hop 4, `wa-presence` row), the five AGENTS files named, decisions AD-059; `apps/web/AGENTS.md` still true

## Problem

A flow bot (11-bot, AD-032) and its "AI chat" step (16-ai-step, AD-036) answer the instant a
turn is applied: the reply arrives a fraction of a second after the customer's message, with no
"typing…" first, and a turn with several text steps arrives as one joined message (AD-032 "one
WhatsApp message per turn"). Customers read that as a robot. Renato asked (Backlog item
`8rec4d2olzx72pprh6zk`, "simulate an attendant", refined by Ingest on 2026-12-21) for an option
that shows "typing…" for a time that fits each message's length, spaces the replies by a
configurable wait from seconds up to 2 minutes, sends a multi-message reply as separate messages,
and shows in the panel's chat that the bot is waiting or typing. Today nothing in the panel says a
bot reply is coming, and no code sends a WhatsApp presence update (`apps/wa-gateway/src/socket.ts`
exposes no `sendPresenceUpdate`).

When this ships, each flow agent has a "Simulate an attendant" switch (off by default) with a minimum
and maximum wait in seconds (1..120). With it on, every message of that agent (flow steps and AI
answers, one-to-one and in groups) is planned: the customer first sees nothing for a random wait in
the range, then "typing…" for a time proportional to the text, then the message; the texts of
one turn arrive one by one. The attendant sees the planned reply in the chat with "Bot waiting · answers in 0:42" and then "Bot typing…"; if a person assumes or transfers the conversation, or
replies, or switches the bot off before it is sent, the planned reply is cancelled and never
reaches the customer.

## Must never

| Must never                                                                                                                   | Mechanism                                                                                                                                                                                                                                                                                                                                                    | Criterion  |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A bot message reaches the customer after a person assumed, transferred or answered the conversation, or switched the bot off | `setOwner` (every human owner change), `endRunForConversationOff` and `endRunsWhere` cancel the conversation's planned bot messages in the same transaction; the send step re-checks under the conversation lock (owner is a user, `bot_off`, a person's outbound message after the plan, contact "Don't use bot") and cancels instead of sending (db tests) | 9, 10, 11  |
| A customer message sent during the wait is taken as the answer to a question the customer has not received                   | `botOnInbound`/`groupOnInbound`: while the run has planned messages, a flow step (question, menu, wait) consumes the message without answering; an AI step schedules its turn after the last planned `dueAt`; a handoff keyword still ends the run (db tests)                                                                                                | 6a, 6b, 6c |
| A planned message is sent twice (retried job, retried inbound message)                                                       | the send step acts only on a message still `pending` whose `payload.botSay.queued` is unset and queues with the message's `clientMessageId` (AD-011 dedupe) (db and worker tests)                                                                                                                                                                            | 12         |
| Planned replies arrive out of order, or after a later turn's reply                                                           | a turn's plan starts after the latest still-planned bot message of the conversation (db test)                                                                                                                                                                                                                                                                | 6          |
| A planned message is lost (worker stopped between the guard and the queue)                                                   | the send step queues with the message's `clientMessageId` first and marks `botSay.queued` after; a retry re-queues the same id, deduped by the job id and the gateway's `wa:sent` key (AD-011) (worker test)                                                                                                                                                 | 7, 12      |
| Turning the switch on makes flows end early on the message limit                                                             | the messages of one turn count as one toward `max_messages` and the group's hourly cap, as they do joined today (db test)                                                                                                                                                                                                                                    | 3a         |
| An existing agent changes behaviour after the migration                                                                      | `simulate_typing` defaults to false; with it off `applyTurn` takes today's path (joined texts, immediate send) (db test with an existing row)                                                                                                                                                                                                                | 1, 3       |
| A wait outside 1..120 s or min > max is stored                                                                               | CHECK constraints and `updateAgent` 422 `invalid_reply_delay` (db test)                                                                                                                                                                                                                                                                                      | 2          |
| A presence update turns the business number "online" and stops phone notifications                                           | the gateway sends only the chat state `composing` to one chat, never `available` (gateway test asserts the call)                                                                                                                                                                                                                                             | 13         |
| A stale presence update shows "typing" long after (gateway was down)                                                         | presence jobs older than 10 s are dropped without calling WhatsApp, attempts 1 (gateway test)                                                                                                                                                                                                                                                                | 13         |
| A step's timer (idle) runs while the question is still planned                                                               | the turn's `bot.idle` delay starts at the last planned `dueAt` (db test)                                                                                                                                                                                                                                                                                     | 5a         |
| A planned message is sent long after its time, out of context, or stays "waiting" forever                                    | the `send` step fails a message more than 10 min past `dueAt` with `bot_expired`; planning a new turn and `cancelSays` also expire such leftovers; the bubble never counts below 0:00 (db test)                                                                                                                                                              | 12a, 14    |
| Every message of a split group turn quotes the customer (noise)                                                              | only the first planned message of a group turn carries the quote (AD-044); the rest go unquoted (db test)                                                                                                                                                                                                                                                    | 3b         |
| Logs carry message text                                                                                                      | new log lines carry ids and codes only (AD-006)                                                                                                                                                                                                                                                                                                              | 12, 13     |

## External behavior

| Behavior relied on                                                                                                          | Verified by  | Evidence                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baileys `sendPresenceUpdate('composing', jid)` sends a `chatstate` node to that chat only, without the `available` presence | doc + source | `node_modules/baileys` 7.2.4 `lib/Socket/chats.js` `sendPresenceUpdate`: types other than `available`/`unavailable` send `<chatstate to=jid><composing/>`; `markOnlineOnConnect: false` stays (socket.ts)                                 |
| WhatsApp shows "typing…" for about 10 s after one `composing`, and until our message arrives                                | doc          | Baileys docs (mintlify whiskeysockets/baileys chats/presence-status, 2026-12-21): presence "expires after about 10 seconds"; we refresh every 8 s while typing lasts                                                                      |
| The customer's phone shows the indicator while the business number is not `available`                                       | assumed      | not verifiable in the sandbox (web.whatsapp.com blocked); README real-phone check gains a step (11); if it does not show, messages still arrive with the wait, so nothing breaks - `blocks go-live` of the indicator only, Renato runs it |

## Shape

Reuses the bot run machinery (`applyTurn`, `storeTexts`, `retryConsumed`, `setOwner`,
`endRunsWhere`), the `bot-events` delayed-job queue and `enqueueSend`; one new per-number gateway
queue for presence. Every rule that changes an outcome (the plan's times, ordering, cancellation,
the send guard, the settings bounds) lives in `packages/db/src` (`bot-say.ts` new, `bot.ts`,
`bot-agents.ts`, `inbox.ts`), covered by db tests; the gateway only translates a presence job.

1. Agent editor -> `PATCH /bot-agents/:id` (exists) `simulate {on, minSeconds, maxSeconds}` -> `updateAgent` (exists) persists `bot_agents.simulate_typing`, `reply_delay_min_s`, `reply_delay_max_s` (door 1)
2. Customer message or AI answer -> `applyTurn` (exists) - with the agent's switch on: texts are not joined (still split past 4096), `planSays` (new, pure, `bot-say.ts`) gives each text `typingAt`/`dueAt`; `storeTexts` (exists) stores each as `pending` with `payload.botSay {plannedAt, typingAt, dueAt, turnId}` (`created_at` stays the insert time); the outcome's sends carry the plan
3. `deliverBot` (exists, worker) - a planned send becomes delayed `bot.say` jobs on `bot-events` (door 2): `typing` at `typingAt` (and every 8 s until due), `send` at `dueAt`; an unplanned send is queued at once as today
4. `bot.say` `typing` -> `botSayStep` (new, `bot-say.ts`) checks the guard, then `enqueuePresence` (new, `packages/shared`) on `wa-presence-numberId` (door 3) -> gateway `Session` (exists) `sendPresenceUpdate('composing', jid)`
5. `bot.say` `send` -> `botSayStep` checks the guard under the conversation lock: cancel (`failed`, `bot_cancelled`) or hand back the send -> `enqueueSend` (exists, priority 10), then `markSayQueued` sets `botSay.queued`
6. `setOwner` (exists, every human owner change) and `endRun` (exists) on `human` / `conversation_off` / `agent_off` -> `cancelSays` (new, `bot-say.ts`) fails the conversation's planned messages
7. Inbox timeline (exists) returns `botSay` on a planned bot message; `Bubble` (exists) shows "Bot waiting · answers in m:ss" / "Bot typing…"

```mermaid
flowchart LR
    E[agent editor] -->|1 PATCH /bot-agents/:id| U[updateAgent] --> A[(bot_agents simulate_typing, reply_delay_min_s, reply_delay_max_s)]
    C[customer message / AI answer] -->|2| T[applyTurn + planSays + storeTexts] --> M[(messages pending + botSay)]
    T -->|3| D[deliverBot] --> Q[bot-events bot.say]
    Q -->|4 typing| S[botSayStep] --> P[wa-presence-numberId] --> G[gateway Session sendPresenceUpdate]
    Q -->|5 send| S --> W[enqueueSend wa-send]
    H[setOwner / endRunForConversationOff / endRunsWhere] -->|6| X[cancelSays] --> M
    M -->|7| B[timeline + Bubble]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "one WhatsApp message per turn" (AD-032) now holds only with the switch off; with it on each text is its own message, but a turn still counts as the messages it would send joined toward `max_messages` and the group hourly cap (criterion 3a). A bot message `pending` may now be "planned" (`payload.botSay`), not yet queued.                                                                                                                                                                                                                                                                                                                                                                                                              |
| stored data | three new `bot_agents` columns with defaults (nothing to backfill); `messages.payload.botSay` on new bot messages only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| readers     | inbox timeline (`botSay` field), `Bubble`, agent editor; the AI context reads planned messages as said (they will be unless cancelled)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| shared code | `applyTurn` - callers `botOnInbound`, `groupOnInbound`, `startRun`, `bot-ai.ts` `applyAiTurn` (and the CRM-tools path that calls it): all get the plan when the agent's switch is on. `storeTexts` - only `applyTurn`. `retryConsumed` - planned pending messages are re-planned as `bot.say` jobs (same ids) instead of an immediate send. `setOwner` (inbox.ts, every human owner change), `endRunForConversationOff`, `endRunsWhere` (agent off/delete, number unlink, contact "Don't use bot") gain `cancelSays`. `deliverBot` - callers `processWaInbound`, `processBotJob`, `processBotAi`. `SocketLike` gains `sendPresenceUpdate` (fake socket in the gateway harness too). `finishSim` ("Test") unchanged: no delays in the test chat. |

```mermaid
erDiagram
    bot_agents ||--o{ bot_runs : "started"
    bot_runs ||--o{ messages : "planned (payload.botRunId, botSay)"
    conversations ||--o{ messages : "has"
```

New: `bot_agents.simulate_typing` (boolean, not null, default false), `reply_delay_min_s`
(integer, not null, default 3), `reply_delay_max_s` (integer, not null, default 12), CHECK each
1..120 and min <= max (door 1). No new table.

```mermaid
stateDiagram-v2
    [*] --> planned : applyTurn with simulate on (pending, botSay)
    planned --> typing : typingAt reached (presence sent)
    typing --> queued : dueAt, guard passes (botSay.queued, enqueueSend)
    planned --> cancelled : person assumes/transfers/replies, bot off, agent off (failed, bot_cancelled)
    typing --> cancelled : same, or guard fails at send
    queued --> sent : gateway update (exists)
    queued --> failed : send fails or expires (exists)
```

## Surface

| Route                                        | In                                                                                                               | Out                                                                                         | Status                                                                                | Who                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------- |
| `PATCH /bot-agents/:id`                      | adds `simulate: {on: boolean, minSeconds: int 1..120, maxSeconds: int 1..120}` (all three required when present) | `{id}`                                                                                      | 200; 422 `invalid_reply_delay` (out of range, not whole, min > max); 403/404 as today | company admins and agency masters (unchanged) |
| `GET /bot-agents/:id`                        | -                                                                                                                | adds `simulate: {on, minSeconds, maxSeconds}`                                               | 200; 403, 404 as today                                                                | as today                                      |
| `GET /conversations/:id/messages` (timeline) | -                                                                                                                | a planned bot message adds `botSay: {typingAt, dueAt}` (ISO) while `pending` and not queued | 200; 401, 404 as today                                                                | as today                                      |

Queue contracts (`packages/shared`): `bot.say` on `bot-events`
`{type:'bot.say', agencyId, companyId, conversationId, messageId, step:'typing'|'send', at}`, job
id `bot-say-<messageId>-<step>` (`typing` refreshes add `-<n>`); `wa.presence` on
`wa-presence-<numberId>` `{type:'wa.presence', numberId, agencyId, companyId, at, to, state:'composing'|'paused'}`.

## Landing

| One-way door                      | Literal shape                                                                                                                                                                                                                                                                                                                                                             | Alternative rejected                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Settings per flow agent        | `ALTER TABLE bot_agents ADD simulate_typing boolean NOT NULL DEFAULT false, ADD reply_delay_min_s integer NOT NULL DEFAULT 3 CHECK (reply_delay_min_s BETWEEN 1 AND 120), ADD reply_delay_max_s integer NOT NULL DEFAULT 12 CHECK (reply_delay_max_s BETWEEN 1 AND 120), ADD CHECK (reply_delay_min_s <= reply_delay_max_s)`; API `simulate {on, minSeconds, maxSeconds}` | a second switch on `ai_agents` (an AI agent never sends by itself: it always speaks inside a flow agent's run, so the flow's switch already covers its answers, and two switches could disagree)                         |
| 2. `bot.say` job on `bot-events`  | as in Surface; consumed by the existing `bot-events` worker (concurrency 1)                                                                                                                                                                                                                                                                                               | holding the turn with a sleep (blocks the inbox lane, lost on restart); BullMQ `delay` on the `wa-send` job itself (cannot be cancelled when a person assumes, and the gateway would send presence without the db guard) |
| 3. `wa-presence-<numberId>` queue | consumed only by the number's lock holder, outside the send limiter, attempts 1, dropped after 10 s                                                                                                                                                                                                                                                                       | sending presence from the `wa-send` job (couples typing to the send, cannot show typing before the wait ends)                                                                                                            |

- Nothing else in this change is hard to reverse

## Side effects

| Item               | Applies?                                                                                                                        | Where              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Audit sentence     | yes: `bot_agent.update` detail `fields` gains `simulate`; the generic sentence covers it                                        | criterion 2        |
| Tenant isolation   | no new table; new columns on RLS table `bot_agents`                                                                             | migration          |
| Access             | no new route; `PATCH` field under the existing checks                                                                           | criterion 2        |
| Error texts        | `invalid_reply_delay` in `botErrorText`                                                                                         | criterion 2        |
| Queue or job       | yes: job type `bot.say`, queue `wa-presence-<numberId>` (schemas in `packages/shared`, listed in `docs/architecture.md#queues`) | criteria 4, 5, 13  |
| Realtime           | yes: planned, cancelled and queued messages publish `message` (ids only)                                                        | criteria 4, 9, 14  |
| Env var            | no                                                                                                                              | -                  |
| Migration          | yes, additive (three columns with defaults, CHECKs)                                                                             | door 1             |
| Screen or control  | editor fields, bubble states; 1280x800 and 390x844, e2e                                                                         | criteria 2, 14, 15 |
| Copy               | Portuguese labels, user-guiding help (ui-guidelines copy rule)                                                                  | criteria 2, 14     |
| Dependency         | no                                                                                                                              | -                  |
| WhatsApp behaviour | yes: presence `composing`, separate messages, delays; README real-phone step 11 for Renato                                      | criterion 13       |
| Contact data       | no new store                                                                                                                    | -                  |
| Logs               | presence/say lines with ids only                                                                                                | criteria 12, 13    |
| Paid service       | no                                                                                                                              | -                  |
| Deploy             | after merge, CI deploy green                                                                                                    | -                  |
| Docs               | README Bots + step 11, architecture (bot turn, queues), AGENTS of db/worker/gateway/shared/web                                  | -                  |
| Decisions          | AD-059                                                                                                                          | -                  |

## Criteria

### S1: a flow agent with "Simulate an attendant" answers late, with typing, one message at a time (P1)

The customer gets each reply after a wait and "typing…", in order, through the guard.

**Acceptance Criteria**

1. WHEN an agent's `simulate_typing` is false THEN `applyTurn` SHALL store and queue its texts exactly as today (joined, sent at once, no `botSay`)
2. WHEN an admin saves `simulate {on, minSeconds, maxSeconds}` THEN the system SHALL store it, return it on `GET /bot-agents/:id`, and audit `bot_agent.update` with field `simulate`; IF a value is not a whole number in 1..120 or min > max THEN 422 `invalid_reply_delay` and nothing changes
   - `{on:true, minSeconds:5, maxSeconds:5}` -> stored; `{minSeconds:0}` -> 422; `{minSeconds:30, maxSeconds:10}` -> 422; `{maxSeconds:121}` -> 422
3. WHEN the switch of the flow the run is on after the turn (the bridged flow's agent when the turn bridged, else the run's agent) is on THEN `applyTurn` SHALL store each text of the turn as its own message (split past 4096 as today)

Counting rule for the limits.

3a. WHEN a planned turn is stored THEN its messages SHALL count toward `max_messages` (`capTurn`) and the group's hourly cap as the number of messages the turn would send joined (one for a turn under 4096 characters), the same as with the switch off
4. WHEN the switch is on THEN `planSays` SHALL give message i a typing time `typingMs = clamp(length × 50 ms, 1.5 s, 15 s)`, and: message 0 `dueAt = max(start + wait, now + typingMs)` with `wait` uniform in [min, max] seconds and `start` the triggering customer message's time (now when there is none); message i>0 `dueAt = previous dueAt + 1..2 s + typingMs`; `typingAt = dueAt − typingMs`; each stored `pending` with `payload.botSay {plannedAt, typingAt, dueAt, turnId}` (`created_at` the insert time, so the AI context and the timeline keep the order things were decided), and the conversation's realtime `message` published

- 40 chars -> typing 2 s; 1000 chars -> 15 s; 10 chars -> 1.5 s; min=max=10, start = now, text of 40 chars -> due now+10 s, typing from now+8 s

5. WHEN a planned send is delivered THEN the worker SHALL add `bot.say` `typing` at `typingAt` (and one more every 8 s while due is more than 10 s away) and `bot.say` `send` at `dueAt` on `bot-events`, and SHALL NOT queue `wa-send` before the send step
   3b. WHEN a group turn is planned THEN only its first message SHALL quote the message it answers

5a. WHEN a planned turn schedules its `bot.idle` job THEN the delay SHALL be counted from the turn's last `dueAt`

6. WHEN a turn is planned while the conversation still has planned bot messages THEN its `start` SHALL be no earlier than the latest of their `dueAt` + 1 s, so replies leave in order

Customer messages that arrive during the wait.

6a. WHEN a customer message reaches an active run that still has planned messages and the run waits on a flow step (question, menu, wait) THEN the system SHALL consume it without answering the step (no effect, no retry count, no state change)

- menu planned, customer sends "?" twice -> run still on the menu, no `invalid_answer`; question "What is your name?" planned, customer sends "is anybody there?" -> name unchanged
  6b. WHEN the same happens at an AI step THEN the AI turn SHALL be scheduled no earlier than the latest planned `dueAt` + the usual debounce, and read the message
  6c. WHEN that message has a handoff keyword THEN the run SHALL end `customer_asked` as today, its planned messages cancelled first and the handoff text planned after

7. WHEN the `send` step runs and the guard passes THEN the system SHALL queue the message with its `clientMessageId` and priority 10, then set `botSay.queued` and publish `message`; the gateway's `sent` update (exists) ends it as today
8. WHEN the `typing` step runs and the guard passes THEN the system SHALL queue one `wa.presence` `composing` to the conversation's recipient (the contact, or the group's JID)

### S2: a person or a switch stops a planned reply (P1)

**Acceptance Criteria**

9. WHEN a person assumes, transfers, releases or resolves the conversation (`setOwner`, also with no active run: a handoff farewell), or a run ends `human` (a reply from the business phone included), `conversation_off` or `agent_off` (agent off or deleted, number unlinked, contact "Don't use bot") THEN the system SHALL fail every still-planned bot message of the conversation with `bot_cancelled` in the same transaction
10. IF at the `send` step the conversation is owned by a user, has `bot_off`, its contact has "Don't use bot", has an outbound message by a person or from the business phone created after `botSay.plannedAt`, or the run's agent is deleted, inactive or no longer linked to the number (or the group) THEN the system SHALL fail the message `bot_cancelled` instead of sending, and publish `message`
11. IF at the `typing` step the same guard fails, or the message is no longer planned THEN the system SHALL send no presence
12. WHEN a `bot.say` step or the triggering inbound job is retried THEN the system SHALL send the message at most once: a step acts only on a `pending` message without `botSay.queued`; `retryConsumed` re-adds the `bot.say` jobs of planned messages (same job ids) instead of sending them at once

12a. IF a `send` step runs more than 10 min after `dueAt` (worker down, lost job) THEN the system SHALL fail the message `bot_expired` instead of sending; planning a new turn or `cancelSays` SHALL also expire planned messages of the conversation that are more than 10 min overdue

### S3: WhatsApp presence through the gateway (P1)

**Acceptance Criteria**

13. WHEN the gateway holding the number takes a `wa.presence` job THEN it SHALL call `sendPresenceUpdate(<state>, <recipient JID>)` once with the job's state (`composing` from the bot; `paused` reserved for Inbox v2), and never `available`; IF the job is older than 10 s, or the recipient is invalid, THEN it SHALL drop it without calling WhatsApp; the log line carries ids only

### S4: the attendant sees the bot waiting and typing (P1)

**Acceptance Criteria**

14. WHEN the chat shows a planned bot message THEN its bubble SHALL show the text with "Bot waiting · answers in m:ss" (counting down) before `typingAt`, "Bot typing…" from `typingAt` to `dueAt`, and the usual pending label once due (never a count below 0:00); a cancelled one SHALL show "Not sent: the bot stopped in this conversation" (failed `bot_cancelled` or `bot_expired`); at 1280x800 and 390x844
15. WHEN an admin opens a flow agent's settings THEN the editor SHALL show a "Simulate an attendant" switch with help text and, when on, "Wait from" / "up to" seconds fields; saving shows the 422 text from `botErrorText` when refused

## Out of scope

| Excluded                                       | Why                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| Delays and typing in "Test" (editor test chat) | the test chat is for checking the flow's logic; waiting there slows the admin down |
| Typing indicators for human attendants         | Backlog "Inbox v2" (Ingest note); it can reuse `enqueuePresence`                   |
| A switch per AI agent                          | door 1: the flow agent's switch covers AI answers                                  |
| "Recording audio…" presence                    | the bot sends only text                                                            |
| Reading the customer's own typing              | not asked                                                                          |

## Assumptions

| Assumption                       | Chosen default                 | Rationale                                                                   | Confirmed? |
| -------------------------------- | ------------------------------ | --------------------------------------------------------------------------- | ---------- |
| Default range                    | 3..12 s                        | quick enough not to annoy, slow enough to look human                        | y - PO Q2  |
| Typing speed                     | 50 ms per character, 1.5..15 s | a fast typist; long texts would otherwise keep the customer waiting minutes | y - PO Q3  |
| Gap between messages of one turn | 1..2 s plus typing             | a person sends consecutive messages quickly                                 | y - PO Q3  |

**Open questions:** Q1-Q5 asked to the product-owner proxy (see Answers); Q6 `blocks go-live`: the indicator on a real phone, README step 11, Renato runs it.

## Answers

- Q1 where the switch lives: "(a), on the flow agent only. An AI agent only ever speaks inside a flow agent's run, so one switch covers both flow steps and AI answers. Two switches could disagree. Ingest's \"in the flow and in the AI agent\" was about what gets delayed, not where the setting lives, and (a) delivers that. The Builder's flow catalog carries the option." - door 1, Out of scope
- Q2 defaults and range: "accept. Off by default, whole seconds 1..120, default 3..12 s." - criterion 2, Assumptions
- Q3 typing time: "accept. 50 ms per character, clamped to 1.5..15 s ... Following messages come 1..2 s after the previous one, plus their own typing time." - criterion 4
- Q4 panel copy: "accept, with one change ... Use the neutral \"Not sent: the bot stopped in this conversation\" ... the bubble must not count down below 0:00." - criteria 14, 15
- Q5 behaviour rules: "accept (a) and (b)." - criteria 3a, 6a-6c
- Q6 must never: "add these rows" (timers during the wait, stale or stuck planned message, group quotes in split turns) - criteria 3b, 5a, 12a
- Out of scope: "confirmed." Optional, not taken: a cancel sends no `paused` (a cancel from `setOwner` or a switch has no worker step to send it; the indicator fades within about 10 s); the queue accepts `paused` for Inbox v2 - criterion 13

## Differences from the source

None - no binding capture; the backlog item's text is the source.

## Sources

- Backlog item `8rec4d2olzx72pprh6zk` (Renato, refined by Ingest 2026-12-21) - binding - scope above
- Renato 2026-12-21 15:43 UTC: prioritize bot/agent features - non-binding - order only
