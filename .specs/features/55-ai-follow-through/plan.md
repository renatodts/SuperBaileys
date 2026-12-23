# The AI finishes what it announces

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with conditions" (Approved by proxy under Renato's standing authorization of 2026-12-20). The nine conditions are written into the criteria and Shape; the ones that change behavior are listed in Answers
**Settled mid-build:** the short time limit covers only the follow-up call itself, not the calls after a tool ran in it (a slow model would otherwise lose an answer it could give today)
**Side effects check:** done: usage and budget per call, reply latency, both test chats; no queue, table, screen, env or realtime change
**Docs check:** done: AD-071 in STATE.md and docs/decisions.md, AGENTS files; `pnpm docs:check`
**Break the plan:** round 1 - critical: 2 - high: 5 - C1 the model could send text about the notice to the customer (criterion 5: keep marker and leak check); C2 the held answer could go out after a write had run (criterion 2); H1 a request timeout overrides the client's 30 s (Shape 3); H2 the builder lost a plain answer (criterion 3); H3 "last text wins" sent a builder's "OK" (Shape 4); H4 a silent tool, such as saving a field, blocked the follow-up (criterion 4); H5 the phrase list matched requests and conditions (criterion 5)

## Problem

Renato, testing the bot builder in production (2026-12-21): the AI chats sometimes need a
"continue" message before they do what they said. His screenshot shows the builder answering that it
will adjust the bot, with no proposal; it proposes only after he writes "Ok, then do it".

Cause, reproduced with a throwaway test on `runToolLoop`: an answer with text and no tool call ends
the turn, always. A model that announces an action instead of calling the tool therefore stops
there. The builder's rules say when to propose but do not forbid announcing and stopping, and
nothing in the code notices it. The AI chat step of the bots and both test chats run the same loop,
so a customer can get "I'll check, one moment" and then nothing until they write again.

Renato approved fixing both and shipping it (2026-12-21 21:40 UTC, "Yes, go ahead, with TLC Spec Lean" (translated)).
When this ships, a turn that announces an action without doing it gets one more model call, in the
same turn, that asks the model to do it, ask, or give a complete answer.

## Must never

| Must never                                                            | Mechanism                                                                                                  | Criterion |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------- |
| A turn loops on follow-ups                                            | at most one follow-up per turn, inside the turn's existing call, tool, token and time limits               | 1         |
| A good answer is lost because the follow-up failed                    | the held answer is returned when the follow-up call fails, comes back empty or a limit is reached          | 2         |
| The customer sees the internal notice or both answers                 | one answer leaves the loop; the keep marker and text about the notice are replaced by the held answer      | 1, 4, 5   |
| An answer older than a write that ran goes out as if nothing happened | the held answer stands in for a failure only while no tool ran after it                                    | 2         |
| A write is repeated                                                   | no follow-up once any tool but the silent ones ran in the turn                                             | 4         |
| The follow-up pushes the bot into inventing facts                     | the notice forbids inventing and lets the model keep an answer that says the company's team will follow up | 5         |
| A reply is sent after a person took the conversation                  | unchanged: `applyAiTurn` checks owner, run and turn after the loop                                         | 4         |
| The follow-up escapes the budget or the usage count                   | it is a normal call of the loop: `beforeCall` and `onCall` run for it                                      | 1         |

## External behavior

| Behavior relied on                                                                                          | Verified by | Evidence                                                                              |
| ----------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------- |
| Providers of the OpenAI wire format accept `assistant` text followed by a `user` message with tools offered | production  | every ordinary conversation sends this shape today (`promptMessages`, the test chats) |

## Shape

Changes `packages/ai/src/loop.ts`, `packages/bot-engine/src/ai.ts`, `packages/bot-engine/src/builder.ts`,
`packages/bot-engine/src/follow-up.ts` (new), `apps/worker/src/bot-ai.ts`, `apps/api/src/ai-routes.ts`, `apps/api/src/builder-routes.ts`.

1. `LoopInput.followUp?: (answer, tools) => string | null` - asked when an answer has text and no
   tool call, once per turn; a string is the notice: the loop holds the answer, appends it and the
   notice (role `user`) to the turn's messages and calls again. Not asked when no tool is offered,
   after the tool limit, with fewer than two model calls left or less than 10 s left
2. The result gains `held?: ChatResult` (the answer the follow-up replaced). A follow-up that fails,
   is refused, comes back empty or hits a limit before any tool ran returns the held answer, with no
   retry; after a tool ran, the normal retry and error path applies
3. The follow-up call's timeout is the smallest of the request's, the time left in the turn and
   `followUpMs` (15 s; the builder passes its own 150 s)
4. Builder: the notice asks to propose, to ask, or to answer only `OK`. With no proposal and no
   question, a held text that neither announced nor claimed a change is the reply; one that did
   gives way to the last text, unless that is only `OK`; a claim with no proposal behind it is
   replaced by the fixed "no valid proposal" text
5. Bots and both test chats, `packages/bot-engine/src/follow-up.ts`: `botFollowUp(offered)` gives the
   notice when `announcesAction(text)` and only silent tools ran (skill, contact read, field, tags,
   note, date); `settleFollowUp(answer, held)` picks the text that leaves. The model keeps its reply
   with a marker word. `announcesAction` is a pure reading of Portuguese clauses that open with an
   announcement; a condition, a request or a question after it means the turn waits for the customer
6. Prompts: the builder's rules and `DISCRETION_NOTICE` (which stays the last block) say never to
   announce an action without doing it in the same answer

```mermaid
flowchart TD
  A[model answer] -->|tool call| T[run the tool, call again]
  A -->|"text only"| F{"1. followUp gives a notice, first time?"}
  F -->|no| R[the answer ends the turn]
  F -->|yes| N["3. hold the answer, call again with the notice"]
  N -->|tool call| T
  N -->|text| R2["4, 5. the last text, or the first when the model kept it"]
  N -->|"2. error, empty, limit"| H[the held answer ends the turn]
```

Data: none - no stored data changes; the notice lives only in the turn's messages.

**Changes underneath:**

| What        | Effect                                                                                                                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| shared code | `runToolLoop` has four callers and all now pass `followUp`: the bot turn (`apps/worker/src/bot-ai.ts`), the agent and flow test chats (`apps/api/src/ai-routes.ts`) and the builder (`apps/api/src/builder-routes.ts`); without it the loop behaves as before |

## Surface

None - no route, table, env var, queue or screen changes.

## Landing

- Nothing in this change is hard to reverse

## Criteria

### S1: the loop gives one follow-up (P1)

1. WHEN an answer has text and no tool call and `followUp` returns a notice THEN the loop SHALL call the model once more in the same turn with the held answer and the notice appended, SHALL count that call in the limits and in `onCall`, and SHALL never ask `followUp` again in that turn
2. WHEN the follow-up call fails, comes back empty, is refused by `beforeCall` or a limit is reached, and no tool ran after the held answer, THEN the loop SHALL return the held answer as the answer, with no retry; after a tool ran it SHALL never return the held answer
   - the follow-up call itself is cut at 15 s in a bot turn

### S2: the builder proposes in the same turn (P1)

3. WHEN the builder's model answers only with text THEN the turn SHALL ask it once to propose or ask; a proposal or a question made then SHALL reach the person in that same turn, also when a later call fails; with neither, an answer that neither announced nor claimed a change SHALL reach the person as first written
   - announcement then `propor` → preview in the same turn; greeting then `OK`, other text, a failure or a refused `propor` → the greeting

### S3: the bots finish what they announce (P1)

4. WHEN an AI chat reply announces an action and only silent tools ran in the turn THEN the bot SHALL not send it and SHALL ask the model once to call the tool or route or to write a complete answer; only one answer SHALL reach the customer, and only when the follow-up fails (criterion 2) or the model keeps it SHALL that be the announcement
   - announcement, then `calculadora`, then the result → one message with the result; then a route → the route is taken, with the held words when they announced a transfer and the route came without text
5. A reply without an announcement, or that waits for the customer (a question after it, a request, a condition), SHALL cause no extra call; the notice SHALL forbid inventing facts, SHALL ask for the attendant when the team has to act and the attendant is offered, and neither the keep marker nor text about the notice SHALL reach anyone
6. The flow test chat and the AI agent test chat SHALL behave as criterion 4
7. The builder rules and the bots' prompt SHALL tell the model not to announce an action without doing it, with `DISCRETION_NOTICE` still last

## Out of scope

- More than one follow-up per turn, or an autonomous loop that keeps working across turns
- Announcements in other languages than Portuguese (the prompt rule still applies)

## Assumptions

- One extra call on every text-only builder answer is acceptable: Renato was told of the small extra token cost before approving

## Side effects

| Item                                      | Applies? | Where                                                                        |
| ----------------------------------------- | -------- | ---------------------------------------------------------------------------- |
| Budget and usage                          | yes      | one more `ai_usage` row in those turns                                       |
| Bot reply latency                         | yes      | one more call, only when the reply announces an action, inside the 60 s turn |
| Docs, decisions                           | yes      | AD-071, bot-engine AGENTS                                                    |
| Queue, table, screen, env, copy, realtime | no       | none changes                                                                 |

## Answers

- Renato, 2026-12-21 21:40 UTC: "Yes, go ahead, with TLC Spec Lean" (translated) to the proposal of fixing the builder (one follow-up per message) and the bots (prompt rule plus a check before sending), and putting it live (criteria 1-7)
- PO proxy, 2026-12-21: "APPROVE with conditions" (criteria 3-7): silent tools do not block the follow-up (4); only a question after the announcement exempts it (5; the review pass widened it to a real question anywhere, greetings and closings aside); team promises go to the attendant (5); a handoff may be announced together with its route (4, 7); the final text reads as the only message (5); the builder proposes only when asked and keeps a plain answer (3); a promise may still go out when the follow-up fails (4); after the deploy, Renato repeats his builder case and one bot case with a real model

## Differences from the source

None

## Sources

- Renato's message of 2026-12-21 21:39 UTC with the builder screenshot; the thread's proposal he approved
