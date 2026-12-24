# 121-ai-connections-layout

Renato, 2026-12-24 04:15 UTC, item 5 of his list, with two screenshots of Settings > Platform > AI connections in Personal: improve the
organization and the layout of the connections; in Personal a workspace picker still appears. A connection that is not in our workspace is
turned off completely: only its title, its type or provider, a description that explains it and one main button, to activate it in this
workspace. Item 4 of the same list: no sentence like "each change is saved at once"; the feedback is a toast.

**Approved**: 2026-12-24 - product-owner proxy sub-agent: "APPROVE with conditions 1 to 5" - 1 carried by criterion 1, 2 by 7, 3 by 4,
4 by 3, 5 by 2 - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-24 - high: 1, medium: 5, low: 3, all fixed in the plan: Personal with no active
workspace (7), a refusal of Delete that cannot be followed and names of workspaces in Personal (3), the usage table (3), a false "no key" (1),
the browser test (Side effects), the end of the key (1), the filter of the counts (Shape), focus (2).

**Side effects check:** screen, copy, docs, tests - focus after a refused or finished action, crossed reads and the usage table of
Personal with its workspace archived (fixed)

**Docs check:** `docs/user-guide.md`, `docs/self-hosting.md`, `apps/web/AGENTS.md`, `docs/patterns/web.md` - the first one changed

**Review:** fresh sub-agent, 2026-12-24 - 2 medium, 4 low, all fixed but one: "Not active" and the cards under it are both level 2
headings, as `Card` draws them on every page. Visual review: clear, easy to use, organized, all passed; the badge got room beside the name.

## Problem

Since 118-workspaces-only a connection belongs to the platform and is allowed to workspaces. The tab draws every connection alike (key,
address, model, agents, three buttons), and in Personal a connection the one workspace may not use offers "Choose workspaces", a list of one.
In the screenshot OpenAI has "1 agent" while no workspace may use it. That agent is of an archived workspace: the database refuses an agent
or a transcription whose workspace may not use the connection (`ai_agents_connection_allowed_fk`), so no agent that answers is ever without
its connection. The count is what misleads: it includes archived workspaces, which the list of workspaces leaves out.

## Must never

| Must never                                              | Mechanism                                                                            | Criterion |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------- |
| Turning a connection off leaves an agent without its AI | `allowConnection` refuses what is in use and names it, as today; the screen says why | 3         |
| A state is shown before the api said OK                 | the lists are read again after each answer, then the toast                           | 2, 3, 5   |
| A broken connection looks fine                          | no key or an unreadable key is a badge beside the name of an active connection       | 1         |
| A connection nobody uses cannot be deleted any more     | activating gives back every action, Delete too                                       | 2         |

## Shape

Only `platform-connections.tsx`, its catalogs and CSS, and `platformConnections` in `packages/db/src/ai.ts`: `agents` counts agents of active
workspaces alone (the same filter as its list of workspaces), and a new `transcriptions` counts those whose transcription is on with it. No migration, route or permission changes.
Which connections are active, and the line of their use, are pure functions in `lib/ai.ts`, tested.

## Criteria

1. An active connection is one `Card`: icon, name, a badge only when something is wrong with the key (unreadable, or none on a provider that
   always asks for one: LiteLLM, Ollama and a custom one may have none), and one line with the provider and who
   uses it ("Used by 2 agents and the audio transcription", "Not used yet"); the provider is left out when the connection is named after it. At the end **Test**, **Edit** and the three-dot menu. The address,
   the end of the key and the default model are read in **Edit**, where they are changed.
2. In Personal, a connection the workspace may not use is a quiet card with only its name, its provider, one line that explains what the
   provider is for (one short text for each preset) and the main button **Activate in this workspace**. No test, edit, menu, address, key or count.
   Pressed, it becomes an active card and a toast says so. Active cards come first, then the inactive ones under the title "Not active". Focus goes to the first action of the card that changed.
3. In Personal the three-dot menu of an active connection has **Deactivate in this workspace** before **Delete**. In use, the toast names the
   agents and the transcription that hold it, and nothing changes. No picker, count or name of workspaces appears anywhere in the tab in
   Personal: the usage table has the rows of the active workspace alone, and the form, the empty state and the refusals have their own words.
   One exception: **Delete** refused by an agent of an archived workspace names it and says to change to the Workspaces mode to unarchive it.
4. In Workspaces, an active connection is one that at least one active workspace may use. Its card also says "Available to n of m
   workspaces", with the button **Choose workspaces**. One that none may use is the same quiet card, with **Choose workspaces** as its main button and
   **Edit** and **Delete** in a three-dot menu, so fixing or deleting a mistake never needs giving access first.
5. The dialog of the workspaces has a title, one short line and the switches. Each switch answers with a toast ("Riviera can now use OpenAI."),
   an error too; no sentence says how it saves.
6. **Test** answers in a toast that names the connection, and the button is busy meanwhile; nothing in the page moves.
7. In Personal with no active workspace, every connection is an active card without the line of its use and without **Deactivate**.

## Side effects

| Item              | Applies? | Where                                                                                                                         |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Screen or control | yes      | 1 to 6; skeleton of the new shape; visual review at both sizes, light and dark                                                |
| Copy              | yes      | new keys in both catalogs, unused ones deleted                                                                                |
| Access            | no       | same routes, super-admin only                                                                                                 |
| Docs              | yes      | `docs/user-guide.md` and `docs/self-hosting.md` where they describe the tab                                                   |
| Tests             | yes      | `ai.spec.ts` follows the screen; activate and deactivate in `operation-mode.spec.ts`; a db test of the counts; web unit tests |
