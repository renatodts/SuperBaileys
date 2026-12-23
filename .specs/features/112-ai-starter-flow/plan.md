# A new flow starts with an AI step

**Approved**: 2026-12-23 - product-owner proxy sub-agent: "APPROVE with conditions" - carried by criteria 3 to 7 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** same sub-agent, 2026-12-23 - high: 1, medium: 4, low: 4 - the builder's undo (7), the repeated warning (4), the stored flow's problems on the draft (5), the builder's model (7), tests that used the old flow
**Review:** fresh sub-agent, 2026-12-23 - high: 0, medium: 3, low: 2 - fixed: an undo reached by a bridge, the builder's preview, tests, this file. Left: a list of AI agents that could not be read shows an empty choice, as the other lists do
**Visual review:** fresh sub-agent, 2026-12-23 - round 1 failed "easy to use" (on a phone nothing readable said to create an agent; the panel's text looked like a hint); round 2 passed the three

## Problem

Renato, 2026-12-23 19:50 UTC, with a screenshot of a new flow: it comes with steps that have no AI
(message, menu with one option, transfer). He asks for the default to come with the AI step instead of
the menu of options.

When this ships, **New flow** opens a board with Trigger, AI chat, Transfer to attendant, and only the
AI agent may be left to choose.

## Shape

- `starterFlow(agentId)` in `packages/bot-engine/src/flow.ts`: start `ia` (type `ai`, a general goal, no
  opening message, no routes, `noDecision: 'atendente'`) and `atendente` (type `handoff`, with a text). The goal and the
  handoff text are Portuguese, as all bot content (AD-084). No welcome message: the AI answers what the
  customer wrote, in its agent's own voice.
- `createAgent` (`packages/db/src/bot-agents.ts`) fills in the workspace's AI agent when it has exactly
  one; with none or several the step is stored without one.
- "Not chosen yet" is `agentId: ''`, as the `queue` step does (AD-094): `aiStep.agentId` becomes a
  string in the schema and `checkFlow` answers `missing_agent` for a value that is not an id. Every path
  that runs, saves, tests or turns on a flow goes through `checkFlow`, so such a flow never runs.
- The board says it at once, without waiting for a save: an AI block with no agent shows the problem
  ("Choose one of this workspace's AI agents."), as a block with a missing arrow does. The panel of the
  block already has the link to create an AI agent when there is none.
- Turning on with unsaved changes checks the stored flow, so "agent chosen, not saved, turned on" would
  answer "choose an agent" beside the chosen one. When the api refuses the stored flow and the draft
  has other changes, the page says to save first.

## Criteria

1. A new flow is `ia` (start) and `atendente`; no message or menu step. With an AI agent it passes `checkFlow`.
2. The workspace has one AI agent: the step has it. None, or several: `agentId` is `''`. An AI agent
   of another workspace is never used.
3. A flow whose AI step has no agent cannot be saved, tested or turned on: 422 `invalid_flow` with
   `missing_agent` on that step. A flow with a real agent behaves as before.
4. The block shows what is missing, once, from the moment the flow opens, and stops when an agent is
   chosen. With no AI agent in the workspace it says to create one. A refused save or turn on opens it.
5. Turning on a flow whose stored version is refused while there are unsaved changes says to save first.
6. Existing flows do not change. No migration.
7. The builder's undo brings back a flow that waited for its agent while it is off and no other flow
   continues in it; otherwise it is blocked as before. Its model reads that the agent was not chosen.

## Out of scope

The AI loop, the flows the bot builder writes, creating an AI agent from the flow page, existing flows.

## Side effects

| Item              | Applies? | Where                                                                  |
| ----------------- | -------- | ---------------------------------------------------------------------- |
| Tenant isolation  | yes      | the agent is read by `companyId` under RLS (2)                         |
| Screen or control | yes      | block state and message (4, 5), visual review                          |
| Copy              | yes      | one new key in both catalogs (5)                                       |
| WhatsApp check    | yes      | step 7 of the real-phone check uses the starter flow: reworded         |
| Older version     | yes      | an older worker reads `''` as an invalid flow and never runs it either |
| Docs              | yes      | user guide, self-hosting step 7, changelog if it has an open section   |

**Side effects check:** tenant isolation, screen, copy, WhatsApp check, docs - the go-live step used the starter flow: reworded
**Docs check:** user-guide.md, self-hosting.md step 7, bot-engine and db AGENTS.md, architecture.md - the first two changed
