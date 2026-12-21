# Base components of the new layout

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Update the "Novo layout das telas" backlog item with audit findings 7-14 (Q1). 2. SortableList has a generic API (rows, key per row, onMove(id, after), render-prop rows) so the Builder and Canvas can reuse it (Q2). 3. Keep `move` working until no panel caller uses it (Q3). 4. SidePanel keeps form state across the 820 px switch, never discards unsaved edits silently, and the docked layout causes no horizontal page scroll at 1280 px (Q4). 5. Only the SectionNav row scrolls sideways, never the page (Q5). 6. One in-flight move per list (Q6). 7. Add the three Must never rows from Q7, each with a test. 8. Apply the copy changes from Q9, including the gender-neutral pick announcement and the business-rule check on Card descriptions on the AI agent page." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** feature renumbered to 40 and AD-057 at merge (38 and AD-055 landed meanwhile); review `differs` rows kept as consequences of the approved criteria: stage name boxes are wider and rows 3 px taller because the arrow buttons are gone (criterion 1), the Bots company select now shows at its existing 320 px maximum and the phone empty state fits because the tab block is one row (criterion 11)
**Review:** sent at e82e73d - fresh reviewer sub-agent; verdict: pass with findings - 1 a finger drag sent the move before a half-typed rename (criterion 1), 2 the fields table beside the docked side panel wrapped type and actions at 1280 px (Q4 c); four `differs` rows (see review.md)
**Fix pass:** done - the handle blurs the focused name box on pointer down so the rename is sent before the move (e2e: mouse and touch send `{name}` then `{after}`); type, count and actions keep one line beside the docked panel (e2e: row under 100 px); audit.md and e2e/AGENTS.md references updated; notes left as notes
**Side effects check:** all rows of `docs/side-effects.md` walked against `da5777c..HEAD` - applied: audit sentence (`stage.update`, `custom_field.update` with `after`, web test), access (existing checks before a move, api tests), realtime (stage moves publish as before), screen or control (stages, fields, 8 Bots pages, AI agent page at both sizes; `components.spec.ts` and the full `pnpm e2e`, 94 passed), copy, error texts (`order_changed`), docs, decisions (AD-057), deploy (the `main` run after the merge); not applicable: migration, dependency, queue, env
**Docs check:** re-read `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, `e2e/AGENTS.md`, `docs/patterns/web.md`, `docs/architecture.md`, `.specs/ui-guidelines.md` (new Components section), README (no api notes on reorder) - updated; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 a finger drag could not reach an off-screen row (20 stages, 50 fields): the list now scrolls while the dragged row nears its edge, row midpoints are measured at drag start and corrected for the scroll, Home/End move to the ends (criteria 2, 3, 16); H2 the side panel the Builder and Canvas need was not built and `Drawer` is modal and left-only: new `SidePanel` (docked, non-modal beside the content above 820 px, a modal sheet from the right at 820 px or less), used by Fields' edit form (S3, door 2); H3 a target index applied to a list changed by a colleague lands in the wrong place: the contract is now `{after: <sibling id> | null}`, 409 `order_changed` when that sibling is gone, and a held keyboard pick is cancelled when the list reloads (door 1, criteria 4, 5, 6); H4 React's `stopPropagation` cannot stop the drawer's document listener (React also listens on `document`): the handle stops `touchstart` with a native listener on the element (criterion 8)

## Problem

The panel has no shared control for the things the next bot features need. Lists are reordered
with arrow buttons: "Edit stages" in Sales moves a stage one place per click and per request (←
and →), and Contacts › Fields does the same with ↑ and ↓, so moving the fourth item to the top
takes three clicks and three saves. The Bots area is eight tabs that wrap into four rows on a
phone (about 160 px above every Bots page) and fill the width on a desktop, and the queued Builder
and Canvas add more. Dialogs have no title bar or close button, and every bot screen hand-builds
its "titled box with a description and controls" (`bot-box`). Who pays: every admin who orders a
funnel or fields, every Bots user on a phone, and the next three bot features (Simulate agent,
Builder, Canvas), which would each invent these controls again. Evidence: Renato's backlog item
"Novo layout das telas" (2026-12-20): "faltam componentes específicos pra sort order por exemplo,
drag and drop, e tem uns botões simples e ruins em algum lugar pra sort; alguns cards são um
amontuado de textos e seções; trabalhar mais com sidebars, drawers, modals"; Renato
(2026-12-21 15:43 UTC) prioritized the bot and agent features, which need these components; the
visual audit in [audit.md](audit.md) (findings 1-6, 15) and the captures below.

When this ships, an admin reorders funnel stages and contact fields by dragging a handle (mouse,
finger or keyboard), the Bots area has a side list on wide screens and one scrolling row on a
phone, dialogs have a title and a close button, and the components live in `@superbaileys/ui` for
the bot features that follow.

## Must never

| Must never                                                                                                | Mechanism                                                                                                                                                                                                                                                                                                      | Criterion   |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| A reorder lands in the wrong place, is applied twice, or loses an item                                    | one `PATCH` per drop naming the sibling it lands after (`after`), never an index; the db rule locks the siblings (`FOR UPDATE`), answers 409 `order_changed` if that sibling is gone, moves one item and renumbers `0..n-1`; a repeat changes nothing; a held keyboard pick is cancelled when the list reloads | 3, 5, 6, 10 |
| Someone reorders another company's stages or fields                                                       | the existing loaders (`loadStageLocked`, `loadField` + `assertCanManage`) run before the move; api test with a second company answers 404 / 403                                                                                                                                                                | 7, 10       |
| The screen shows an order the server refused                                                              | the list shows the dropped order only while the request runs; on an error it returns to the server's order and shows the error line; the order is reloaded after success                                                                                                                                       | 4           |
| A click or tap on the handle drags, or a drag starts a navigation or a text selection                     | a drag starts only after 6 px of movement from the handle (`DRAG_START_PX` in `sort.ts`, tested); the handle is a `button` with `touch-action: none` and no default action                                                                                                                                     | 2, 8        |
| A finger dragging a handle scrolls the page or opens the navigation drawer                                | `touch-action: none` on the handle; a native `touchstart` listener on the handle element stops propagation before the event reaches `document`, where both React and the drawer listen; while a modal is open the drawer cannot open (37, criterion 11)                                                        | 8           |
| Someone who cannot use a mouse or a finger cannot reorder                                                 | the handle supports Space/Enter to pick, arrows to move, Space/Enter to drop, Esc to cancel, with Portuguese announcements in a live region                                                                                                                                                                    | 3           |
| Focus is lost after a drop                                                                                | focus stays on the moved item's handle after the drop and after the reload                                                                                                                                                                                                                                     | 3           |
| A Bots user loses a tab, or sees one they should not                                                      | `SectionNav` renders the same item list `BotTabs` builds today, with the same role rules; e2e specs keep finding `navigation "Bots"` and its links                                                                                                                                                             | 11          |
| A row that is off screen cannot be reached by a finger drag                                               | the scroll container scrolls while the dragged row is within 48 px of its edge (`autoScrollStep` in `sort.ts`, tested); row midpoints are measured at drag start and corrected for the scroll; Home/End and the keyboard reach any place                                                                       | 2, 3        |
| The side panel makes the page behind unusable on a wide screen, or leaves the phone page usable behind it | `SidePanel` is a plain `<aside>` beside the content above 820 px and a modal `<dialog>` at 820 px or less                                                                                                                                                                                                      | 11          |
| Text typed in a side panel is lost without warning                                                        | `SidePanel` is one `<dialog>` element that switches between `show()` (docked) and `showModal()` (sheet) without remounting its content; "Editar" on another field while the form has changes asks "Descartar as alterações?" first                                                                             | 9           |
| Two reorders overlap and the final order differs from what the screen shows                               | one move request per list at a time: handles ignore a new pick while a move runs; the list reloads from the server after each answer                                                                                                                                                                           | 2, 4        |
| Starting a drag on a stage drops or half-saves a rename being typed                                       | the handle is the only drag target; pressing it blurs the name box, which saves on blur as today, before the move request                                                                                                                                                                                      | 1           |
| A caller of `Modal` changes behaviour                                                                     | `Modal` keeps its props and behaviour; `title` and `footer` are optional; the 12 callers are untouched except "Edit stages"                                                                                                                                                                                    | 13          |

## External behavior

| Behavior relied on                                                                                                                                                             | Verified by | Evidence                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Pointer Events fire for mouse and touch; with `touch-action: none` on the element and `setPointerCapture`, a touch drag keeps sending `pointermove` without scrolling the page | test        | e2e drags the handle with the mouse (desktop) and with CDP `Input.dispatchTouchEvent` (phone, `hasTouch`), as `drawer.spec.ts`                  |
| React 19 under Next.js attaches its event listeners to `document` (the hydration root), so `stopPropagation` in a React handler does not stop another `document` listener      | doc         | `next/dist/client/app-index.js` (`appElement = document`, passed to `hydrateRoot`); the e2e phone drag on Fields checks the drawer stays closed |
| Native `<dialog>` `showModal()` makes the page inert, closes on Esc, and `close()` returns focus to the element focused before it opened                                       | test        | `Modal` relies on it since 05; e2e checks the close button and Esc on "Edit stages"                                                             |

## Shape

Reuses `Modal` (moved, not rewritten), the `.tabs` look, the Glass tokens and the existing stage and
field rules; no new dependency. The outcome rules run where vitest reaches: the move itself in
`packages/db` (`moveStageTo` inside `updateStage`, `updateField`), and the drag decisions (start
threshold, drop index from the pointer, keyboard moves, array move) as pure functions in
`packages/ui/src/sort.ts`.

1. "Edit stages" / "Fields" -> `SortableList` (door 2, `packages/ui`) renders rows with a handle; pointer or keyboard input goes to `sort.ts` (door 2): start, drop index, key moves
2. drop -> `api('/stages/:id' | '/custom-fields/:id', PATCH {after})` (exists, `after` door 1)
3. `updateStage` / `updateField` (exists, `packages/db`) - lock siblings, check `after` is still a sibling (else 409), move after it, renumber, one audit row, realtime as today
4. out: the screen reloads the order; focus stays on the handle
5. Bots pages -> `BotTabs` (exists) builds the same items and renders them in `SectionNav` (door 2): side list > 820 px, one scrolling row <= 820 px
6. AI agent page -> `Card` (door 2) for Configuration, Tools, Skills, MCP tools
7. Fields "Editar" -> `SidePanel` (door 2): the edit form beside the list (> 820 px) or in a sheet (<= 820 px)

```mermaid
flowchart LR
    S[1. SortableList door 2] --> R[1. sort.ts door 2]
    S -->|2. PATCH after| A[2. api routes exists]
    A --> D[3. updateStage / updateField exists]
    D -->|4. reload| S
    B[5. BotTabs exists] --> N[5. SectionNav door 2]
    G[6. AI agent page] --> C[6. Card door 2]
    F[7. Fields edit] --> P[7. SidePanel door 2]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| domain      | none - `position` already orders stages and fields                                                                                                                                                                                                                                                                                                           |
| stored data | nothing to migrate; positions are renumbered on the first move as today                                                                                                                                                                                                                                                                                      |
| readers     | the Sales board and the contact panel read stages and fields by `position` (unchanged); the audit page reads `stage.update` / `custom_field.update` rows (criterion 12)                                                                                                                                                                                      |
| shared code | `updateStage` patch gains `after` (callers: `apps/api/src/sales-routes.ts`); `updateField` patch gains `after` (callers: `apps/api/src/crm-routes.ts`); `Modal` moves to `@superbaileys/ui` and `apps/web/app/ui.tsx` re-exports it (12 callers, `grep -rn "<Modal" apps/web/app`); `BotTabs` takes children (8 callers, `grep -rn "<BotTabs" apps/web/app`) |

```mermaid
erDiagram
    pipelines ||--o{ stages : "orders by position"
    companies ||--o{ custom_fields : "orders by position"
```

New: nothing - `position` exists. States: a sortable row: idle -> picked (pointer past 6 px, or
Space/Enter) -> dropped (one request) or cancelled (Esc, pointer cancel); nothing stored moves
through states.

## Surface

| Route                      | In                                                                                                | Out      | Status                                                                                                                                                    | Who                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `PATCH /stages/:id`        | `after` (a stage id of the same pipeline, or `null` for first), optional, besides `name`, `move`  | `{ id }` | 200; 400 `invalid_request` (not a uuid, itself, or with `move`); 409 `order_changed` (that stage is gone or in another pipeline); 401; 403; 404 invisible | as today: company admins and masters of the stage's company |
| `PATCH /custom-fields/:id` | `after` (a field id of the same company, or `null`), optional, besides `label`, `options`, `move` | `{ id }` | 200; 400 `invalid_request` (as above); 409 `order_changed`; 401; 403; 404 invisible                                                                       | as today: company admins and masters of the field's company |

## Landing

| One-way door                                    | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Alternative rejected                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Reorder contract                             | `PATCH /<items>/:id {"after": <sibling id or null>}` (`null` = first); the server moves that one item right after the named sibling in its current order, renumbers the siblings `0..n-1`, writes one audit row whose `detail` has `after` (the sibling's name or label, or null), and answers 409 `order_changed` when the sibling is gone; `move` stays working until no panel caller sends it (removed only in a later change)                                                          | `PUT /<parent>/order {ids:[...]}` (the whole order): a colleague's add or delete between load and drop makes the list stale and needs a conflict answer; a target index (`position`): a colleague's add or delete shifts every index, so the item lands in the wrong place (break H3); a neighbour id either still means what the user saw or fails loudly |
| 2. The panel's base components in `packages/ui` | `SortableList` (`sortable.tsx`, rules `sort.ts`, `sortable.css`; generic: `items`, `getId`, `onMove(id, after)`, a render-prop row receiving the handle props), `SidePanel` (`side-panel.tsx`, `.css`), `SectionNav` (`section-nav.tsx`, `.css`), `Modal` (`modal.tsx`, `.css`), `Card` / `CardSection` (`card.tsx`, `.css`), each exported from `@superbaileys/ui` with its CSS imported once in `apps/web/app/layout.tsx` (AD-054 shape); every reorder in the panel uses `SortableList` | a drag-and-drop library (`@dnd-kit/*`): one more dependency for the few behaviours needed here, and its rules would sit outside the tested `sort.ts` that AD-054 asks for; arrow buttons: what Renato asked to replace                                                                                                                                     |

- Nothing else in this change is hard to reverse

## Criteria

### S1: drag to reorder funnel stages (P1)

An admin reorders the stages in "Edit stages" by dragging, by finger or with the keyboard.

**Acceptance Criteria**

1. WHEN an admin opens "Editar etapas" THEN the system SHALL show the dialog titled "Etapas do funil" with a close button "Fechar" in its title bar, one row per stage in board order with a drag handle labelled "Reordenar <stage name>", the name box and "Excluir", and no ← or → buttons; WHEN the admin presses a handle while typing in a stage's name box THEN the rename SHALL save as it does on blur today, then the move SHALL run (they replace `captures/stages-dialog-desktop.png` and `captures/stages-dialog-phone.png`)
2. WHEN the admin presses a stage's handle and moves the pointer (mouse or finger) more than 6 px THEN the row SHALL follow the pointer and the other rows SHALL open a gap where it would land; WHILE the dragged row is within 48 px of the top or bottom edge of the list's scroll container THEN that container SHALL scroll toward that edge; WHEN released THEN the system SHALL send one `PATCH /stages/:id {after}` naming the stage it now follows (`null` when first) and show the new order; a press and release under 6 px SHALL do nothing
   - drag "Negociação" above "Novo" → one request `{after: null}`, the board shows Negociação first; a click on the handle → no request; 20 stages on a phone, drag the last one to the top edge → the list scrolls and it can land first
3. WHEN the handle has focus and the admin presses Space or Enter THEN the system SHALL pick the row and announce "Movendo <name>. Use as setas para mover e Espaço ou Enter para soltar. Esc cancela."; ↑/← and ↓/→ SHALL move it one place and Home/End to the first/last place (announcing "Posição <i> de <n>"), Space or Enter SHALL drop it (one request) and Esc SHALL put it back with no request; focus SHALL stay on the moved row's handle after the drop and the reload; IF the list reloads while a row is picked THEN the pick SHALL be cancelled with the announcement "A lista mudou. Movimento cancelado."; WHILE a move request of the list runs THEN no handle of that list SHALL start a new move
4. IF the api refuses a move THEN the system SHALL show the server's order again and the error line with the area's error text (409 `order_changed`: "A lista mudou enquanto você movia o item. Confira a ordem e tente de novo."); the new order SHALL stay only after the api answered 200
5. WHEN `PATCH /stages/:id` has `after: <id or null>` THEN the system SHALL move that stage right after the named stage of the same pipeline in its current order (first for `null`), renumber the pipeline's stages `0..n-1`, publish the change as today and write one `stage.update` audit row with `detail {name, after}` (`after` = the preceding stage's name, or null); IF the stage already sits there THEN nothing SHALL change and no audit row SHALL be written
   - stages A,B,C,D: D after null → D,A,B,C; A after D → B,C,D,A; B after A → unchanged, no audit row; D after A while a colleague deleted A → 409 `order_changed`, order unchanged
6. IF `after` is not a uuid or null, names the stage itself, or is sent together with `move` THEN the api SHALL answer 400 `invalid_request`; IF it names a stage that is not in the same pipeline (deleted meanwhile, or another pipeline) THEN 409 `order_changed`; in both cases nothing SHALL change
7. IF the caller cannot manage the stage's company THEN `PATCH /stages/:id` with `after` SHALL answer as a rename does today (403 for an agent of the company, 404 for another company's stage)
8. WHILE a finger drags a handle THEN the page and the dialog SHALL scroll only by criterion 2's edge rule and the navigation drawer SHALL not open, even for a handle near the left edge outside a dialog; a vertical swipe outside the handles SHALL scroll the list as usual

### S2: drag to reorder contact fields (P1)

**Acceptance Criteria**

9. WHEN an admin opens Contacts › Fields THEN each field row SHALL have the drag handle "Reordenar <field label>" in place of the ↑ and ↓ buttons, with criteria 2-4 holding for fields (`PATCH /custom-fields/:id {after}`); WHEN the admin uses "Editar" on a field THEN the edit form (name, options) SHALL open in a `SidePanel` titled "Editar campo" beside the list above 820 px, the list staying usable, and as a sheet from the right at 820 px or less; "Salvar" saves and closes it, "Cancelar", "Fechar" and Esc close it without saving, and focus returns to that row's "Editar"; IF the form has unsaved changes and the admin uses another field's "Editar" THEN the system SHALL ask "Descartar as alterações?" ("Descartar" / "Continuar editando"); IF the window crosses 820 px while the panel is open THEN it SHALL switch between docked and sheet keeping what was typed; at 1280x800 the docked panel SHALL cause no horizontal page scroll
10. WHEN `PATCH /custom-fields/:id` has `after` THEN the system SHALL apply the rule of criterion 5 to the company's fields, with one `custom_field.update` audit row `detail {key, after}` (`after` = the preceding field's key, or null), and criteria 6 and 7 SHALL hold for this route

### S3: the Bots side list and the side panel (P1)

**Acceptance Criteria**

11. WHILE the window is wider than 820 px THEN every Bots page with tabs SHALL show its sections as a vertical list beside the page content (each label in full, the current one marked `aria-current="page"`), and WHILE it is 820 px wide or less THEN as one row that scrolls sideways, never wrapping, with the current item scrolled into view when the page opens and only that row scrolling sideways, never the page; the list SHALL be the navigation "Bots" with the same items, order and role rules as today (the four-row block in `captures/bots-tabs-phone.png` and the full-width row in `captures/bots-tabs-desktop.png` are what this replaces)

### S4: shared Modal, Card and the guideline (P2)

**Acceptance Criteria**

12. The audit page SHALL show a stage or field move by `after` as "<who> moveu a etapa <name> no funil" / "<who> mudou a ordem do campo <key>"
13. `Modal` SHALL live in `@superbaileys/ui` with optional `title` (a title bar with the title and a "Fechar" button that closes like Esc) and `footer` (actions at the bottom); without them it SHALL behave and look as today; `apps/web/app/ui.tsx` SHALL re-export it so its other callers do not change
14. The AI agent page SHALL show Configuration, Tools, Skills and MCP tools as `Card`s from `@superbaileys/ui` (a section with a title bar, an optional description and its content), keeping each section's accessible name; their descriptions guide the user and never explain the tool's rules (the agents list's "Nesta versão eles podem ser testados aqui; a etapa de fluxo que os usa vem a seguir" is removed)
15. `.specs/ui-guidelines.md` SHALL gain a "Components" section naming which component to use for a reorder (`SortableList`, never arrow buttons), a section menu (`SectionNav`), a panel beside the content (`SidePanel`), the phone menu (`Drawer`), a dialog (`Modal`) and a group of settings (`Card`), and `audit.md` SHALL list the audit's findings, those not fixed here going to the backlog item "Novo layout das telas"
16. `sort.ts` SHALL hold the drag start threshold (6 px), the drop-index rule (a row's midpoint), the edge auto-scroll rule (48 px), the keyboard moves, the array move and the `after` of a moved item as exported functions and constants with vitest tests; the e2e SHALL drag a stage with the mouse (desktop) and a finger (phone), reorder with the keyboard, check a click on the handle sends nothing, drag a field (the phone drag checks the menu drawer stays closed), open and close the field side panel, and check the Bots list at both sizes

## Out of scope

| Excluded                                                 | Why                                                                                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Manual order of deal cards in Sales columns              | needs a stored card position (Sales v2); the backlog item "Novo layout das telas" keeps it                  |
| Migrating the other screens (audit findings 7-14)        | screen migration is the rest of "Novo layout das telas"; Renato prioritized the bot features after this one |
| The Builder chat and the Canvas step editor themselves   | their features; they use `SidePanel` and `Card` from here                                                   |
| Reordering flow steps or menu options in the flow editor | the Canvas replaces that editor's layout; it uses `SortableList` or its own canvas                          |
| Changing "Testar" on the AI agent page                   | five e2e specs drive it on both sizes; no audit finding against it                                          |

## Assumptions

| Assumption                      | Chosen default                                                                                                                                     | Rationale                                                                                                 | Confirmed? |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| Which slice of the backlog item | audit + base components + the two reorder screens + the Bots side list + agent page cards                                                          | coordinator note: focus on what the bot features need; Renato's "sort order" complaint                    | y          |
| Own drag code vs `@dnd-kit`     | own code, rules in `sort.ts`                                                                                                                       | AD-054 shape, no dependency, the behaviours needed are few                                                | y          |
| Reorder contract                | the sibling it lands after (door 1), 409 when that sibling is gone                                                                                 | survives concurrent edits (break H3)                                                                      | y          |
| Side panel                      | `SidePanel` docked beside the content above 820 px, modal sheet from the right at 820 px or less, no swipe gestures; first user: Fields' edit form | the Builder and Canvas need a non-modal panel beside the screen (break H2); swipes stay the menu drawer's | y          |
| Bots side list breakpoint       | side list above 820 px, one scrolling row at 820 px or less (the phone breakpoint of AD-054)                                                       | one breakpoint for "phone" across the panel                                                               | y          |
| Optimistic order                | shown while the request runs, reverted on error                                                                                                    | a drag that snaps back until the api answers feels broken; criterion 4 keeps it honest                    | y          |

**Open questions:** none - all resolved by the product-owner proxy (Answers).

## Side effects

| Item              | Applies? | Where                                                                                                             |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| Audit sentence    | yes      | `stage.update` / `custom_field.update` with `after` (criterion 12)                                                |
| Access            | yes      | existing route checks, new body field (criteria 7, 10)                                                            |
| Realtime          | yes      | stage moves publish as today (criterion 5); field moves as today                                                  |
| Screen or control | yes      | Edit stages, Fields, Bots pages, AI agent page at both sizes; e2e (criterion 16)                                  |
| Copy              | yes      | "Reordenar …", announcements, "Fechar", "Editar campo" (criteria 1, 3, 9, 13)                                     |
| Error texts       | yes      | `order_changed` in `salesErrorText` and the CRM error text (criterion 4)                                          |
| Docs              | yes      | `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, `docs/patterns/web.md`, ui-guidelines, README api notes if any, AD |
| Decisions         | yes      | AD for door 1 and door 2                                                                                          |
| Deploy            | yes      | the `main` run after the merge                                                                                    |
| Migration         | no       | no schema change                                                                                                  |
| Dependency        | no       | none added                                                                                                        |

## Answers

- Q1 scope: "ACCEPT ... Condition: the backlog item must be updated in the same delivery to point at audit.md and list findings 7-14, so the deferred work is not lost." - Assumptions / criterion 15
- Q2 own drag code: "ACCEPT ... Condition: SortableList's API must be generic (rows, a key per row, an onMove(id, after) callback, render-prop rows) so the Builder and Canvas can reuse it without changes." - door 2 / Assumptions
- Q3 contract: "ACCEPT ... Condition: the old `move` field stays working until every caller in the panel uses `after`. Remove it only in a later change." - door 1 / AD-057
- Q4 side panel: "ACCEPT as specified ... (a) If the window crosses 820 px while the panel is open (rotation, resize), the panel switches between docked and sheet without losing what was typed. (b) If the user clicks "Editar" on another field while the panel holds unsaved changes, they are never discarded silently. Either ask first or keep the current form. (c) While docked, the list beside it must stay readable at 1280 px with no horizontal page scroll." - criterion 9 / Must never
- Q5 breakpoint: "ACCEPT ... Conditions: the scrolling row is the only thing that scrolls sideways (never the page), and the active item is scrolled into view" - criterion 11
- Q6 optimistic order: "ACCEPT. Condition: while one move request is running, that list's handles do not start a new drop" - criterion 3 / Must never
- Q7 must never: "ACCEPT the table, with three rows added: 1. Text typed in a side panel is lost without warning [...] 2. Two reorders overlap and the final order differs from what the screen shows [...] 3. Starting a drag on a stage saves a half-typed rename by accident or drops it [...]" - Must never / criteria 1, 3, 9
- Q8 differences: "CONFIRMED" for each of the four rows - AD-057
- Q9 copy: "Movendo <nome>. Use as setas para mover e Espaço ou Enter para soltar. Esc cancela." / "Posição <i> de <n>" / "A lista mudou enquanto você movia o item. Confira a ordem e tente de novo." / "the Card descriptions on the AI agent page must guide the user and never explain the tool's business rules" - criteria 3, 4, 14

## Differences from the source

| Source shows                                | Product shows                                  | Confirmed  |
| ------------------------------------------- | ---------------------------------------------- | ---------- |
| ← and → buttons on each stage               | a drag handle per stage                        | y - AD-057 |
| ↑ and ↓ buttons on each field               | a drag handle per field                        | y - AD-057 |
| the field edit form inline in the table row | the edit form in a side panel                  | y - AD-057 |
| Bots tabs wrapping in rows                  | a side list (wide) / one scrolling row (phone) | y - AD-057 |

## Sources

- Backlog item "Novo layout das telas" (Renato, 2026-12-20) and its Ingest notes - binding - the scope and the complaint about sort buttons
- [audit.md](audit.md) - this feature's visual audit (2026-12-21)
- ![stages desktop](captures/stages-dialog-desktop.png) - binding - the dialog this replaces
- ![stages phone](captures/stages-dialog-phone.png) - binding - the dialog this replaces
- ![bots tabs phone](captures/bots-tabs-phone.png) - binding - the tab block this replaces
- ![bots tabs desktop](captures/bots-tabs-desktop.png) - binding - the tab row this replaces
- Phase-2 design (Builder: "Abre um painel de conversa ao lado da tela"; Canvas: "com o painel de etapa ao lado") - non-binding - what the components must serve later
