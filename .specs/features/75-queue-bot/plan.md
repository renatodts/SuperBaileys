# A bot linked to an inbox queue

**Approved**: Approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner proxy, 2026-12-22), with the conditions under "Answers"
**Break the plan:** one round, 0 critical, 6 high, 4 medium; all settled below. High: the sweep did not see queues without round-robin (Shape 5); an entry fell to the number's bot (2, 4); a take-back lost the entry (7); the block and an AI chat's own queue end alike (6); the re-entry rules refused an entry (5); a deadlock on the company row (Shape 7). Medium: a transfer to the queue whose bot is talking restarted it (10); a failed job blocked its entry for a day (Shape 5); paths outside `setOwner` (Shape 4); an old timer could start a newly linked bot (3)
**Review:** [review.md](review.md), 1 high and 4 low
**Fix pass:** every finding fixed. `bot.enter` reads what the customer wrote since the entry, so a word that asks for a person is a handoff, as after a number's own wait; a job more than a day late sends nothing; the flow a run continued in counts as its own (10); the dialog says nothing in groups, with bots off, or for the queue whose bot is talking; the limit's line speaks of queue bots; the architecture and AD-095 say that a customer who writes first may still wait for the entry rule. Kept from the notes: the dialog also speaks for a customer silent for a day, whose bot starts when they write

## Problem

A bot answers on a number (54-number-bot). A company with one number and several departments has one
flow for all of them, and since 74-flow-queue-step a flow can put the customer in the right queue,
where nothing happens until a person comes. Backlog item `bot-por-fila` (queued by Renato through
Ingest, 2026-12-22): a queue may have its own bot, a flow (whose steps may be an AI chat), which
answers who enters that queue while no person has the conversation, under the rules bots already have.

When this ships, an admin picks a bot in the queue's form; the triage flow sends a customer to
"Sales" and the Sales bot goes on by itself, and hands to the Sales people when it ends.

## Must never

| Must never                                                        | Mechanism                                                                                                                                                                  | Criterion |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Two bots pass a customer between them for ever                    | an entry gives one run; a bot never re-enters by its own transfer; at most 3 runs of queue bots per conversation in 24 h may come before another bot's transfer starts one | 10, 11    |
| A customer who asked for a person gets another bot                | only the "Transfer to queue" block starts a queue's bot; a handoff word, the AI chat's own queue, silence and failures hold the conversation for a person                  | 6         |
| The bot answers over a person, or after one took the conversation | the entry is taken under the conversation's lock and re-checks waiting, no owner, no hold, not switched off; `setOwner` drops it                                           | 5, 7      |
| Saving a queue's bot writes to everybody waiting there            | only what enters afterwards starts a bot; who already waits is answered, if not held, when they write                                                                      | 4         |
| A stopped worker writes to customers hours later                  | an entry older than 24 h, or of a customer silent for 24 h, starts nothing by itself                                                                                       | 5         |
| The entry is lost or doubled in a crash                           | the entry is a column written with the move; the sweep queues a job with a fixed id, and its retry resumes the stored run instead of starting another                      | 8         |
| A queue uses another company's bot                                | composite foreign key and the check on save                                                                                                                                | 1         |

## Shape

Reuse: `startRun`, `agentServes`, the entry modes, `bot_hold`/`queue_hold` and the 10 s sweep of
AD-076, `resumeRun` for retries. The hold is still what keeps bots out; an entry is the exception.

```mermaid
flowchart LR
  T[flow's queue block, or a person's transfer] --> W[waiting in the queue, queue_bot_at = now]
  N[number feeds the queue, customer writes] --> R{usual entry rules}
  W -->|customer writes| B[queue's bot runs]
  W -->|sweep, at most 10 s| B
  R -->|open| B
  B -->|ends| H[waiting in the queue, bot held]
  H --> P[round-robin or a person]
```

1. `queues.bot_agent_id`, `bot_linked_at`: written by `createQueue`/`updateQueue` only. Changing or
   removing it, or deleting the queue, ends that queue's runs as `agent_off`, as on a number.
2. `servingBot(tx, conversation, number, run)` in `packages/db/src/bot.ts` is the one answer to "which
   bot": a run keeps its source (webhook, queue, number); with no run, the queue's bot, when it is on
   and valid, else the number's. An entry, or a
   conversation with `queue_hold`, is never the number's.
3. `bot_runs.trigger` gains `queue`, with `bot_runs.queue_id`.
4. `conversations.queue_bot_at`: when it entered a queue whose bot has not started yet. Set by
   `moveToQueue` and `endRun`; `bot_hold` stays false meanwhile and `queue_hold` true. Round-robin
   keeps it until its assignment is opened; every other owner change, the phone, a merge into a held
   conversation and switching the bot off clear it.
5. The `inbox-distribute` sweep, for every company with an entry (`queue_bot_entries()`, whatever the
   round-robin and who is online), queues a `bot.enter` job on `bot-events` for each entry that is due
   (hours and minutes checked there), then hands out conversations, never an entry younger than 15 s.
   The job's id is the conversation and the entry's time; a failed one is removed, so the next sweep
   tries again. An entry whose queue's bot no longer serves, or was linked after it, is cleared and
   the conversation held.
6. The `queue` step leaves `queueBot` in the run's state, dropped wherever `queueId` is; only
   `handoff` with it makes an entry.
7. Lock order: company (`FOR NO KEY UPDATE`), flow, conversations by id, queue.

| One-way door | Literal shape                                                                                                                                                                                                                                 | Alternative rejected                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Columns   | `queues.bot_agent_id`, `queues.bot_linked_at`, `bot_runs.queue_id`, `conversations.queue_bot_at`, all nullable; `bot_runs_trigger` CHECK gains `queue`; both references are composite and set null                                            | a table of links: a queue has one bot                                                                                                |
| 2. Entry     | state on the conversation plus a sweep                                                                                                                                                                                                        | a job from each of the ten places that end a run: one forgotten, or one crash, and the customer waits with no bot and no trace of it |
| 3. API       | `botAgentId` (uuid or null) optional on `POST`/`PATCH /queues`; `GET /queues` returns `bot: {id, name, active} \| null`; `GET /bot-agents` and `/bot-agents/:id` return `queues: [{id, name}]`; `GET /numbers` unchanged; 422 `invalid_agent` | a separate route as the number has: the queue already has one form with one save                                                     |

## Criteria

### S1: which bot answers (P1)

1. The queue's form SHALL have an optional "Bot" (none by default) with the flows of its company. A
   flow of another company or a missing one SHALL be refused (`invalid_agent`). The queue's audit row
   SHALL say the bot changed and its name.
2. WHILE a conversation is in a queue whose bot is on THEN that bot SHALL be the one that may answer
   it, not the number's; with no bot, or a bot that is off or invalid, the
   number's rules apply as today, and the number's bot still never answers a conversation held for a person.
   - number with "Triage", its queue with "Sales": a new customer writes -> "Sales" answers
   - number with no bot, its queue with "Sales" -> "Sales" answers
3. WHEN a customer writes in such a conversation that no bot is held out of THEN every rule of the
   number's bot SHALL apply: fresh message sent after the bot was linked (a timer too), one-to-one, contact not marked
   "Do not use bot", re-entry window, 3 runs in 24 h, 2 h after a person, when it answers (always, outside
   hours, after minutes). The answer given at "Resolve" applies the same way.
4. WHEN the queue's bot is changed, removed or switched off, or the queue deleted, THEN its runs SHALL
   end at once and their conversations wait for a person. Setting it SHALL start nothing in the
   conversations already waiting there.

### S2: entering a queue (P1)

5. WHEN a flow's "Transfer to queue" block or a person's transfer puts a one-to-one conversation in a queue
   whose bot is on THEN the bot SHALL start without waiting for a message: after the previous bot's last
   message left, within about 10 s, or at once if the customer writes first, whatever the
   re-entry window, the runs of the day or a person's recent message say. A bot that answers outside hours
   starts only outside them, also when they end while it still waits; one that answers after some
   minutes counts them from the entry, and a person may be given it first. IF the customer had been silent
   for 24 h when it entered, or 24 h passed since it was due, THEN it SHALL start only when they write.
6. The bot SHALL NOT start when the run ended for another reason than that block: a handoff word, the AI chat's
   own queue, "Transfer to attendant", silence, limits, failures. Those wait for a person, held, as in 74.
7. IF, before it starts, a person takes it, replies, moves or resolves it, the phone answers, the bot is switched off there or
   the contact marked, THEN it SHALL not start. When nobody opened what round-robin gave, the entry
   SHALL be as it was before.
8. IF the worker dies between storing the run and queueing its messages THEN the retry SHALL send
   those, once.
9. WHEN the queue's bot ends THEN the conversation SHALL wait in the queue (or the one its block
   chose) held, for round-robin and people; "Return to queue" SHALL NOT start it again after a
   transfer, as today; resolving, or switching the bot on, frees it.
10. A bot whose flow transfers to the queue it is answering, or to another queue with the
    same bot, SHALL just hand it to the people; so SHALL a person's transfer to the queue whose bot is talking.
11. WHEN a bot's transfer would start a fourth run of queue bots in the conversation in 24 h, counted
    after the last time a person let the bot back, THEN the move SHALL happen and the conversation wait for a person; the
    history line SHALL say so. A person's transfer has no such limit.
12. Round-robin SHALL give the bot 15 s to look at an entry, and at a customer message also when only
    the queue has a bot. Groups SHALL never be answered by a queue's bot.

### S3: screens and docs (P1)

13. Team's queue list SHALL show the bot; the bots list and the bot's page SHALL list its queues beside its
    numbers; the number's card SHALL name the bot of its queue when that one answers
    instead. The transfer dialog SHALL say beside a queue whose bot is on that it answers until someone
    takes over, with its hours or delay. The queue's form SHALL say, with a bot picked, that it answers
    instead of the number's, naming those, and that who already waits gets no message. The history line
    of the start SHALL name the bot and the queue. The hint of "Queue for the attendant" SHALL say that people answer there; the "Bot in this conversation" switch and the question at
    "Resolve" SHALL show for these conversations.
14. The bot builder SHALL see which queues a flow is linked to, and refuse to undo a flow linked to one.
15. The user guide, architecture, decisions, STATE and `AGENTS.md` files SHALL describe it.

## Out of scope

| Excluded                             | Why                                     |
| ------------------------------------ | --------------------------------------- |
| more than one bot per number         | the item says the number's choice stays |
| the builder linking a bot to a queue | it links none to a number either        |
| a queue's bot in groups              | groups choose their own flow (AD-044)   |

## Side effects

| Item             | Applies? | Where                                                                                |
| ---------------- | -------- | ------------------------------------------------------------------------------------ |
| Audit sentence   | yes      | 1; `queue.created`/`.updated` say the bot                                            |
| Tenant isolation | yes      | 1; composite keys                                                                    |
| Access           | existing | the queue's own (company admin)                                                      |
| Error texts      | yes      | `invalid_agent` in the queue's form                                                  |
| Queue or job     | yes      | `bot.enter` on `bot-events`; retry in 8                                              |
| Realtime         | yes      | the run's own `message` event; `numbers` screens reload                              |
| Migration        | yes      | additive; an old worker ends a `queue` run as `agent_off` in the seconds of a deploy |
| Screen, copy     | yes      | 13, both languages and sizes, e2e                                                    |
| WhatsApp         | yes      | a bot writes first after a transfer; told to Renato                                  |
| Contact data     | no       | ids only                                                                             |
| Decisions        | yes      | AD-095                                                                               |

**Side effects check:** every row walked against the diff: audit (both sentences say the bot, only when it changed), tenant isolation (composite keys, save checks the company, the definer function returns ids only), error texts, job (one id per entry, retry, no payload text), realtime (runs ended by a change of the queue tell the open chats), migration (additive), screens in both languages and sizes, contact merge (an entry is kept only where nothing keeps bots out) and erasure (no new text about a contact). No gap left
**Docs check:** user guide (queues, bots), architecture (inbox queues, queues table), decisions, STATE, AGENTS of bot-engine, db, worker and shared; no env var, route or queue name added

## Answers (product-owner proxy, 2026-12-22)

- Q1: only the "Transfer to queue" block starts the queue's bot; "Queue for the attendant" promises a person, and its hint says so.
- Q2: after a person's transfer the bot writes first; the dialog makes it a conscious choice.
- Q3: "Return to queue" after a transfer does not bring the bot back; the switch or resolving does.
- Q4: a bot that is off counts as no bot, and the number's never answers a conversation held for a person.
- Q5: 3 runs of queue bots in 24 h, fixed, none for a person's transfer.

Conditions: what the transfer dialog says; what the queue's form says; the history names the bot and the
queue; the user guide says how to bring the bot back (all in 13 and 15).
