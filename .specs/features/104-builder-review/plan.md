# The builder checks its own work

## Problem

A builder turn (50-bot-builder) ends at the first proposal the api can store. The trial proves that the flow is valid, not that it does what
the person asked: a request with five parts may come back with four, a route may lead to the wrong step, a price may be invented, and the summary
still says that all is done. The person finds out by reading the preview or, worse, from a customer.
Asked by Renato on 2026-12-23: does the builder have an agent loop that notices things by itself and opens sub-agents, since "sometimes the agent's
answer alone is not enough, something has to be there watching, rethinking whether it did the right thing, whether it has to chain actions"
(translated). The coordinator reads it as a request to build it.

When this ships, a second reader that never saw how the first one reasoned compares each proposal with what was asked, follows the paths of the flow and
sends back what is wrong; the builder corrects and is checked again, a fixed number of times. The person watches the steps in the chat, reads what was
checked, and still is the only one who applies.

## Must never

| Must never                                                        | Mechanism                                                                                                                                               | Criterion |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A valid proposal is lost because the check failed or ran out      | the check starts from a stored valid draft; an error, a limit or a budget refusal inside it ends the check, never the turn                              | 5         |
| Something is stored or sent without the person                    | readers and writers have only `view_item`, `propose` (a draft) and `verdict`; "Apply" stays the only route that stores                                  | 1, 7      |
| Spend without end                                                 | one count of tokens and one clock for the whole turn, over every agent; at most 3 checks, 2 corrections and one split in up to 4, each with its own cap | 4, 7      |
| The turn says it was checked when it was not                      | the result says `ok`, `open`, `unconfirmed` or `skipped`, set by the api from the verdict; the panel has a sentence for each                            | 5, 6      |
| What the check still finds wrong disappears before "Apply"        | open points are kept in the draft and shown as warnings of the preview, until a check clears them                                                       | 3         |
| A point about something the person had before is blamed on the AI | the computed checks compare with the stored flow and report only what is new                                                                            | 2         |
| Text of the account commands the reader                           | the catalog and the bots' texts are marked as data in its prompt too; its answer can only be a verdict, shown as text                                   | 1         |
| Prompts, bot texts or verdicts in logs                            | the log line carries codes and counts                                                                                                                   | 6         |

## External behavior

| Behavior relied on                                     | Verified by | Evidence                                                                                            |
| ------------------------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------- |
| A model may answer the check with text and no verdict  | test        | counted as not checked (criterion 5)                                                                |
| The provider takes parallel requests of one connection | test        | fake provider; a refusal of one writer goes back to the builder as a part not written (criterion 7) |
| A real model finds real faults and seldom invents them | dev         | tried in dev with the LiteLLM connection after the merge, and the prompt tuned; not provable here   |

## Shape

1. `apps/api/src/builder-routes.ts`: the turn moves to `apps/api/src/builder-turn.ts` (new), which owns one clock, one token count and the current draft:
   build (as today), then `check -> correct -> check` while there is something to correct.
2. `packages/bot-engine/src/builder-review.ts` (new, pure): the computed checks, the paths of a flow in words, the reader's prompt and tool, reading a
   verdict, the notice that asks for the correction, the writer's prompt.
3. A correction is a new loop of the builder with the draft in its prompt and the points as the last message: it does not carry the calls before it.
4. The reader has the conversation, the catalog, each changed item before and after, the paths of each proposed flow, the summary and what is reported missing. It never gets
   the builder's calls or rules. It may open other items with `view_item`.
5. Progress is written in the turn's Redis value and answered by the poll the panel already does.

## Landing

| One-way door   | Literal shape                                                                                                                               | Alternative rejected                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1. Open points | `BuilderDraft.open?: string[]` (up to 8 of 300 characters), held by the browser with the rest of the draft; optional, so older drafts parse | in the result only: the next message or a reload would lose them              |
| 2. The poll    | `{status: 'running', progress: [{code, count?}]}`; `result.check?: {status, requests: [{text, state}]}`                                     | server-sent events: a second channel for what a poll a second already carries |

No table, route, environment variable or queue changes.

## Criteria

### S1: the check and the correction (P1)

1. WHEN a turn ends with a new valid proposal and no question THEN the api SHALL have it checked by a separate model call on the same connection and
   model, with the inputs of Shape 4, that answers with the tool `verdict`: each thing the person asked since the last apply, as `done`, `missing` (the account lacks it and the
   proposal says so) or `not_done`; and the problems, each with what is wrong (in words for the person, no aliases), how to correct it, and whether it is serious. A `not_done` is always a serious problem. A turn
   without a new proposal is not checked. Parts sent with `more` and never closed are tried before the check, never after.
2. The api SHALL compute by itself, and count as serious problems: a step that no path reaches; a run of steps that passes the engine's limit
   for one go (10, counted as `runFrom` counts: it starts again after a step that waits for the customer, another system or the AI), or a circle of such steps with no condition in it; a new AI agent that no flow
   uses, when the proposal also has a flow. Only what the stored item did not already have. They are warnings of the preview whenever there is a proposal, checked or not.
3. IF there are problems THEN the builder SHALL get them and may correct with `propose`, ask the person, or leave as it is; a corrected proposal is checked again, with the earlier
   problems to confirm. At most 3 checks and 2 corrections. The proposal kept is the one with the fewest serious problems, then the fewest others, the newest on a tie; its draft, summary and verdict stay together, and after a
   correction the reply is that summary. The problems of the kept verdict SHALL be in `draft.open`, shown as warnings of the preview and given to the model on the next message. Only a finished check replaces `open`, or a proposal left empty.
   A correction that ends in a question gives the question, with the proposal and its points.
4. The whole turn SHALL stay within the 200,000 tokens and the 30% share that exist today, counted over every call of every agent, one `ai_usage` row for each, source `builder`. Checks and corrections use at most
   80,000 of them, and a call of theirs or of a writer (7) starts only with room for its prompt and its longest answer, beside the calls still running.
   The time of a turn goes from 300 to 480 seconds, because the check comes on top of a build that may take most of the 300; building alone keeps 300. A check does not start with less than 30 seconds left. The company's place in the queue of turns lasts as long as the turn.
5. The turn SHALL say: `ok` when every request is `done`, nothing is missing and no problem is left; `open` when the kept proposal was checked and something is left; `unconfirmed` when a correction, or a change to a proposal that had open points, could not be
   checked: that newest valid proposal is kept, with the earlier points; `skipped` when nothing could be checked. A check that fails, gives no verdict or has no room is never an error of the turn.

### S2: what the person sees (P1)

6. WHILE a turn runs THEN the panel SHALL list its steps, the finished ones with a check mark and the current one moving: working on the request, writing N AI agents, checking, correcting N points,
   checking again. After it, under the reply: one line, "Checked: does everything you asked", or that there are points to see before applying, or that the last correction was not checked, or that the proposal was not checked; the list of what was asked is behind "See what was checked", closed. The steps are announced to a screen reader once each, and nothing moves with reduced motion. The log line gets the status and the number of checks.

### S3: splitting a big request (P2)

7. WHEN a request needs two or more AI agents written THEN the builder MAY call `delegate` once in the turn, with 2 to 4 parts, each an AI agent (new or existing) and what it has to do; each part SHALL be written at the same time by a
   separate loop of at most 4 model calls that sees the catalog, the conversation and its part, and may change only its own AI agent. Each works on its own copy; only its AI agent joins the proposal, one at a time, each after a trial. The builder gets which parts were written and which were not, and makes the flow that joins them. Writers use at most
   60,000 tokens and 120 seconds, and leave the builder 90 seconds. IF the turn fails before the flow exists THEN the AI agents written stay in the proposal beside the error.

## Out of scope

| Excluded                                     | Why                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The AI agents that answer customers          | asked for the builder; a second call for each reply would double the cost of every conversation |
| Checking a plain answer that changes nothing | the follow-up of AD-071 covers an answer that should have been a proposal                       |
| A different model for the check              | needs a setting; the same model with a clean context is the first step                          |
| Running the AI steps against a fake customer | many calls for each check; the paths are followed without the model                             |
| Applying by itself                           | the person decides                                                                              |

## Side effects

| Item                                                                                  | Applies? | Where                                                     |
| ------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------- |
| Screen or control                                                                     | yes      | 6, both sizes, light and dark, and an AI look at pictures |
| Copy                                                                                  | yes      | 2, 6: both catalogs                                       |
| Logs                                                                                  | yes      | 6                                                         |
| Docs, decisions                                                                       | yes      | AD-130, AGENTS of bot-engine, api, web, user guide        |
| Audit, tenant, access, queue, realtime, env, migration, dependency, WhatsApp, contact | no       | no route, table or message changes                        |

## Tests

Pure rules in `packages/bot-engine/test/builder-review.test.ts` (2, paths, verdict); the turn in `apps/api/test/builder-api.test.ts` with a fake provider that answers by the tools offered (1, 3, 4, 5, 7);
`apps/web/test/builder.test.ts` (the words of 6); the main path of `e2e/tests/builder.spec.ts` gains the line of the check.

## Assumptions

- Q1 every proposal is checked, small ones too? Yes: a small change breaks a flow as easily; the check is one short call.
- Q2 480 seconds for a turn? Yes, with the steps in sight; a typical turn is far below it.
- Q3 the builder may leave a point as it is? Yes, and the person sees it: the reader may be wrong, the person decides.
- Q4 split only AI agents, not flows? Yes: their instructions are the long part, and flows need one author since their steps name each other.

**Open questions:** none.

## Answers

**Approved**: 2026-12-23 - Approved by proxy under Renato's standing authorization of 2026-12-20, by a fresh product-owner agent: "APPROVE WITH CONDITIONS". Q1 to Q4: yes. Conditions, written into the criteria: 80,000 tokens for checks and
corrections (4); "does everything you asked" only when true (5); known problems never hidden (3, 5); the best proposal by seriousness (3); S3 ships before the request is called complete (7); one line in the panel, details closed, no jargon (6); after
the merge, about five real requests in dev with tokens, time and false alarms told to Renato, and that the check uses the agency's own tokens. The proxy did not review the changes of the break round below.

**Break the plan:** 2026-12-23, a fresh agent: no critical, six high, all taken: open points lost when the second check does not run (3, 5); a reply about a proposal that was not kept (3); parallel writers over the limit and without time for the flow (4, 7);
writers sharing one draft (7); the limit of steps counted as the engine counts it (2); the turn's place freed too early (4).

**Side effects check:** 2026-12-23 - screen (both sizes, light and dark, two AI looks at pictures), copy in both catalogs, logs (codes and counts only), docs; gap found and fixed: the flow editor's page could go down when a proposal took the place of its board while the board was still moving (98).

**Docs check:** 2026-12-23 - user guide, architecture, decisions, STATE (AD-130), AGENTS of api, web and bot-engine; `docs/privacy.md` stays true (the same provider reads the same content).

**Review:** 2026-12-23 - `review.md`: 2 high, 7 medium, 9 low.

**Fix pass:** done - both high, all medium and the low ones but one, each named in `review.md`; the pictures reviewer's points on warnings, next step and order.
