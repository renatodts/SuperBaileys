# A new flow starts with an AI step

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
4. The block shows what is missing from the moment the flow opens, and stops when an agent is chosen.
5. Turning on a flow whose stored version is refused while there are unsaved changes says to save first.
6. Existing flows do not change. No migration.

## Out of scope

The AI loop, the bot builder's own flows, creating an AI agent from the flow page, existing flows.

## Side effects

| Item              | Applies? | Where                                                                  |
| ----------------- | -------- | ---------------------------------------------------------------------- |
| Tenant isolation  | yes      | the agent is read by `companyId` under RLS (2)                         |
| Screen or control | yes      | block state and message (4, 5), visual review                          |
| Copy              | yes      | one new key in both catalogs (5)                                       |
| WhatsApp check    | yes      | step 7 of the real-phone check uses the starter flow: reworded         |
| Older version     | yes      | an older worker reads `''` as an invalid flow and never runs it either |
| Docs              | yes      | user guide, self-hosting step 7, changelog if it has an open section   |
