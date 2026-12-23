# A flow going round waits for the customer

**Approved**: 2026-12-23 - product-owner proxy sub-agent: "APPROVE with conditions" - all four carried by criteria 1 to 4 and 7 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** same sub-agent, 2026-12-23 - critical: 1, high: 1, medium: 4, low: 2 - the first design (wait whenever the flow came back to an AI step after a message) held AIs that still had a tool to run, and lost a message the customer wrote during a call; both redesigned

**Visual review:** fresh sub-agent, 2026-12-23 - easy, organized; "clear" failed on the jargon of the test's last line: reworded; round 2 failed on the phone, where the closed field cut its text: shortened. The long "Path" line of the test is left to the threads that are changing that panel
**Review:** fresh sub-agent, 2026-12-23 - high: 2, low: 2 - fixed: a message during a planned reply of a call kept the loop (4); a repeated text after a call held the AI with news to tell (2); wrong criterion numbers. Left: the rolling deploy, in the known limits

## Problem

Renato, 2026-12-23 20:44 UTC, with a screenshot of "Test": two AI steps choose their routes at once, a
message block says the same thing, and its arrow goes back to the first AI step. One customer message gave
several equal answers. In real service the limit of 5 AI turns in a row (16-ai-step criterion 20) ends
it after two equal messages and five model calls, and a person has to take over. "Test" stopped at 5 in
silence and let the conversation go on. His condition (20:47 UTC): only in a loop, and no tool that should
run is blocked.

## Shape

- `RunState.loop` (optional, JSON, no migration), since the last customer message: `seen`, the `ai` steps
  reached; `said`, a key of each text a message step said.
- `runFrom`: a message step whose text was already said skips it. An `ai` step in `seen`, reached after a
  skipped text with nothing new in between (text, call, filled deal), waits as after an opening text (no job owed, idle timer on).
- `heard()` drops `loop` when a customer writes and no step answers at once: during a call or a deal
  fill (`markHeard`), a planned reply that is thought over again or going out (`onPendingInbound`).
- "Test": `prepareSimAi` answers `looped` at `AI_CHAIN_MAX`, and `simulate-ai` ends the run as `loop`.
- Editor: `loopsWithoutWait` (`apps/web/lib/bots.ts`) lists the blocks of a loop with no menu, question
  or AI chat; each shows a line, and its panel says what to add. A warning, never a problem: it saves.

## Criteria

1. Without a new customer message, a message block sends the same text once. When the flow goes round to it
   again and then reaches an AI step that already acted, the run waits there; the customer's next message calls the AI.
2. Everything else goes on at once: a first visit, a new text ("one moment", "noted"), an HTTP answer, a
   filled deal. Every step of the loop (HTTP, tag, deal, condition) runs each time it is reached.
3. The AI's own tools run inside its turn and are not touched.
4. A customer message that came during a call, a deal fill or a planned reply is never left waiting by a loop.
5. Limits stay: 5 AI turns in a row, 10 steps, 20 calls, message limit. A run started before the change goes on.
6. "Test" at 5 AI turns in a row ends as a loop ("the flow kept repeating"), without a model call.
7. The editor marks the blocks of a loop that has no menu, question or AI chat, and still saves.

## Known limits

- Going round is known only on the second pass, so the flow of the screenshot makes four model calls, not two.
- With three or more AI steps in the loop, the 5 turns in a row end the run first: one message, then a person.
- One customer message can still give one equal answer each time: that is the flow's drawing.
- A text the model writes with a route is not a message block: an AI routing to itself may still say up to five.
- While old and new workers run side by side, a message answered by the old one keeps `loop`, so the new
  one may skip one text of that conversation. Seconds long, once, at the deploy.
- The editor does not mark a loop with an AI chat (the engine makes it wait), nor one across flows.

## Side effects

| Item              | Applies? | Where                                                            |
| ----------------- | -------- | ---------------------------------------------------------------- |
| Screen or control | yes      | warning line and panel text (7), visual review                   |
| Copy              | yes      | two keys in both catalogs (7)                                    |
| WhatsApp          | yes      | fewer repeated messages; no step of the real-phone check changes |
| Older version     | yes      | `loop` is optional; an older worker ignores it (known limits)    |
| Contact data      | no       | step ids and text keys only                                      |
| Docs, decisions   | yes      | user guide, bot-engine AGENTS.md, AD-136                         |

**Side effects check:** screen, copy, WhatsApp, older version, docs, decisions - none missing
**Docs check:** user-guide.md, decisions.md, bot-engine AGENTS.md, architecture.md - the first three changed
