# Screen migration to the new layout

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** pending

## Problem

The panel's screens were built one feature at a time, before the base components of
41-base-components (AD-057) existed. The visual audit of 2026-12-21
(`.specs/features/41-base-components/audit.md`, findings 7-14) and a fresh pass over every screen
at 1280x800 and 390x844 (2026-12-21, on `9587f88`) show what a person pays for that today:

- Pages that pick a company (Contacts › Tags and Fields, Sales, Numbers, every Bots tab) open on
  the first company in alphabetical order, often an empty one, so the page says "nothing yet"
  while the person's own company has data (finding 7; reproduced: Sales and every Bots tab open on
  "Outra Empresa" for the e2e master).
- The contact page stacks bare headings on the page background (finding 8); a number's row on
  Numbers is ~120 px tall because its history column holds a heading, a badge, three lines of
  counters and two buttons, and on a phone one number takes the whole screen (findings 9, 10);
  the "add" forms of Numbers and Contacts › Fields sit above the list the person came to see
  (finding 11); on a phone the Sales filters take half the screen before the first column
  (finding 12); the Transcription tab shows a disabled form with a visible "Salvar" when there is
  no AI connection (finding 13); on a phone the conversation header wraps five actions into two
  rows above the messages (finding 14).
- On/off options are bare browser checkboxes (25 of them across inbox, contacts, sales, bots,
  groups, admin), and lists are typed as text separated by commas or lines (hand-off keywords,
  group keywords, AI route fields, opening hours per weekday, a select field's options), so a
  typo or a stray comma silently changes the list.
- Sales cards follow the last change time: nobody can put the most important deal of a stage on
  top, and a card jumps to the top whenever anyone edits it.

Evidence: Renato's backlog item "Novo layout das telas" (dashboard Backlog, id
`xr5eair2j20e25ajspim`): computer-vision review of the visual experience, sort-order components
(drag and drop), cards that are a pile of texts and sections, more sidebars, drawers and modals;
its ingest notes add the screen-by-screen review of every tab, button, input and help text, a
consolidated experience document with prototypes before approval, the phone review, switches in
place of checkboxes (registered in `packages/ui` and the UI guideline), a chips component for list
inputs instead of comma-separated text that optionally holds database ids, and the manual order of
Sales cards (Sales v2 item in `.specs/STATE.md`). The experience document with HTML prototypes is
`experience.md` beside this plan (published for Renato at
https://claude.ai/artifact/J6aoeTC1roE2CgKzZmsTfU).

When this ships, every screen opens on the company the person last worked in, groups its content
in cards, opens create forms in a dialog, uses switches for on/off and chips for lists, fits the
conversation header and the Sales filters on one row on a phone, and lets anyone put a Sales card
at any position of any stage, saved for everyone.

## Must never

| Must never                                                                                | Mechanism                                                                                                                                                                                                                                | Criterion |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A switch shows "on" when the api refused the change                                       | save-on-toggle switches render the server value: the checked state comes from props after the api answered; a failure shows the error line and leaves the old value                                                                    | 3         |
| A word typed in a chips field and not yet confirmed is lost on save                       | `commitDraft` in `packages/ui/src/chips.ts` turns pending text into items on blur and before the form's submit handler reads the value (the field calls it on blur; forms read `items` through the field's `onChange`, already committed) | 7         |
| A page opens on a company the person can no longer see                                    | `pickCompany` (`apps/web/lib/company-choice.ts`) returns only an id from the list it is given; a remembered id not in the list is ignored                                                                                                | 11        |
| A card move puts a deal into another company's or funnel's stage, or loses or duplicates it | `moveDeal` in `packages/db/src/deals.ts`: target stage via `stageIn(tx, pipelineId, ...)`, `after` must be a deal of that target stage (409 `order_changed`), one row updated under the deal and stage locks, RLS                       | 30, 31    |
| A reorder hides a real change of a deal from its activity                                  | a reorder inside a stage writes no audit row; a stage change keeps its `deal.move` row exactly as today                                                                                                                                   | 29        |
| A finger drag on a Sales card scrolls the board instead of moving the card, or a scroll moves a card | only the card's handle starts a drag (`touch-action: none` on the handle only); the rest of the card and the board scroll as today                                                                                     | 34        |

## External behavior

None - no third party is touched: the screens call this repository's api only; `localStorage` is
the browser's own storage, used for a convenience that falls back to the default when it throws
or is empty (criterion 11).

## Shape

Reuses the 41-base-components components (`Modal`, `SidePanel`, `Card`, `SortableList` rules in
`sort.ts`) and the AD-057 reorder contract; adds three components to `@superbaileys/ui` in the
AD-054 shape (`Switch`, `ChipsInput`, `Menu`). Rules that change an outcome run where tests
reach: chip parsing, dedupe and validation in `packages/ui/src/chips.ts`, the company choice in
`apps/web/lib/company-choice.ts`, the board drop target in `packages/ui/src/sort.ts`
(`boardDrop`), and deal positions in `packages/db/src/deals.ts` (`positionBetween`, `moveDeal`,
board and list ordering).

Card move (part 3):

1. a person drops a card (pointer, finger or keys) -> `apps/web/app/sales/board.tsx` (exists) -
   computes `{stageId, after}` with `boardDrop` (new, in `packages/ui/src/sort.ts`), moves the card
   on screen, sends `PATCH /deals/:id {stageId?, after}`
2. `apps/api/src/sales-routes.ts` (exists) - validates the body, calls `updateDeal`
3. `packages/db/src/deals.ts` (exists) - locks the deal and the target stage, checks `after`,
   sets `deals.position` (door 1) between `after` and the next deal of that stage, writes
   `deal.move` only when the stage changed, publishes realtime kind `deal` after the commit
4. out: `200` with the deal; other boards refetch on kind `deal` and order by `position`

```mermaid
sequenceDiagram
    participant B as board.tsx
    participant R as sales-routes.ts
    participant D as deals.ts
    B->>R: 1. PATCH /deals/:id {stageId, after}
    R->>D: 2. updateDeal(patch)
    D->>D: 3. lock deal + stage, check after, set position
    D-->>B: 4. 200 deal; realtime kind deal to other boards
```

**The data.**

```mermaid
erDiagram
    PIPELINES ||--o{ STAGES : has
    STAGES ||--o{ DEALS : holds
    DEALS }o--|| CONTACTS : about
```

New: `deals.position` (double precision, not null) and the index `deals_order_idx` on
`(stage_id, status, position)`. One-way constraints: none beyond the column (door 1).

States: none - a deal's status transitions are unchanged; position is an order key, not a state.

**Changes underneath**

| Front            | What changes                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| domain           | the order of deals in a stage meant "last change first", now means "manual position, new deals first" - read by `getBoard`, `listDeals` (stage pages), the board screen                                                                                          |
| stored data      | migration backfills `position` per stage from today's order (`updated_at desc, id desc` -> 0, 1, 2, ...), so no board changes order on the day it ships                                                                                                           |
| shared code      | `listDeals` ordering for a contact (`contactId`) stays "open first, then newest change" (the chat deals dialog, contact page) - criterion 32; `createDeal` sets the top position; `updateDeal` gains `after`                                                     |
| shared code      | `BotSwitch`, `AiAutofillSwitch`, `ConversationBot`, `AutofillToggle`, `TagEditor`, `FieldsAdmin`, `parseKeywords` (lib/bots.ts and lib/groups.ts), `parseFields`, `parseRanges` callers: each moves to `Switch` / `ChipsInput`; the parse rules stay and are reused by the chips validators |
| shared code      | every `useState(companies[0]?.id ?? '')` company picker (bots list, AI agents, skills, knowledge, MCPs, reports, transcription, contacts fields, tags, import, sales board, numbers): each uses `useCompanyChoice` - criterion 12                                |

## Surface

| Route                  | In                                                                    | Out                       | Status                                                                                                     | Who                                                                     |
| ---------------------- | --------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `PATCH /deals/:id`     | adds optional `after` (deal uuid or `null`), alone or with `stageId` | the deal, as today        | `200`; `409 order_changed` when `after` is not a deal of the target stage; `400` when `after` is the deal itself; `401`, `404` as today | any member of the deal's company (as a stage move today)                |

## Landing

| One-way door                    | Literal shape                                                                                                                                                                                                                 | Alternative rejected                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. deal order column            | `deals.position double precision not null default 0`; new deal = (lowest position of its stage) - 1; a move = midpoint of the two neighbours; when the gap falls under 1e-9 the stage is renumbered 0..n-1 in its current order inside the same transaction | integer positions renumbered on every move (AD-057 for stages): a stage can hold thousands of deals, so every move would rewrite them all under a lock; a linked list (`prev_id`): a single broken link loses the order |
| 2. three new shared components  | `Switch`, `ChipsInput` (`items: {id?: string; label: string}[]`), `Menu` in `@superbaileys/ui` with rules in `chips.ts`; every on/off control and every typed list in the panel uses them (AD-062)                         | per-screen markup: the 25 checkboxes and five comma inputs are exactly the drift this item exists to remove                                                                                                          |

- Nothing else in this change is hard to reverse

## Side effects

| Item              | Applies? | Where                                                                                     |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| Audit sentence    | no       | no new action; `deal.move` unchanged (criterion 29)                                       |
| Tenant isolation  | yes      | `deals.position` on a tenant table: no new policy; RLS test stays green                   |
| Access            | yes      | `after` of another company's deal answers 409 like a missing sibling; api test (criterion 31) |
| Error texts       | no       | `order_changed` already has a Portuguese line (AD-057); checked in S8                     |
| Realtime          | yes      | a reorder publishes kind `deal` like a move (criterion 33)                                |
| Migration         | yes      | additive column with default and backfill; the old release ignores it                      |
| Screen or control | yes      | every slice; e2e at both sizes                                                            |
| Copy              | yes      | only the strings of `experience.md` and the existing ones                                 |
| Dependency        | no       | none added                                                                                |
| Contact data      | no       | no new contact data                                                                       |
| Docs              | yes      | ui-guidelines Components, packages/ui AGENTS.md, README Sales, STATE/decisions (AD-062, AD-063) |
| Decisions         | yes      | AD-062 (switch, chips, menu, company memory), AD-063 (deal order)                         |
| Deploy            | yes      | after each merge                                                                          |

## Criteria

### S1: switches everywhere (P1, part 1)

Every on/off option is a switch.

**Acceptance Criteria**

1. The panel SHALL render every on/off option with `Switch` from `@superbaileys/ui`
   (`<input type="checkbox" role="switch">` styled as a track and knob, label beside it, optional
   one-line description under the label); no `type="checkbox"` SHALL remain in `apps/web/app`
   outside `Switch` (a unit test greps the folder)
   - the 25 places listed in `experience.md` "Screen by screen" -> switches
2. WHEN a person clicks a switch, presses Space on it, or taps it THEN it SHALL flip, and its
   accessible state SHALL be `aria-checked` true or false
3. IF the api refuses a switch that saves on toggle THEN the switch SHALL show the value before
   the click and the error line beside it, and while the request runs it SHALL be `aria-busy`
   and ignore a second toggle ("Não usar bot", "IA não altera este contato", "Bot nesta
   conversa", "Preenchimento automático pela IA", "Ativo", "Mostrar para a agência", Conexões de
   IA default tools, "Marcar como lida")

### S2: chips for lists (P1, part 1)

Typed lists become chips; picked lists keep database ids.

**Acceptance Criteria**

4. WHEN a person presses Enter, Tab (with text) or a comma in a `ChipsInput` THEN the text SHALL
   become a chip and the box SHALL clear; Tab with an empty box SHALL move focus as usual
5. WHEN a person pastes text holding commas or line breaks THEN each piece SHALL become a chip
   - "a, b,, c" -> a, b, c; "A" when "a" exists -> not added (case-insensitive, trimmed, inner
     spaces collapsed)
6. WHEN the box is empty and the person presses Backspace THEN the last chip SHALL be removed;
   each chip SHALL have a remove button named "Remover <label>"
7. WHEN the field loses focus with text in the box THEN that text SHALL become a chip before any
   save reads the list
8. IF a validator refuses a piece THEN the chip SHALL be marked invalid with the field's error
   line under it and the form's save SHALL stay refused with that line
   - opening hours "13h às 18h" -> invalid, "Use o formato 08:00-18:00."; "08:00-12:00" -> valid
9. WHERE a `ChipsInput` has `suggestions` (`{id, label}`) THEN typing SHALL filter them, ↑/↓ and
   Enter SHALL pick one, and the chip SHALL carry its `id`; WHERE it is `restricted` THEN text that
   matches no suggestion SHALL not become a chip
10. The panel SHALL use `ChipsInput` for: flow hand-off keywords, group bot keywords, AI route
    fields, opening hours per weekday, a select field's options (create and edit), a contact's
    tags (restricted, ids; add and remove save on the change as today), and an AI agent's CRM tags
    and fields (restricted, ids); the stored values and api bodies SHALL not change

### S3: the company is remembered (P1, part 1)

**Acceptance Criteria**

11. WHEN a page with a company picker opens THEN it SHALL select, in order: the company the person
    last picked on any such page if it is in the page's list; else the agency's default company
    (`isDefault`, AD-060) if in the list; else the first of the list
    - remembered "Romantize", list [Outra, Romantize] -> Romantize; remembered id not in list,
      default "Romantize" -> Romantize; nothing remembered, no default -> first
12. WHEN a person changes the company on a page with a picker THEN the page SHALL remember it
    per user id in the browser (Contacts › Tags, Fields, Import, Sales, Numbers' add dialog, every
    Bots tab)
    (`localStorage` key `sb:company:<userId>`); IF storage throws THEN the page SHALL fall back to
    criterion 11 without an error

### S4: transcription without a connection (P2, part 1)

13. WHILE the company's agency has no AI connection THEN the Transcription card SHALL show only an
    empty state ("Nenhuma conexão de IA ainda." and, for masters, the link "Adicionar conexão" to
    Bots › Conexões de IA; for others "Peça a um master para criar uma conexão de IA.") and no form
    or "Salvar"

### S5: contact page in cards (P1, part 2)

14. WHEN a person opens a contact THEN the page SHALL show the `Card`s "Atendimento" (the two
    switches), "Etiquetas" (chips), "Campos" (with "Editar campos" in the card header), "Negócios"
    ("Novo negócio" in the card header), "Conversas" and "Atividade", and "Excluir contato" last;
    above 820 px "Atendimento", "Etiquetas" and "Negócios" SHALL sit in a column beside "Campos";
    at 820 px or less one column

### S6: numbers in cards (P1, part 2)

15. WHEN a person opens Numbers THEN each number SHALL be a `Card` with its nickname and status
    badge in the header, a facts row (Empresa, Telefone, Bot, Última atividade) and its actions;
    the history SHALL be one line ("Histórico: <state> · <n conversas>") with a "Detalhes" button
16. WHEN a person uses "Detalhes" THEN a `Modal` titled "Sincronização do histórico" SHALL show
    the counters and "Sincronizar histórico recente" as today's block does, and focus SHALL return
    to "Detalhes" on close
17. WHEN a person with the right uses "Novo número" THEN a `Modal` SHALL ask Empresa (remembered,
    criterion 11) and Apelido do número and add it with "Adicionar número"; the page SHALL no
    longer show the add form above the list; IF the api refuses THEN the dialog SHALL stay open
    with the error

### S7: create in a dialog on Contacts (P2, part 2)

18. WHEN an admin uses "Novo campo" on Contacts › Fields THEN a `Modal` SHALL ask the name, the
    type and, for a select, the options (chips) and create it with "Criar campo"; the form above
    the list SHALL be gone; editing stays in the side panel
19. WHEN an admin uses "Nova etiqueta" on Contacts › Tags THEN a `Modal` SHALL ask the name and
    colour and create it; the inline form above the list SHALL be gone

### S8: Sales filters and chat header on a phone (P1, part 2)

20. WHILE the window is 820 px wide or less THEN Sales SHALL show the search box and one button
    "Filtros" (with " · <n>" when n filters differ from the default) on one row; WHEN tapped THEN
    a `SidePanel` SHALL hold Empresa, the status buttons and the "Meus negócios" switch, and each
    change SHALL apply at once; above 820 px the filter row SHALL stay as today with the switch
21. WHILE the window is 820 px wide or less THEN the conversation header SHALL show back, the
    contact, "Resolver" when allowed and a "Mais opções" `Menu` holding the other allowed actions
    (Negócios, Contato, Transferir, Devolver) in that order; above 820 px it SHALL stay as today
22. WHEN a person opens a `Menu` THEN focus SHALL go to its first item, ↑/↓ SHALL move, Enter
    SHALL run the item and close, Esc or a click outside SHALL close and return focus to the button

### S9: manual Sales card order (P1, part 3)

23. WHEN the migration runs THEN every deal SHALL get a position that keeps today's order of its
    stage (`updated_at desc, id desc`)
24. The board and the stage pages of `GET /deals?stageId=` SHALL order deals by `position`, then
    `id`, for every status filter
25. WHEN a deal is created THEN it SHALL go to the top of its stage
26. WHEN `PATCH /deals/:id {after}` arrives THEN the deal SHALL sit right after `after` in its
    stage (`null` = first) and nothing else of the deal SHALL change (`updated_at` included)
27. WHEN `PATCH /deals/:id {stageId, after}` arrives THEN the deal SHALL move to that stage at that
    place; `{stageId}` alone SHALL put it on top of the new stage
28. WHEN the gap between the two neighbours is under 1e-9 THEN the stage SHALL be renumbered in
    its current order in the same transaction and the move SHALL still land where asked
29. A move inside one stage SHALL write no audit row; a stage change SHALL write `deal.move` as today
30. IF `after` is not a deal of the target stage (deleted, moved, another stage) THEN the api SHALL
    answer 409 `order_changed` and change nothing; IF `after` is the deal itself THEN 400
31. IF `after` is a deal of another company THEN the api SHALL answer 409 `order_changed`
    (indistinguishable from a missing sibling)
32. `GET /deals?contactId=` SHALL keep its order (open first, then newest change)
33. WHEN a deal moves THEN the api SHALL publish realtime kind `deal` after the commit, and another
    person's open board SHALL show the new order after its refetch
34. WHEN a person drags a card by its handle (mouse or finger) THEN a placeholder SHALL show where
    it lands in any column, and on drop the card SHALL stay there while the api answers; IF the
    api refuses THEN the card SHALL go back with "Não foi possível mover o negócio." (409
    `order_changed`: "A ordem mudou. Tente de novo." and the board refetches)
35. WHEN a person focuses a card's handle and presses Space or Enter THEN the card SHALL be picked;
    ↑/↓ SHALL move it in its column, ←/→ to the same index of the previous or next column (clamped),
    Space or Enter SHALL drop (one PATCH), Esc SHALL put it back; a live region SHALL announce
    "Movendo <título>. Etapa <etapa>, posição i de n." without gendered words
36. WHEN a drag nears the board's left or right edge THEN the board SHALL scroll sideways, and the
    column's list SHALL scroll near its top and bottom edges (48 px, `autoScrollStep`)
37. The board drag SHALL work at 1280x800 and 390x844 (e2e: mouse, finger via CDP, keyboard)

### S10: guideline and docs (P2, all parts)

38. `.specs/ui-guidelines.md` Components SHALL list `Switch`, `ChipsInput` and `Menu` with when to
    use each, and the remembered company rule; `packages/ui/AGENTS.md` SHALL list the components
    and `chips.ts`; README Sales SHALL say cards can be ordered by hand

## Out of scope

| Excluded                                                     | Why                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Team › Companies, People, Invitations, Admin › Agencies layout | rebuilt with cards, `Modal` and `SidePanel` by 45-default-org (PR #32, AD-060); they only get switches |
| Profile layout                                               | already two short cards; the audit's finding 11 for Profile does not hold since 45-default-org          |
| Several funnels per company, deal custom fields, expected close date | other Sales v2 items, still in the backlog                                                      |
| Remembering the company on the server                        | a convenience per browser is enough; no new table for it (criterion 12)                                 |
| Inbox list, deal page, Bots reports layout                   | the review found nothing to change there beyond switches and the remembered company                     |

## Assumptions

| Assumption                                    | Chosen default                                                                                                                             | Rationale                                                                                       | Confirmed? |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------- |
| Q1 which checkboxes become switches           | all of them, picks from a list included (tools, numbers linked to a flow, group participants)                                               | one control for on/off makes the panel consistent and the grep test simple                     | n          |
| Q2 where the company is remembered            | one choice per user in the browser, shared by every page with a picker                                                                      | the person usually works in one company at a time; server storage adds a table for a convenience | n          |
| Q3 audit of a reorder inside a stage          | no audit row; stage change keeps `deal.move`                                                                                               | a reorder is not a change of the deal; rows would flood the deal's activity                    | n          |
| Q4 where a new deal lands                     | top of its stage                                                                                                                            | matches today's "newest first" feel and the board's first visible slot                         | n          |
| Q5 phone chat header                          | "Resolver" stays visible, the rest in "Mais opções"                                                                                         | resolving is the most frequent end action; the others are occasional                           | n          |
| Q6 restricted chips for tags                  | contact tags and AI agent tags/fields pick only existing items; creating a tag stays on Contacts › Tags                                    | creating tags from a contact page is a new capability not asked                                 | n          |
| Q7 three pull requests                        | part 1 (S1-S4, S10 part), part 2 (S5-S8), part 3 (S9), each merged before the next starts                                                  | smaller reviews; each part ships value alone                                                    | n          |

**Open questions:** Q1-Q7 (product-owner proxy).

## Answers

none - no question was asked yet

## Differences from the source

None - the product matches the source (no binding capture: the audit screenshots are evidence,
the prototypes in `experience.md` are proposals approved with this plan)

## Sources

- Backlog item "Novo layout das telas" (`xr5eair2j20e25ajspim`) - binding - scope
- `.specs/features/41-base-components/audit.md` findings 7-14 - binding - problems per screen
- `experience.md` and https://claude.ai/artifact/J6aoeTC1roE2CgKzZmsTfU - proposal - layout per
  screen, approved with this plan
