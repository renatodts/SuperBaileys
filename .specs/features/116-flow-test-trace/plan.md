# Trace of a flow while it is tested

**Approved**: Approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner sub-agent, 2026-12-23), with conditions, all written below
**Break the plan:** 13 findings, 2026-12-23: 1 critical (a secret kept under a harmless name was shown: hidden by value too), 6 high, 5 medium, 1 low; all in the criteria and "Decided by the proxy"

## Problem

Renato, 2026-12-23 20:38 UTC: while testing a flow in the editor he cannot trace or debug the answer and the
context of each step, to see why the flow went one way and not another. He asks for a small box above the
steps while the test runs, the trace data in a new tab, and tabs in the same test panel: Conversation and a
name of our choice. The coordinator told him the name: "Trace" ("Rastreio" in Portuguese).

When this ships, the person who tests reads on the canvas what each block did, and opens one line of the
trace to see what the step had, what it answered and why it took that output.

## Shape

- **Engine** (`packages/bot-engine/src/run.ts`, new `src/trace.ts`): `RunContext.trace?: StepTrace[]`, a recorder
  only "Test" sets. With it, each step visit and each answer to a waiting step pushes one entry; without it
  nothing is recorded, so the worker, its rows and its logs do not change. An entry has the step's id and type, the
  texts it sent, what the step had when it began (`seen`: name, variables, fields, tag ids), a reason with a
  code and its values (`why`), the output taken (`via`, `to`) and every output it could have taken (`outs`: handle,
  label, the route's condition, target).
- **Reasons are facts of the run, never a guess.** Condition: what was compared, the value found, the value
  expected. Menu: the answer and the option it matched, or that it matched none and which try it is. Question:
  where the answer was kept, or why it was refused. AI: it answered, or chose route X, whose condition is Y, with
  the summary it wrote; the model gives no other reason and the trace says none. Limits (steps in a turn,
  messages, AI answers, tries) say which limit.
- **api**: `simulate`, `simulate-ai` and `simulate-http` answer `trace: StepTrace[]`. Entries of a flow reached by a
  bridge carry that flow's name. `simulate-ai` also answers `ai.asked`: model, instructions, goal and how many
  messages the model received, and for searches and pages read the start of what they returned
  (2,000 characters). Nothing is stored or logged.
- **Secrets**: `maskSecrets` in `src/trace.ts`, by name and by value. The value of a variable or field whose name reads
  as a secret (token, password, secret, key, authorization, in English or Portuguese) is dots in the trace, and so
  is that same value wherever else it shows: a text sent, a reason, a tool's answer. A variable read from a secret
  key of a call's answer counts as secret under any name (`secretVars` in the test's state). Such keys are dots in the
  shown start of a call's answer. One limit: a secret of up to 3 characters is hidden where it is kept and where it is the
  whole text, not inside a sentence, because "1" is in every price. Credentials of the vault, headers, bodies and full addresses of calls are not in the trace:
  only the method and the site, as today. A skill's text is not shown (global ones may be hidden from this person): only its name, as today.
- **Web**: `apps/web/lib/flow-trace.ts` (pure): adds a turn to the list, joins what the call or the AI told, the
  words of a line, and the box of each block. `trace.tsx`: the tab. `blocks.tsx`: the box over the block.
- **Room for the answer check** (feature 114): the details of an AI entry have a place for `ai.check`.

## Criteria

1. The test panel has the tabs Conversation and Trace, in this order, opens on Conversation, and keeps both when
   switching. The message box and "Start over" belong to the test, not to a tab: Start over is in sight in both.
2. While a turn runs, each block that ran has a small box above it with the number of its last entry and one line
   of what happened ("Option 2: Sales", "No: plan is empty", "AI chose the route Buy"). While the AI or a call is
   being waited for, that block's box says so, with a moving mark (still with reduced motion).
3. A press on a box opens the panel's Trace on that entry, opened. "See in the flow" on an entry brings its block
   into view, and closes the sheet on a phone.
4. The Trace lists the entries in order, under what the customer wrote, one line each: number, block, what
   happened. An entry opens to: why it went this way; the other ways it had, with their conditions; what the step
   had (name, variables, fields, tags, the answer); what it sent; for AI also the agent, model, instructions, goal, tools,
   tokens and time; for a call its method, site, status, time and what was kept; for a deal the deal.
5. A condition says what was compared, found and expected, and both ways. A menu and a question say the
   answer, and on a refused one the reason and "try 1 of 3". A keyword that calls a person, a limit reached and a failure
   (AI or call) are each an entry that says so.
6. A step in a flow reached by "Go to another flow" is in the Trace with the flow's name, and has no box.
7. Editing the flow removes the boxes, as it does the lit path; the Trace stays and says the flow changed after
   this test. Starting over empties both.
8. No secret: criterion of `maskSecrets`, proved by a test with a token kept from a call and used in a condition.
9. The real bot is unchanged: no recorder outside "Test", nothing stored, nothing logged. A member who may not
   manage the flow gets the refusal of today.
10. An older api (no `trace`) shows an empty Trace, never an error. Works at 1280x800 and 390x844, light and dark.

The line "Path: a → b" leaves the Conversation: the Trace replaces it.

## Decided by the proxy

- The AI details show the agent's own instructions, closed at first, never the prompt the engine assembles.
- In sight: number, block, one line; a failure looks different. Inside an entry "Why" is open and the rest closed.
- A box is never wider than its block, and is not hidden by the block above it.
- An AI, call or deal step is one entry that goes from waiting to done; a menu or a question has two (asked, answered).
- The message box, Start over, errors and the question of a call that may change data are in sight in both tabs.
- Only waits for the AI and for calls are live: the other steps of a turn arrive together, and no text of the
  product promises a step by step animation.

## Out of scope

Traces of real conversations (Bot reports and history), exporting a trace, running one step alone, breakpoints,
the AI agent's own test page, scrolling of the chats (another thread), the answer check itself (114).

## Slices

1. Engine recorder and secrets, with tests (4, 5, 8, 9). 2. api and db answers (4, 6, 8). 3. Web: lib, tabs, Trace,
   boxes (1 to 7, 10). 4. Docs, e2e path extended, visual review.

## Side effects

| Item              | Applies? | Where                                                                         |
| ----------------- | -------- | ----------------------------------------------------------------------------- |
| Access            | yes      | same routes and checks; the trace holds only what this admin can read (9)     |
| Screen or control | yes      | tabs, boxes, trace (1 to 7, 10), visual review                                |
| Copy              | yes      | keys in both catalogs; reasons travel as codes                                |
| Logs              | yes      | nothing logged (9)                                                            |
| Contact data      | no       | "Test" has no contact and stores nothing                                      |
| Docs              | yes      | user guide, bot-engine and web AGENTS.md, changelog if it has an open section |
| Decisions         | yes      | one AD: reasons are recorded by the engine, only in "Test"                    |

**Side effects check:** access (the name of a bridged flow is read only after its workspace is checked), screen, copy (both catalogs), logs (none new), docs, decisions (AD-135) - no gap left
**Docs check:** user-guide.md, bot-engine and web AGENTS.md, STATE.md and decisions.md (AD-135) changed; architecture.md, ui-guidelines.md and db and api AGENTS.md re-read, still true
**Review:** fresh reviewer, 2026-12-23 - 2 high (secrets written with escapes, cut or inside an object kept by a call), 5 medium, 7 low; one fix pass closed all
**Visual review:** two fresh sub-agents, 2026-12-23, 34 real screenshots each - round 1 failed the three (a tiny flow on the phone after "See in the flow", three colours on a failed block, the words of a condition, height lost in the panel); round 2 passed the three
