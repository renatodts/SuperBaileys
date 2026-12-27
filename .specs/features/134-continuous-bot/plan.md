# A bot that goes on without the team

**Approved:** 2026-12-27 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken: an answer the
limit cut goes to a person; AD-153 says that it amends AD-134; on a bare greeting the AI asks one sentence only when something is pending; no word of the AI or of the summary on the
screen; no summary when a person resolves. The direction itself is Renato's, tapped on a card on 2026-12-27.
**Break round:** a fresh agent read the plan against the code: 11 findings (1 critical, 7 high, 3 medium), all in the criteria below.
**Review:** a fresh code reviewer and a fresh visual reviewer, one fix pass ([review.md](review.md)).
**Side effects check:** migration, queue, contact data, error texts, copy, screen, WhatsApp behavior, docs, decisions - none missing.
**Docs check:** `docs/user-guide.md`, `docs/architecture.md`, `docs/privacy.md`, `docs/decisions.md`, `.specs/STATE.md`, the `AGENTS.md` of `packages/db`, `packages/bot-engine`, `packages/shared` and
`apps/worker`; README still true.

## Problem

Renato, 2026-12-26 (translated): "Build a way to have continuous bots, that do not necessarily go to attendants, but keep talking."
Today 30 minutes of silence, or the message limit, end the bot's run, put the conversation in "Waiting" and hold the bot (`bot_hold`)
until a person resolves it: the customer who comes back gets no answer. Four options were shown to him; on 2026-12-27 he proposed his own and
picked it on a card: "the service is closed, with the option on = make a summary of the main points to put as context in the next conversation".

The card he approved says: one switch for each bot, off in the bots that exist; on silence or at the limit the service closes without going to
the team; the AI writes what the customer wants, what was agreed and what is pending; when they come back the bot answers at once with the
summary; a limit a day avoids endless spending; a person still comes in when the customer asks, or when the AI cannot help or fails; the flow
starts again from its beginning, and only the AI uses the summary; each closing costs one more call.

## Must never

| Must never                                                                | Mechanism                                                                                                                                                | Criterion |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A customer who still waits for an answer is closed                        | the last message must be ours and must have left; otherwise the run ends as today, waiting for a person                                                  | 2         |
| Two robots talk forever                                                   | a limit of bot messages in 24 h for each conversation; past it a person must act                                                                         | 5         |
| A flow that only gives a notice repeats it at every message               | a run with no exchange keeps the re-entry window and the 3 runs a day                                                                                    | 4         |
| A bot comes back after a person chose that it does not                    | only runs that this feature closed are left out of the windows; the 2 h after a person's message stay                                                    | 4         |
| The AI acts on something of an old service                                | the summary goes in the quoted history block, with its rule (AD-134)                                                                                     | 8         |
| A summary is made of someone who is out of the AI, or outlives an erasure | `aiIsOff` asked before the call and before storing; the summary is a row of `messages`, which erasure, retention, merge and number removal already treat | 6, 7      |
| A retried job writes two summaries                                        | one for each run, checked under the conversation's lock                                                                                                  | 7         |
| Bots that exist change                                                    | column defaults to off; with it off every path and every prompt is as today                                                                              | 1         |

## Shape

1. `packages/db/src/schema.ts`, migration 0095: `bot_agents.continuous boolean default false`, `bot_agents.daily_messages integer default 100` (CHECK 1 to 500)
2. `packages/db/src/bot.ts`: `endRun` decides whether the run closes the service; `applyTurn` has the limit a day; `windowOpen` leaves closed runs out
3. `packages/db/src/bot-ai.ts`: a chat step that reached its maximum of answers, or a run near its 60 model calls, ends right after that answer
4. `packages/db/src/bot-summary.ts` (new): what the summary reads, where it is stored, the last one of a conversation
5. `packages/bot-engine/src/summary.ts` (new): its prompt, pure; `ai.ts`: the history block with the summary and with a service that stopped halfway
6. `packages/shared/src/bot.ts`, `apps/worker/src/bot-summary.ts` (new): job `bot.summary` on the queue `bot-ai`
7. `apps/api/src/bot-routes.ts`, the flow's settings in `apps/web`, the bot builder

## Landing

| One-way door | Literal shape                                                                                                | Alternative rejected                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1. Columns   | `continuous`, `daily_messages` on `bot_agents`                                                               | a third mode of the entry rule: it is about how a service ends                                          |
| 2. Mark      | `bot_runs.state.closed = true`; `bot_end` gets `paused: true` with the `resolvedAt` and `botRunId` of AD-134 | new end reasons: every reader of a reason would change                                                  |
| 3. Summary   | a bot's internal note, `payload {botRunId, aiSummary: true}`, seen by the team in the conversation           | a column of the contact: erasure, merge, copy and retention would each need it, and nobody would see it |
| 4. Job       | `bot.summary {workspaceId, conversationId, runId, at}`, id `bot-summary-<runId>`, on `bot-ai`                | a new queue                                                                                             |

## Criteria

### S1: the service closes and the bot comes back (P1)

1. A flow SHALL have the switch "Continuous service", off by default. It applies to one-to-one runs that a message or a department started, by the settings of the run's own flow; groups and webhook runs stay as they are.
2. WITH it on, WHEN a run ends for silence (30 min) or for the message limit THEN the conversation SHALL be resolved, with no hold, `bot_end` saying why, and nothing sent. IF something the customer wrote has no answer after it (one not looked at yet included), or the flow spoke and the AI or call that came next never did, or the limit cut the answer, or the limit found the run out of an AI chat (a script would start again), or the run had already chosen a department, THEN it SHALL wait for a person as today. For silence every part of the answer must have left; for the limit, one that later fails to leave gives the conversation to a person. What a script collected is still written as a note.
3. WHEN an AI chat gives its last allowed answer (maximum of the step), or the run is within one turn of its 60 model calls, THEN the run SHALL end for the limit right after that answer, so the next message starts a new service instead of being left; with a "No decision" that leads to anything but a person, the flow follows it as today. A handoff the flow or the AI chose, a word that calls a person, an AI failure, spent tokens, 3 invalid answers, a loop and a failed HTTP call SHALL keep going to a person; an "End" block keeps what it says about resolving.
4. WHEN a customer writes after a service this feature closed, or after an "End" that resolved a run with an exchange (an answer given or an AI turn), THEN the re-entry hours and the 3 runs a day SHALL not keep the bot out. The entry rule of the flow (always, outside hours, after minutes) and the 2 h after a person's message still apply. Any other run counts in the windows as today. A department whose bot closed the service SHALL get the customer back.
5. WITH it on, bot messages in the conversation, photos included, in the last 24 h (since a person last let the bot in) SHALL not pass "Daily bot message limit per customer" (default 100, 1 to 500). The turn that reaches it ends the run with the new reason `daily_limit`, and the conversation waits for a person.

### S2: the summary (P1)

6. WHEN a run closed by 2, or an "End" that resolved, had an AI turn THEN one job SHALL ask the last AI agent of the run, with its connection, for a summary in Portuguese, at most 1,500 characters: what the customer wants, what was agreed, what is pending, preferences; only what was said; no card number, password or document; facts of the summary before are kept while they still hold. It reads the messages since the service before ended, at most 100 and 500 characters each, and the summary before. No tools. Not for who is out of the AI, nor past 90% of the month's tokens. A failure stores nothing: the next service still has the quoted messages.
7. The summary SHALL be stored once for each run as an internal note of the bot, "Summary of the service", if the conversation still exists, the person is not out of the AI and the flow still has the switch on. Never sent to WhatsApp, never logged. A job retried after the closing asks for it again.
8. WITH the switch on, an AI chat step SHALL get the newest summary at the head of the quoted history. A service closed by 2 is quoted as one that stopped halfway, not as handled: when the customer goes on with the subject, so does the AI, without asking again; with only a greeting, it greets and may ask in one sentence whether they want to go on with what is pending. It still chooses no route, uses no tool and saves nothing because of the history. A service that ended for the limit less than 30 min before is still the same talk: its messages are turns, and the new run knows the actions already done. A summary SHALL be left out once a person resolved or wrote after it. With the switch off every prompt is as today. The reader of risky answers (AD-137) learns that the summary proves no price.

### S3: screens (P1)

9. The flow's settings SHALL show the switch and, with it on, the messages a day, in place of the re-entry hours, with the message limit beside it; the hint of the message limit says what happens then. The bot builder reads, proposes and previews both. The history says the new reason in both languages. Reports count a closed run as finished.

## Side effects

| Item              | Applies? | Where                                                                                                    |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| Migration         | yes      | two columns with defaults; the version before ignores them                                               |
| Queue or job      | yes      | 6, 7: new job type on `bot-ai`; a worker of the version before refuses it, and only that summary is lost |
| Contact data      | yes      | 7: rows of `messages`; erasure test seeded; `docs/privacy.md`                                            |
| Copy, screen      | yes      | 9, both catalogs, visual review                                                                          |
| Error texts       | yes      | `invalid_daily_messages`                                                                                 |
| WhatsApp behavior | yes      | the bot answers again where it was silent; told to Renato                                                |
| Realtime          | yes      | the note refreshes the conversation                                                                      |
| Audit             | no       | `bot_agent.update` already lists the fields                                                              |
| Docs, decisions   | yes      | user guide, architecture, AGENTS.md files, AD-153                                                        |

## Out of scope

| Excluded                                 | Why                                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| The bot writing first to who went silent | Renato did not pick it; risk to the number                                         |
| A summary when a person resolves         | the card is about the bot's closing; the messages are quoted anyway. Offered later |
| Choosing the 30 minutes                  | not asked                                                                          |
