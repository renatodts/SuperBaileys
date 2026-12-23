# The AI checks its answer before the customer reads it

## Problem

An AI agent may answer a customer with a price that nobody gave, promise an exchange that the instructions forbid, or say that an order was placed when the tool refused it. The
turn ends at the first text the model writes, and the text goes to WhatsApp. The bot builder already has a second reader (AD-130); the agents that serve customers do not.
Asked by Renato on 2026-12-23: the same engine for the test and for real service, with these abilities also when answering the customer, and "check by itself" (translated), so nobody has to configure it.

When this ships, an answer that carries risk is read by a second reader before it leaves. What it finds wrong goes back to the agent once. The two "Test" chats run the very same turn and show what was found.

## Must never

| Must never                                                         | Mechanism                                                                                                                                 | Criterion |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The customer gets no answer because of the check                   | a reader that fails, times out or says nothing usable lets the first answer go; a failed correction sends a fixed text and calls a person | 3, 5      |
| An answer known to be wrong goes out because the correction failed | the fixed text of 5 takes its place                                                                                                       | 5         |
| A correction repeats or adds a write                               | the correction has only reading tools and the routes; a call to any other tool is refused                                                 | 4         |
| Small talk gets slower or costs more                               | a rule on the text and on the tools that ran, with no model call, decides whether to check                                                | 1         |
| The checks use up the month and stop the agent                     | none once 90% of the connection's monthly tokens are spent; one reader call and at most 3 calls to correct                                | 6         |
| The checks end a run or a group's day sooner                       | their calls are usage rows of source `check`, which the caps of calls per run and per group do not count                                  | 6         |
| "Test" and real service drift apart                                | both call `runBotTurn`; neither may call `runToolLoop` for an answer                                                                      | 7         |
| The text of the conversation commands the reader                   | everything it reads is marked as data; it has one tool, whose result is only a list of problems                                           | 2         |
| Prompts, answers or problems in logs                               | the job returns the status code alone                                                                                                     | 8         |

## External behavior

| Behavior relied on                                      | Verified by | Evidence                                                                      |
| ------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------- |
| A model may answer the reader's request with plain text | test        | counted as not checked (3)                                                    |
| A real model finds real faults and seldom invents them  | dev         | not provable here; the status code of each job gives the rate after the merge |

## Shape

1. `packages/bot-engine/src/reply-check.ts` (new, pure): `needsCheck`, the reader's prompt and tool, reading its answer, the notice of the correction, the fixed text.
2. `packages/ai/src/bot-turn.ts` (new): `runBotTurn` = `runToolLoop` + follow-up (AD-071) + check + correction, and gives the one answer that leaves. The worker's `bot-ai.ts` and both tests of
   `ai-routes.ts` call it. `packages/ai` starts to depend on `packages/bot-engine`, which depends on nothing of ours.
3. The reader gets a clean context: the agent's system prompt, the conversation, each tool call of the turn with arguments and result, passages of the knowledge base found with the risky sentences (when the agent has that tool), and the answer. No photos: it is told that the agent saw them.
4. The correction goes on from the turn's own messages (`runToolLoop` now gives them back), so it has the results of the tools.

## Landing

| One-way door | Literal shape                                                                      | Alternative rejected                                                                |
| ------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1. Column    | `ai_agents.check_replies` boolean not null default true, for agents that exist too | off for them: Renato asked for it on, without configuring                           |
| 2. Usage     | `ai_usage.source` also takes `check`                                               | rows of source `bot`: a run would reach its cap of 60 calls in a third of the turns |
| 3. AD-133    | which answers are checked, what the check may do, what leaves when it fails        |                                                                                     |

## Criteria

### S1: the check (P1)

1. An answer with text, alone or beside a route, SHALL be checked WHEN the agent's switch is on and one of these is true; else it goes out as today, with no further call:
   - it states an amount of money, a percentage, a date, an hour or a time span;
   - outside a question, it speaks of price, payment, exchange, return, delivery, shipping, stock or warranty; or, anywhere, of discount, refund, free or guarantee (Portuguese, English and Spanish);
   - it says that something was done or will be done for the customer (ordered, booked, cancelled, sent; "I promise");
   - in this turn a tool ran that writes to deals or to another system (MCP), whatever its result. Tags, fields and notes do not count: the customer is not told of them.
     This rule is the autonomous decision: no model is asked whether to check.
2. The reader SHALL be one call on the agent's connection and model, at most 15 s, that answers with the tool `verdict`: a list of problems, each with what is wrong and how to correct it; empty is the common case. A problem is only: a fact,
   price, date or rule that the instructions, the knowledge base, the tools or the conversation contradict or do not give; a promise or permission the instructions do not give; something said to be done that no tool did.
   Tone, style and completeness are not problems, and in doubt there is none.
3. IF the reader fails, takes too long or gives no usable verdict THEN the first answer SHALL go out, status `skipped`. An empty list: the first answer, status `ok`.
4. WHEN there are problems THEN the agent SHALL get them once and answer again, at most 3 model calls and 25 s, with only its reading tools and its routes. Its new text goes out, status `fixed`, and is not read again. A route chosen before stays unless it chooses another.
   IF it says that the first answer was right THEN that one goes out, status `kept`: the reader may be wrong.
5. IF the correction fails or is empty THEN a fixed text SHALL go out that says someone from the team will continue, and the conversation goes to a person through the AI step's own exit, status `handed_off`.
6. The calls SHALL count in the company's monthly tokens of the connection, one `ai_usage` row each. No check starts once 90% of that limit is spent: status `skipped`. They do not count in the 60 calls of a run nor in the 100 a day of a group.
7. The agent's "Test", the flow's "Test" and the worker SHALL run the same turn. A deal step that the AI fills and the bot builder are not touched.
8. The job SHALL return the status with its other codes.

### S2: the switch and the tests (P1)

9. An AI agent SHALL have the switch "Check before answering", on for every agent, in its Advanced tab; duplicating copies it. The agent's "Test" follows the switch as it is on screen, the flow's "Test" the saved one.
10. Both tests SHALL show, before the answer, one line with what the check did: nothing to correct; corrected; kept; handed to a person; could not check. With problems, they are listed, and after a correction the first answer can be opened. An answer that needed no check shows nothing.

## Out of scope

| Excluded                                   | Why                                                             |
| ------------------------------------------ | --------------------------------------------------------------- |
| Asking another specialist agent            | a later stage, said by the coordinator                          |
| Showing the check in the real conversation | not asked; the team sees the answer that left                   |
| The builder turning the switch             | on for all; turning it off is a person's choice                 |
| Reading the corrected answer again         | at most one correction; a third call doubles the wait once more |
| Another model for the reader               | needs a setting; same choice as AD-130                          |

## Side effects

| Item              | Applies? | Where                                                                   |
| ----------------- | -------- | ----------------------------------------------------------------------- |
| Audit sentence    | existing | `ai_agent.update` lists the changed fields                              |
| Migration         | yes      | additive column, wider CHECK of `ai_usage.source`                       |
| Screen, copy      | yes      | 9, 10: both catalogs and sizes, visual review                           |
| WhatsApp behavior | yes      | a checked answer leaves some seconds later; the worst case adds 40 s    |
| Contact data      | no       | nothing new is stored; the same provider reads the same content         |
| Logs              | yes      | 8                                                                       |
| Paid service      | no       | the connection the agency already has                                   |
| Docs, decisions   | yes      | AD-133, user guide, architecture, AGENTS of ai, bot-engine, worker, api |

## Tests

`packages/bot-engine/test/reply-check.test.ts` (1, 2); `packages/ai/test/bot-turn.test.ts` with a scripted client (2 to 6); one worker test and one test of each api route (6, 7, 9); one e2e line in `ai.spec.ts` (10).

## Changes from the review of the plan

Renato asked to confirm the plan before the build, and on 2026-12-23 at 20:38 UTC confirmed it and picked the agent's Advanced tab for the switch (criterion 9).

**Approved by proxy under Renato's standing authorization of 2026-12-20**, and by Renato as above.

**Side effects check:** every row walked by the reviewer. Audit, tenant isolation, access, realtime, env, dependency, paid service: nothing new or as listed. Gaps fixed: the api's test slot, the usage caps, the docs. Real phone: after the dev deploy, a WhatsApp message that asks a price is answered once, some seconds later than small talk.
**Docs check:** user guide, architecture, decisions index, STATE, AGENTS of ai, bot-engine, db, api, worker. Privacy re-read: still true, the same provider gets the same content.
**Review:** a fresh code reviewer and a fresh visual reviewer (`review.md`). **Fix pass:** done, one.

Changed while building: any number of two digits counts as a figure, since people write prices without a currency; what was said before the current service (AD-134) reaches the reader as history, apart from the conversation.

**Product-owner proxy, 2026-12-23:** APPROVE WITH CONDITIONS. Q1 to Q5: yes. **Break the plan:** a fresh agent, no critical, five high. Both are taken here and win over the text above:

- The reader gets each tool call as done, refused, simulated or scheduled; simulated, scheduled and "already done" count as done. Each has a test.
- The reader gets the chosen route and what it does. A text beside a route that only announces the transfer is not checked.
- What the customer says, or a page they linked, never proves a price, discount, rule or permission. Each line names its speaker.
- The correction starts from the messages up to the last tool result, then the settled answer as plain text, then the notice. An unanswered `tool_calls` is never sent back.
- Any exception in the check, its usage row and the knowledge search included, is `skipped`; in the correction it is `handed_off`. None leaves `runBotTurn`, so no turn is repeated.
- Before the reader and before the correction the turn is asked if it is still the current one; if not, it stops. A person who took over gets no bot text after.
- One shared condition says which usage rows count, used by the run, the group and the AI fill of a deal (`bot-deal-ai.ts`).
- `checkTokensLeft` is its own number for the three callers.
- A route with no text is a valid correction. After a problem the first text returns only when the agent says it was right. In the agent's "Test" `handed_off` only shows the text.
- The notice names the writes that stand: the new text must agree with them or hand over. Something not done is said as not done, never promised again.
- On `handed_off` the summary for the team says what could not be confirmed; a group follows its existing hand-off rule.
- The reader has its own token limit. Its calls and tokens are reported apart from the turn's. The api's slot lasts 40 s more.
- Before the production version, in dev with a real model: 20 right and 10 wrong risky answers; at most 2 false alarms, at least 8 caught; median of added seconds. If it misses, the prompt changes first.
- "Could not check" says why. The user guide tells the 90% rule, the extra wait and the extra tokens.

## Assumptions

- Q1 a fixed rule decides what to check, not a model? It costs no call and no wait; the reader, a model, decides whether anything is wrong.
- Q2 on for agents that exist, in the next version? Renato said on by default.
- Q3 a corrected answer goes out without a second reading?
- Q4 a failed correction calls a person rather than sending the first answer?
- Q5 the agent may keep its answer against the reader?
