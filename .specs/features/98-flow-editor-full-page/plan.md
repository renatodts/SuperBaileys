# Flow editor as a full-page canvas

**Approved**: 2026-12-23 - product-owner proxy: "APPROVE with 3 conditions. Nothing needs to go to Renato." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** "Delete flow" moves from Settings to "More options" of the header, as a `danger` item that asks first; dividers are `Sep` (PR 123, ui-guidelines Components 8). The page has its own board (`board.tsx`, `blocks.tsx`, `palette.tsx`) and `FlowCanvas` stays as the read-only drawing of the builder's previews, since the two shared only the blocks. The library's box over a selection is hidden by CSS, not turned off in its store, and Space is our own listener (the library's also took the key from buttons). `Menu` of `packages/ui` gained `ContextMenu`, `hint` and opening upward
**Review:** sent at c0c1f96
**Fix pass:** done - all eight findings: the builder's proposal has its height again; an arrow an undo took away is no longer selected; the tools fit beside a panel from 821 px; who only reads gets "Open block" on a right click and no empty bar; a paste at the far corner ends; a new block does not take the problems of a removed one; every undo clears the test's light
**Side effects check:** done - inbox keys and dialog unchanged (unit tests), builder previews checked in the page and in a dialog, queue presence held by the reviewer's probe, both catalogs complete
**Docs check:** done - user guide, `apps/web/AGENTS.md`, `packages/ui/AGENTS.md`, ui-guidelines, STATE and decisions (AD-122); README says nothing of the editor's controls
**Break the plan:** round 1 - critical: 1 - high: 8 - C1 no `TopBar` means no presence beat, so the person's queue stops giving them customers (criterion 1); H1 keys died after a click on a floating button (19); H2 the library's box over a selection blocks clicks on the blocks (12); H3 Space or Hand over a block moved it (7, 8); H4 `next/link` in the panel skips `beforeunload` (22); H5 keys acted on a canvas nobody sees (19); H6 Ctrl+S before a chips field committed its text (19); H7 a reused step id caught a pasted link (13); H8 Ctrl+S over the builder's apply (19)

## Problem

The flow editor (`/bots/:id`) is a page with a board inside it: side rail, page head, tabs, a row of
buttons, a column of twelve pills and a side panel that squeezes the board to about 590 px of a
1290 px window (`captures/before.png`). The wheel does nothing on the board, only one block can be
selected, a removed block or arrow cannot be brought back, and the only key is Delete on an arrow.
Renato, 2026-12-23: "it is too raw, no good navigation on the canvas, a tight layout"; asks for a
full page "with floating buttons, like a Figma or n8n", "more controls, zoom, etc, shortcuts and keys".

When this ships, the flow fills the window and everything else floats over it. A person moves around
with wheel, trackpad, Space or minimap, selects and moves several blocks, duplicates, copies, removes
and undoes, adds a block where an arrow is dropped, and does the frequent things from the keyboard.

## Must never

| Must never                                                                       | Mechanism                                                                                                                                                                                                                                                                                        | Criterion  |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A key pressed while typing changes the flow                                      | `editorShortcut(event, place)` in `lib/shortcuts.ts` answers null for fields, a modal dialog, an open menu, and controls inside the side panel (a tooltip does not count); tested                                                                                                                | 19         |
| Work is lost by a key or by leaving                                              | removing is one undo step; one guard for unload and for in-app links while the draft differs from the saved one                                                                                                                                                                                  | 14, 15, 22 |
| Working here makes the person look away and their queue skips them               | the shell calls `usePanelPresence()` itself, also while loading and after a failed load                                                                                                                                                                                                          | 1          |
| A key changes a canvas nobody sees                                               | `editorShortcut` gets `boardVisible`; false in Settings and with a proposal shown                                                                                                                                                                                                                | 19         |
| A save overwrites what the builder is storing                                    | `BuilderHost` tells the page while it stores; saving and every edit wait for it                                                                                                                                                                                                                  | 19         |
| Undo brings back a flow the server no longer has                                 | history holds only `{flow, positions}` of this draft and is emptied by every load (first load, builder apply or undo)                                                                                                                                                                            | 15         |
| A copied block keeps a link to a step that does not exist, or takes an id in use | pure `copyBlocks` / `pasteBlocks` in `lib/canvas.ts`: new ids by `newStepId`, links inside the copy follow the copy, links outside are kept only while that very step exists (removing a step also drops the clipboard's links to it, a load empties the clipboard); the step limit is respected | 13         |
| A flow saved here runs differently                                               | same `Flow` object and the same `cleanFlow` and save as today; layout stays out of the flow JSON (AD-063)                                                                                                                                                                                        | 17         |
| A viewer who cannot manage edits by a key or a menu                              | every edit goes through one `edit()` that returns when `canManage` is false                                                                                                                                                                                                                      | 20         |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                                                                         | Verified by | Evidence                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `@xyflow/react` 13.1.0 (installed): `panOnScroll` pans with the wheel, `ctrlKey` + wheel (also a trackpad pinch) zooms, `zoomActivationKeyCode` turns the wheel into zoom while held (needed for ⌘)                                                                                                                        | doc         | read in the installed source, `createPanOnScrollHandler` and `createFilter` of `@xyflow/system` 1.0.2, 2026-12-23 |
| `selectionOnDrag` draws a box only when the left button does not pan (`panOnDrag={[1]}`); touch still pans; holding `panActivationKeyCode` (Space) pans with the left button                                                                                                                                               | doc         | `Pane/index.tsx`, `FlowRenderer/index.tsx` of the installed source                                                |
| Space or a left-button pan never starts on a draggable block (`nopan`), so `nodesDraggable` goes off while Space is held or Hand is on; after a selection box the library lays `NodesSelection` over the blocks with its own pointer events and no click, so the page hides it (CSS) and drags the selection by its blocks | doc         | `xypanzoom/filter.ts`, `NodeWrapper/index.tsx`, `NodesSelection/index.tsx`, `base.css:243`                        |
| `onConnectEnd` runs also when the arrow is dropped on nothing; `MiniMap` takes `pannable` and `zoomable`                                                                                                                                                                                                                   | doc         | `dist/index.d.ts` of the installed package                                                                        |
| `deleteKeyCode`, `disableKeyboardA11y` null/true keep the library from deleting or moving blocks by itself                                                                                                                                                                                                                 | doc         | `useGlobalKeyHandler.ts`, `NodeWrapper/index.tsx`                                                                 |

## Shape

Reuses the board, `lib/canvas.ts`, `SidePanel`, `Modal`, `Menu`, `Tip`, the builder and the save as
they are; only `/bots/:id` changes its layout. Rules that change an outcome (history, copy, paste,
removing several, nudging, which key does what) are pure functions in `apps/web/lib`, unit tested.

1. `/bots/:id` -> `AgentEditor` (exists) draws a shell with no side rail: the canvas fills the window, the bars float
2. the canvas of the page is `FlowBoard` (new, `board.tsx`); the builder's previews keep the old drawing, now only read
3. a key -> `editorShortcut` in `lib/shortcuts.ts` (exists) -> the handler of the matching button
4. an edit -> `lib/canvas.ts` (exists) returns the new `{flow, positions}` -> `lib/flow-history.ts` (new) records it -> the draft
5. out: "Save" as today: `PATCH /bot-agents/:id` with `flow` and `layout` only when they changed

```mermaid
flowchart LR
    P[AgentEditor] --> B[FlowBoard]
    B --> S[lib/shortcuts.ts]
    S --> E[edit in lib/canvas.ts]
    E --> H[lib/flow-history.ts]
    H --> D[draft]
    D -->|Save| A[PATCH /bot-agents/:id]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| stored data | nothing to migrate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| readers     | none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| shared code | `FlowCanvas` - callers `bots/[id]/editor.tsx`, `bots/builder.tsx` (`ProposalBoard`, criterion 21); `SHORTCUTS` - readers `keys.tsx` (dialog, `Tip`), inbox listener: gains a `scope`, so the inbox dialog and `matchShortcut` see only their own; `SidePanel` unchanged (the variables thread adds `actions`); `BuilderHost` - callers list, flow page, AI agent page: only the flow page restyles it, and it gains an optional `onStoring`; `TopBar` - not drawn here, so its `usePanelPresence()` moves with the page |

Data: none - nothing stored changes.
States: none - no entity changes state.

## Surface

None - nothing consumed outside.

## Landing

None - no schema, contract or dependency. The rule "shortcuts never use Ctrl or ⌘" (AD-037) and "the
board's only key is Delete on an arrow, blocks go only by Remove" (AD-063) are superseded for the flow
editor by a new decision (AD-122).

## Criteria

### S1: the canvas is the page (P1)

**Acceptance Criteria**

1. WHEN an admin opens `/bots/:id` THEN the person SHALL keep counting as online for their queues, as on any page, and the canvas SHALL fill the whole window, without the side rail, at 1280x800 and 390x844, with no page scroll in either direction
2. The top SHALL show floating: back to Flows, the flow's name and state, "unsaved changes" WHILE the draft differs from the saved one, the tabs Flow and Settings, and, for who manages, the builder, "Active", "Test" and "Save"; the state SHALL appear once: the switch for who manages, a badge for who does not; controls SHALL stand in groups by purpose (where I am, state, tools, save) with a divider between groups, in the shared button-group style (`captures/before-header.png` shows the crowding to fix), here and in every floating bar; at 820 px or less the bar SHALL keep back, name, "Save" and "More options" with the rest
3. WHEN "Settings" is picked THEN today's settings SHALL show over the canvas in a scrolling sheet, both tabs staying mounted; an error of a save SHALL open the tab that has it, as today; errors and "Saved." SHALL float where they are seen in both tabs
4. WHEN a block, the trigger, "Test" or the builder opens THEN its panel SHALL float over the canvas on the right without resizing it, scroll inside itself, and the opened block SHALL be brought into the part of the canvas the panel leaves free; one panel at a time; the builder's preview SHALL float too, scrolling inside itself
5. Blocks SHALL show an icon and a colour for their kind (talk, decide, act, end), the same as in the palette; a selected, invalid, lit, waiting or proposed block SHALL still be told apart, in light and dark
6. WHEN the page loads, fails to load or has an empty flow THEN it SHALL say so in the same full page, with a way back; the empty flow SHALL offer "Add block"

### S2: moving around (P1)

**Acceptance Criteria**

7. On the canvas the wheel or two fingers SHALL pan (Shift + wheel sideways), Ctrl or ⌘ + wheel and a pinch SHALL zoom at the pointer, Space + drag or the middle button SHALL pan, also when it starts on a block, without moving the block; zoom from 10% to 200%
8. Floating tools SHALL switch between Select (drag on empty space draws a selection box) and Hand (drag pans, also over a block; a click still opens it); the choice SHALL be remembered in this browser; a finger always pans
9. A floating bar SHALL have zoom out, the current zoom as a menu (50%, 100%, 200%, fit everything, fit the selection), zoom in, undo, redo, tidy up, minimap on/off and keyboard shortcuts, each with a `Tip` and its keys; at 820 px or less it SHALL show only add block, undo, redo and fit everything, the rest in a menu, with no bar over another nor past the edge at 390x844
10. The minimap SHALL show the blocks in their kind's colour and the part in view, move the view when dragged or clicked, and its on/off SHALL be remembered in this browser; not drawn at 820 px or less

### S3: editing (P1)

**Acceptance Criteria**

11. "Add block" SHALL open a floating palette with search, kinds grouped, icons, on the left above 820 px so it and the panel on the right can be open together without covering each other; a click adds in the middle of the free view, a drag adds where dropped; it stays open until closed. WHEN an arrow is dropped on empty canvas THEN the palette's list SHALL open there and the block picked SHALL be created there, connected; Esc cancels. WHEN "+" on a selected or hovered arrow is used THEN the block picked SHALL be put between the two: the arrow goes to it and its first output goes to the old target; kinds with no output are not offered
    - an arrow from the trigger → the new block becomes the start and goes on to the old start
12. Shift + click SHALL add or take a block from the selection, a selection box SHALL select what it touches, and after it each block SHALL still answer click, Shift + click and right click; dragging any selected block SHALL move all of them as one undo step; blocks snap to a 10 px grid; with more than one selected the panel is closed and a small bar SHALL offer duplicate and remove
13. Duplicate, copy and paste SHALL work on the selected blocks inside this flow, never the trigger; the copies become the selection
    - copy A→B plus A→C, select A and B → A'→B', A'→C; C removed before pasting → the output of A' to C is empty, also when a new block took C's id
    - at the step limit (`STEP_LIMIT`) → nothing is added and a message says why
14. Remove (button, menu or key) SHALL remove every selected block except the trigger with its arrows, or the selected arrow, as one undo step, with no question and a message with "Undo"
15. Undo and redo SHALL walk at least 100 edits of blocks, arrows, positions and step fields; typing in one field of one block within one second of the last key SHALL be one step; a new edit clears redo; settings are not in it; every load empties it; an undo SHALL also clear the test's light and close the panel of a block that no longer exists
16. A right click SHALL open a menu: on a block (open, start here, duplicate, copy, remove), on the canvas (add block here, paste, select all, fit everything, tidy up); everything in it SHALL also be reachable without a right click
17. A flow loaded and saved with no edit SHALL send the same `flow` as today

### S4: keyboard (P1)

**Acceptance Criteria**

18. The keys SHALL be, read from the one registry and listed in "Keyboard shortcuts" of this page:
    - V select, H hand, A add block, T test, Shift + 1 fit everything, Shift + 2 fit the selection, Shift + 0 100%, + and - zoom, M minimap, ? the list
    - Ctrl/⌘ + S save, Z undo, Shift + Z (and Ctrl + Y) redo, D duplicate, C copy, V paste, A select all
    - Enter opens the selected block, Delete/Backspace remove, arrows move the selection 10 px (50 with Shift), Esc closes the menu, palette or panel, then clears the selection
19. A key SHALL act WHILE the canvas is what is on screen (not in Settings, nor with a proposal shown) and focus is on the canvas, a floating button or bar, the page body or the opened panel itself; never in a field, on a control inside a panel, or with a modal dialog or menu open; a tooltip SHALL not stop it, and a focused button keeps its own Enter and Space
    - Ctrl/⌘ + S SHALL work from anywhere in the page but a modal dialog: it first commits the field being typed in (a word typed in a chips field is saved), then saves; with nothing to save, while a save runs or while the builder stores, it does nothing
    - Ctrl/⌘ + C with text selected copies the text; holding a key repeats only zoom, undo, redo and arrows
20. WHERE the person cannot manage the flow, only moving around, selecting, opening and the list of keys SHALL work, by key, menu and button
21. The builder's preview in a dialog or a list SHALL keep today's embedded board: the wheel scrolls the page, no tools, zoom buttons only
22. WHEN the page is left with unsaved changes THEN it SHALL ask first: the browser on a reload, a close or the back button to another document, and the page itself on a link inside the panels or bars, which opens only after a yes; not after a save, nor after deleting the flow
23. After a mouse click on a block, Space SHALL pan and not press the block; Tab SHALL still reach every block start first, with a visible focus, and Enter or Space open it

### S5: tests and docs (P2)

**Acceptance Criteria**

24. Unit tests SHALL cover history (coalescing, limit, redo cleared), copy and paste, insert in an arrow, removing several, and the key rules on both sides of 19; `canvas.spec.ts` keeps being the one browser path and gains undo; the guides, README, `apps/web/AGENTS.md`, `.specs/ui-guidelines.md` and the decision describe the new editor

## Out of scope

| Excluded                                                         | Why                                                                   |
| ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| What is inside the step panel, the variable picker and highlight | the thread that lands before this one                                 |
| Copy between flows                                               | tags, agents and queues belong to one company; needs its own rule     |
| Comments, groups of blocks, live co-editing, renaming step ids   | new capabilities nobody asked for                                     |
| A new way to save (autosave)                                     | the bot answers customers with what is saved; saving stays a decision |

## Assumptions

| Assumption                 | Chosen default                          | Rationale                                    | Confirmed? |
| -------------------------- | --------------------------------------- | -------------------------------------------- | ---------- |
| Main menu on this page     | hidden; the back button leaves          | "full page, like a Figma"                    | y          |
| Plain drag on empty canvas | selection box, with a visible Hand tool | what Figma and n8n do                        | y          |
| Plain wheel                | pans; zoom with Ctrl/⌘ or pinch         | what Figma and n8n do                        | y          |
| Click on a block           | opens its panel, as today               | one gesture fewer than n8n's double click    | y          |
| Minimap                    | on at first above 820 px                | navigation is the complaint                  | y          |
| Removing blocks            | no question, with "Undo"                | reversible, and nothing is live until "Save" | y          |

**Open questions:** none - all resolved by the product-owner proxy (Answers).

## Side effects

| Item                                                                                                    | Applies? | Where                                        |
| ------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------- |
| Screen or control                                                                                       | yes      | 1-23, both sizes, light and dark             |
| Copy                                                                                                    | yes      | every new text in both catalogs              |
| Access                                                                                                  | yes      | 20                                           |
| Decisions                                                                                               | yes      | AD-122 supersedes parts of AD-037 and AD-063 |
| Docs                                                                                                    | yes      | 24                                           |
| Deploy                                                                                                  | yes      | dev after the merge; production by version   |
| Queue presence                                                                                          | yes      | 1                                            |
| Audit, tenant, errors, realtime, env, migration, dependency, WhatsApp, contact data, logs, paid service | no       | web only                                     |

## Answers

- The six assumptions: "all six accepted" - Assumptions
- Palette: "above 820 px the palette SHALL open floating on the left, so it and the right-hand panel can be open together without covering each other" - criterion 11
- Top bar: "the flow's state SHALL appear once: the 'Active' switch for who manages, the state badge for who does not" - criterion 2
- Phone: "the floating bar SHALL show only Add block, undo, redo and fit everything; the other tools SHALL be in a menu, and no bar SHALL overlap another or overflow at 390x844" - criterion 9
- AD-037 and AD-063: "superseding them for this editor only is justified ... Ctrl/⌘ stays forbidden on other screens" - criterion 18

## Differences from the source

None - the capture shows today's screen, not the result

## Sources

- Renato's message of 2026-12-23 - binding - full page, floating buttons, zoom, controls, shortcuts
- ![before](captures/before.png) - non-binding - user: "it is too raw, no good navigation on the canvas, a tight layout" - today's screen, the one to replace
- ![header](captures/before-header.png) - non-binding - user: "a button group is better with a divider or something, it is a bit crowded, see?" - today's header (Renato, 2026-12-23 14:31 UTC), criterion 2
- Figma and n8n - non-binding - user: "like a Figma or n8n, you know?" - gestures and floating layout
