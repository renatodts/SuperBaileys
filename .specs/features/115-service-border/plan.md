# A new service does not act on the one before

**Approved**: 2026-12-23 - product-owner proxy: "APPROVE with conditions" (Approved by proxy under Renato's standing authorization of 2026-12-20). All four are in the criteria: the softer heading after a switch-on (2, 4), a switch-on during a run is no border (4), old facts are confirmed before they are saved (2), "any news on my order?" goes on (2)
**Break the plan:** round 1 - critical: 2 - high: 2 - C1 a message sent in the second of the resolve, or delivered late, became history: the time the bot looked at it counts (1); C2 "resolve, then on" left an unanswered request in the new service: the resolve closes everything (1); H1 releasing a conversation lets the bot in too: same border as switching it on (4); H2 joining two contacts brings the other conversation's resolve along: accepted, see Not done
**Review:** fresh reviewer at af19768 - critical: 0 - high: 0 - medium: 2
**Fix pass:** done - what may still be open is no longer called handled in the prompt; an answer that failed to leave answers nothing; the decision row is complete; a test of a release. Not fixed: a switch-on sent from a stale tab while bot A serves is a border for the bot A hands over to
**Side effects check:** done - Copy (Portuguese model texts), Decisions, Docs; no table, queue, route or screen changed; the mark on `bot_end` holds a time and a run id - none
**Docs check:** done - architecture (AI step), user guide (AI chat), `AGENTS.md` of db and bot-engine, STATE and decisions; privacy says nothing of the split

## Problem

Renato, 2026-12-23, with a screenshot of a real conversation: a customer had asked for a person, the
conversation was resolved with the bot on, and later the customer wrote only "hey". The AI chat step
handed the conversation over at once, with the summary "the customer chose option 1 to talk to a
person", which belonged to the finished service. He wants the bot to "know the history, as a summary,
but without throwing it anywhere".

Cause: `contextRows` (`packages/db/src/bot-ai.ts`) reads the last 30 messages of the conversation and
`aiMessages` (`packages/bot-engine/src/ai.ts`) sends them all as turns of one chat. Nothing says where
the current service began.

## Must never

| Must never                                                         | Mechanism                                                                                  | Criterion |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | --------- |
| The AI reads a finished request as a turn it must answer           | earlier messages leave the turns and become one quoted block with a rule                   | 1, 2      |
| A message the customer still waits on is taken for history         | the border of a switch-on leaves the customer's unanswered messages in the current service | 4         |
| A bot that hands over to another bot loses what the customer asked | a run's start is no border: only a resolve or a person switching the bot on is             | 5         |
| A deal is made from a purchase of an earlier service               | the fill of a deal step gets the same split                                                | 6         |

## What already stops at the border

Checked in the code: variables, answers, retries, chosen queue, AI turn count, actions done and search
links live in `bot_runs.state`, which every run starts empty (`emptyState`, `startRun`). A bridge keeps
them, inside the same run. Contact fields and tags stay on purpose: they are the memory of the customer.
Group turns read only what their run consumed.

What does cross: the messages of the AI step, the messages of a deal fill, the customer's photos, and
the timer of a bot that enters after some minutes (a message of the finished service that asked for a
person starts the bot of the new one as a handoff).

## Shape

1. The border is read from the history lines the conversation already has, no migration: a person's
   `resolve`, a bot's `bot_end` that resolved (new mark `resolvedAt` with its `botRunId`), a person's `release` or `bot_on`.
2. `packages/db` marks each context message `earlier` or not (`src/service-border.ts`, new).
3. `packages/bot-engine` writes the earlier ones as one block before the turns: a line for each message,
   cut at 300 characters, at most 30 messages in all as today. No model writes a summary: it would cost
   a call for each service and could repeat the same mistake.
4. The system prompt gains a rule only when there is such a block: it is context, not a request; choose
   a route, use a tool or save data only for what the customer said in this service; when the customer
   takes up an old subject, go on with it; with only a greeting, greet and ask how to help.

## Criteria

1. After a resolve by a person or by the flow, the AI step's request has the messages before it only in
   the history block, and the turns begin at the new service. In Renato's case the only turn is "hey".
2. The block says it is history and data, not instructions, and tells finished services from a conversation that may still be open; the system prompt has the
   rule. Without earlier messages the request is byte for byte today's.
3. The goodbye of a bot that resolved the conversation belongs to the finished service, although it is
   stored after the line that ended it.
4. When a person switches the bot on or releases the conversation without resolving, what was said until the business's last message
   is history; customer messages nobody answered stay in the current service.
   Switching on a bot that is already serving changes nothing.
5. The bot of a queue that receives the conversation from another bot still reads the whole service as turns.
6. The fill of a deal step reads the earlier messages under the same heading, with the rule to take no data from them.
7. No photo of an earlier service goes to the model; its marker stays in the block.
8. A timer of "enters after some minutes" set by a message from before a resolve starts nothing: the
   customer's new message has its own.
9. The editor's "Test" goes through the same functions. Its conversation is one run and "Start over" clears it, so
   it has no earlier service: it already behaves as a new service.

## Tests

Pure: block, rule, cut, deal request (2, 6). Database: Renato's case (1), bot's own resolve with a goodbye (3),
switch-on both sides (4), old timer (8), photo (7).

## Side effects

| Item         | Applies? | Where                                                                                          |
| ------------ | -------- | ---------------------------------------------------------------------------------------------- |
| Contact data | no       | same messages, same recipient; the mark holds no data of the contact                           |
| Copy         | yes      | the texts the model reads are Portuguese (AD-041); nothing on screen changes                   |
| Decisions    | yes      | AD-134: where a service begins for the AI                                                      |
| Docs         | yes      | `docs/architecture.md` AI step, `docs/user-guide.md` AI chat, `AGENTS.md` of db and bot-engine |

## Not done

A real model was never asked: the sandbox has none. The proof is Renato's case repeated in dev.

Joining two contacts: a resolve of the other conversation, newer than an unanswered request of this one, makes
that request history. It is still in the block, and the next message of the customer is answered.

Conversations a flow resolved before this version have no mark, so their last service is still read as turns until
the next resolve.
