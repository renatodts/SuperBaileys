# Screen migration to the new layout

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions" - conditions 1-6 (criterion 21 replaces the Q5 default in the plan, experience doc and prototype; one opening-hours error string "Use o formato 08:00-18:00." and "Editar campos"; ChipsInput separators per field in experience.md; phone contact page and desktop Numbers prototypes before part 2; 390x844 captures of Team › Companies and Admin › Agencies close finding 10 or get compact rows in part 2; S10 numbering) - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** part 1 sent at 336cc84 (review.md); part 2 sent at 6d93e94 (slices S5-S8, review-part2.md); part 3 sent at e2a7501 (slice S9, review-part3.md)
**Fix pass:** part 1 done - F1 "Marcar como lida" is busy while it saves (one PATCH, goes back on failure); F2 a ChipsInput whose focus moves to a button makes its chip in the capture phase of that click, so the reflow no longer swallows "Criar campo"; both in e2e `tests/controls.spec.ts`. Notes not fixed (listed in review.md); part 2 done - F1 a click outside "Mais opções" gives focus back to its button (and the menu skips disabled items); F2, F3 the card title rule is scoped to the contact and number cards, so Team and Admin match their captures again; also the phone contact page puts Atendimento and Etiquetas before Campos, and the phone "Resolver" keeps its tick; part 3 done - F1 focus leaving a picked card puts it back and focus is pulled back only once per move; F2, F3 every position write locks the stage before any deal row; F4 a board load or "Carregar mais" waits for a move in flight; F5 Esc and a refused key drop give focus back to the handle; F6 the position counts the whole stage; F7 e2e for a failed drag across stages and leaving a pick, worker test for the AI tools on top; F8 side-effects note corrected. Notes not fixed (listed in review-part3.md)
**Break the plan:** round 1 - critical: 0 - high: 5 - H1 the AI tools `criar_negocio` / `mover_negocio` (packages/db/src/ai-crm.ts) write deals directly and would skip positions: both now use the same `topPosition` helper (criteria 25, 27, Changes underneath); H2 the Sales link from the chat carries `?companyId=` and the remembered company would override it: the company in the link comes first (criterion 11); H3 the phone chat header dropped "Assumir"/"Reabrir" and "Marcar como lida": the primary action of today stays visible and every other allowed action, the read switch included, goes in the menu (criterion 21); H4 select options may hold commas ("Campinas, SP"): `ChipsInput` takes its separators per field and select options split on line breaks only (criteria 4, 5, 10); H5 Android keyboards send no comma keydown: chips split on the input's value, not on key events (criterion 4); scope gap: help texts and shortcuts reviewed per screen (criterion 39, experience.md); also `/me` companies gain `isDefault` (Surface, criterion 11) and the checkbox grep reads only `.tsx`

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

| Must never                                                                                           | Mechanism                                                                                                                                                                                                                                 | Criterion |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A switch shows "on" when the api refused the change                                                  | save-on-toggle switches render the server value: the checked state comes from props after the api answered; a failure shows the error line and leaves the old value                                                                       | 3         |
| A word typed in a chips field and not yet confirmed is lost on save                                  | `commitDraft` in `packages/ui/src/chips.ts` turns pending text into items on blur and before the form's submit handler reads the value (the field calls it on blur; forms read `items` through the field's `onChange`, already committed) | 7         |
| A page opens on a company the person can no longer see                                               | `pickCompany` (`apps/web/lib/company-choice.ts`) returns only an id from the list it is given; a remembered id not in the list is ignored                                                                                                 | 11        |
| A card move puts a deal into another company's or funnel's stage, or loses or duplicates it          | `moveDeal` in `packages/db/src/deals.ts`: target stage via `stageIn(tx, pipelineId, ...)`, `after` must be a deal of that target stage (409 `order_changed`), one row updated under the deal and stage locks, RLS                         | 30, 31    |
| A reorder hides a real change of a deal from its activity                                            | a reorder inside a stage writes no audit row; a stage change keeps its `deal.move` row exactly as today                                                                                                                                   | 29        |
| A finger drag on a Sales card scrolls the board instead of moving the card, or a scroll moves a card | only the card's handle starts a drag (`touch-action: none` on the handle only); the rest of the card and the board scroll as today                                                                                                        | 34        |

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

| Front       | What changes                                                                                                                                                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | the order of deals in a stage meant "last change first", now means "manual position, new deals first" - read by `getBoard`, `listDeals` (stage pages), the board screen                                                                                                                                                   |
| stored data | migration backfills `position` per stage from today's order (`updated_at desc, id desc` -> 0, 1, 2, ...), so no board changes order on the day it ships                                                                                                                                                                   |
| shared code | `packages/db/src/ai-crm.ts` `criar_negocio` and `mover_negocio` insert and move deals directly: both set the position with `topPosition` (criteria 25, 27)                                                                                                                                                                |
| shared code | `/me` (`apps/api/src/routes.ts`) companies gain `isDefault` (additive); readers: `apps/web/lib/types.ts` `Me`, the company pickers (criterion 11)                                                                                                                                                                         |
| shared code | `listDeals` ordering for a contact (`contactId`) stays "open first, then newest change" (the chat deals dialog, contact page) - criterion 32; `createDeal` sets the top position; `updateDeal` gains `after`                                                                                                              |
| shared code | `BotSwitch`, `AiAutofillSwitch`, `ConversationBot`, `AutofillToggle`, `TagEditor`, `FieldsAdmin`, `parseKeywords` (lib/bots.ts and lib/groups.ts), `parseFields`, `parseRanges` callers: each moves to `Switch` / `ChipsInput`; the parse rules stay and are reused by the chips validators                               |
| shared code | every `useState(companies[0]?.id ?? '')` company picker (bots list, AI agents, skills, knowledge, MCPs, reports, transcription, contacts fields, tags, import, numbers) and Sales' `initialCompany(companies, wantedCompany)` (link first, chat's `funnelHref`, "Limpar"): each uses `useCompanyChoice` - criteria 11, 12 |

## Surface

| Route              | In                                                                   | Out                                     | Status                                                                                                                                  | Who                                                      |
| ------------------ | -------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `GET /me`          | -                                                                    | each of `companies[]` gains `isDefault` | `200`, `401` as today                                                                                                                   | any signed-in user                                       |
| `PATCH /deals/:id` | adds optional `after` (deal uuid or `null`), alone or with `stageId` | the deal, as today                      | `200`; `409 order_changed` when `after` is not a deal of the target stage; `400` when `after` is the deal itself; `401`, `404` as today | any member of the deal's company (as a stage move today) |

## Landing

| One-way door                   | Literal shape                                                                                                                                                                                                                                               | Alternative rejected                                                                                                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. deal order column           | `deals.position double precision not null default 0`; new deal = (lowest position of its stage) - 1; a move = midpoint of the two neighbours; when the gap falls under 1e-9 the stage is renumbered 0..n-1 in its current order inside the same transaction | integer positions renumbered on every move (AD-057 for stages): a stage can hold thousands of deals, so every move would rewrite them all under a lock; a linked list (`prev_id`): a single broken link loses the order |
| 2. three new shared components | `Switch`, `ChipsInput` (`items: {id?: string; label: string}[]`), `Menu` in `@superbaileys/ui` with rules in `chips.ts`; every on/off control and every typed list in the panel uses them (AD-062)                                                          | per-screen markup: the 25 checkboxes and five comma inputs are exactly the drift this item exists to remove                                                                                                             |

- Nothing else in this change is hard to reverse

## Side effects

| Item              | Applies? | Where                                                                                           |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------- |
| Audit sentence    | no       | no new action; `deal.move` unchanged (criterion 29)                                             |
| Tenant isolation  | yes      | `deals.position` on a tenant table: no new policy; RLS test stays green                         |
| Access            | yes      | `after` of another company's deal answers 409 like a missing sibling; api test (criterion 31)   |
| Error texts       | no       | `order_changed` already has a Portuguese line (AD-057); checked in S8                           |
| Realtime          | yes      | a reorder publishes kind `deal` like a move (criterion 33)                                      |
| Migration         | yes      | additive column with default and backfill; the old release ignores it                           |
| Screen or control | yes      | every slice; e2e at both sizes                                                                  |
| Copy              | yes      | only the strings of `experience.md` and the existing ones                                       |
| Dependency        | no       | none added                                                                                      |
| Contact data      | no       | no new contact data                                                                             |
| Docs              | yes      | ui-guidelines Components, packages/ui AGENTS.md, README Sales, STATE/decisions (AD-062, AD-064) |
| Decisions         | yes      | AD-062 (switch, chips, menu, company memory), AD-064 (deal order)                               |
| Deploy            | yes      | after each merge                                                                                |

**Side effects check (part 1, S1-S4 and the S10 rows for AD-062):** Tenant isolation - `GET /me` reads `is_default` inside `withTenant`, no new table; Access - no new route; Screen or control - every converted screen e2e green at both sizes (104 passed), screenshots checked; Copy - "Marque" became "Ligue" on Skills and MCPs (switches), new strings from `experience.md` only; Docs and Decisions - AD-062 written; Deploy - after the merge. Migration, Realtime, Audit: none in part 1.

**Docs check (part 1):** re-read `.specs/ui-guidelines.md` Components (items 6-9 added), `packages/ui/AGENTS.md` (Switch, ChipsInput, Menu, chips tests), `docs/decisions.md` and `.specs/STATE.md` (AD-062), `apps/web/AGENTS.md` and README (no checkbox or company picker rule to change).

**Side effects check (part 2, S5-S8):** Tenant isolation and Access - no api change; Screen or control - contact page, Numbers, Contacts › Fields and Tags, Sales filters and the phone chat header, e2e green at both sizes (117 passed, phone header actions through `chatAction` in `e2e/fixtures.ts`), screenshots checked; Copy - "Pedidos na última hora: n de m" without the button cap, the card line "Histórico: <state> · <n conversas>", "Filtros · n", "Mais opções", "Novo número", "Novo campo", "Nova etiqueta" from `experience.md`; Realtime, Migration, Audit: none.

**Docs check (part 2):** re-read `.specs/ui-guidelines.md` Components (item 10 added: create in a dialog, cards, phone header menu and filters panel), `docs/self-hosting.md` history paragraph (the Numbers card line and "Detalhes"), `docs/architecture.md` (still true), `e2e/AGENTS.md` (spec list).

**Side effects check (part 3, S9):** Tenant isolation - the sibling and stage reads run inside `withTenant`, another company's deal answers 409 like a missing one (api test); Access - `PATCH /deals/:id` keeps its sales permission check; Migration - 0040 adds `deals.position`, a backfill that rewrites every deal row once to keep today's order, and a plain `CREATE INDEX` that blocks writes to `deals` while it builds (seconds at today's sizes, during the deploy's migration step); Realtime - a same-stage move publishes `deal`, the board defers its refetch while a card is held; Audit - `deal.move` only on a stage change; Screen - Sales board with handles, e2e `board.spec.ts` at both sizes (mouse, finger, keys, refused move); Copy - "Mover <título>", the pick and move announcements, "Movimento cancelado.", the two error strings from `experience.md`; Deploy - after the merge.

**Docs check (part 3):** `.specs/ui-guidelines.md` Components item 11 (board drag), `docs/decisions.md` and `.specs/STATE.md` (AD-064; AD-063 was taken by 49-flow-canvas), README and `docs/user-guide.md` Sales (cards ordered by hand), `docs/architecture.md` (data model unchanged in shape), `e2e/AGENTS.md` (spec list).

## Criteria

### S1: switches everywhere (P1, part 1)

Every on/off option is a switch.

**Acceptance Criteria**

1. The panel SHALL render every on/off option with `Switch` from `@superbaileys/ui`
   (`<input type="checkbox" role="switch">` styled as a track and knob, label beside it, optional
   one-line description under the label); no `type="checkbox"` SHALL remain in the `.tsx` files
   of `apps/web/app` (a unit test greps them)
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

4. WHEN a `ChipsInput` box holds a separator THEN the text SHALL become a chip and the box clear
   - also on Enter or Tab with text; Tab with an empty box moves focus as usual
   - separators are read from the input's value, not key events (Android keyboards send none)
   - separators are set per field: comma and line break by default, line break only for a
     select field's options
5. WHEN a person pastes text holding the field's separators THEN each piece SHALL become a chip
   - "a, b,, c" -> a, b, c; "A" when "a" exists -> not added (case-insensitive, trimmed, inner
     spaces collapsed); "Campinas, SP" in select options (line break only) -> one chip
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

11. WHEN a page with a company picker opens THEN it SHALL select, in order: the company named in
    the page's link (`?companyId=`, as the chat's "Ver no funil" sends) if it is in the list; else
    the company the person last picked on any such page if in the list; else the agency's default
    company (`isDefault`, AD-060, now on `/me` companies) if in the list; else the first
    - remembered "Romantize", list [Outra, Romantize] -> Romantize; link X and remembered Y ->
      X; remembered id not in list, default "Romantize" -> Romantize; nothing remembered, no
      default -> first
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
    contact, today's primary action ("Assumir" or "Reabrir" when allowed, else "Resolver") and a
    "Mais opções" `Menu` holding every other allowed action in today's order (Negócios, Contato,
    Transferir, Devolver, Resolver when not primary) and "Marcar como lida" as a switch item
    (`menuitemcheckbox`); nothing the header offers today SHALL be missing; above 820 px it SHALL
    stay as today
22. WHEN a person opens a `Menu` THEN focus SHALL go to its first item, ↑/↓ SHALL move, Enter
    SHALL run the item and close, Esc or a click outside SHALL close and return focus to the button

### S9: manual Sales card order (P1, part 3)

23. WHEN the migration runs THEN every deal SHALL get a position that keeps today's order of its
    stage (`updated_at desc, id desc`)
24. The board and the stage pages of `GET /deals?stageId=` SHALL order deals by `position`, then
    `id`, for every status filter
25. WHEN a deal is created, by a person or by the AI tool `criar_negocio`, THEN it SHALL go to
    the top of its stage (one helper, `topPosition`, in `packages/db/src/deals.ts`)
26. WHEN `PATCH /deals/:id {after}` arrives THEN the deal SHALL sit right after `after` in its
    stage (`null` = first) and nothing else of the deal SHALL change (`updated_at` included)
27. WHEN `PATCH /deals/:id {stageId, after}` arrives THEN the deal SHALL move to that stage at that
    place; `{stageId}` alone, and the AI tool `mover_negocio`, SHALL put it on top of the new
    stage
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

### S10: guideline, copy and docs (P2, all parts)

38. `.specs/ui-guidelines.md` Components SHALL list `Switch`, `ChipsInput` and `Menu` with when to
    use each, and the remembered company rule; `packages/ui/AGENTS.md` SHALL list the components
    and `chips.ts`; README Sales SHALL say cards can be ordered by hand
39. Every help line, empty state and tooltip on the screens this plan touches SHALL follow the
    ui-guidelines Copy rule, and the review of texts and shortcuts per screen SHALL be recorded in
    `experience.md` ("Help texts and shortcuts"); no shortcut SHALL be added or changed

## Out of scope

| Excluded                                                             | Why                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Team › Companies, People, Invitations, Admin › Agencies layout       | rebuilt with cards, `Modal` and `SidePanel` by 45-default-org (PR #32, AD-060); they only get switches; the 390x844 captures `evidence/team-companies-phone-before.png` and `evidence/admin-agencies-phone-before.png` (2026-12-21, `9587f88`) show compact cards, which closes finding 10 for them (PO condition 5) |
| Profile layout                                                       | already two short cards; the audit's finding 11 for Profile does not hold since 45-default-org                                                                                                                                                                                                                       |
| Several funnels per company, deal custom fields, expected close date | other Sales v2 items, still in the backlog                                                                                                                                                                                                                                                                           |
| Remembering the company on the server                                | a convenience per browser is enough; no new table for it (criterion 12)                                                                                                                                                                                                                                              |
| Inbox list, deal page, Bots reports layout                           | the review found nothing to change there beyond switches and the remembered company                                                                                                                                                                                                                                  |

## Assumptions

| Assumption                           | Chosen default                                                                                                                                                      | Rationale                                                                                        | Confirmed? |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------- |
| Q1 which checkboxes become switches  | all of them, picks from a list included (tools, numbers linked to a flow, group participants)                                                                       | one control for on/off makes the panel consistent and the grep test simple                       | y          |
| Q2 where the company is remembered   | one choice per user in the browser, shared by every page with a picker                                                                                              | the person usually works in one company at a time; server storage adds a table for a convenience | y          |
| Q3 audit of a reorder inside a stage | no audit row; stage change keeps `deal.move`                                                                                                                        | a reorder is not a change of the deal; rows would flood the deal's activity                      | y          |
| Q4 where a new deal lands            | top of its stage                                                                                                                                                    | matches today's "newest first" feel and the board's first visible slot                           | y          |
| Q5 phone chat header                 | today's primary action stays visible ("Assumir"/"Reabrir" when allowed, else "Resolver"); every other action and "Marcar como lida" in "Mais opções" (criterion 21) | PO proxy: taking an unassigned conversation is the main inbox action                             | y          |
| Q6 restricted chips for tags         | contact tags and AI agent tags/fields pick only existing items; creating a tag stays on Contacts › Tags                                                             | creating tags from a contact page is a new capability not asked                                  | y          |
| Q7 three pull requests               | part 1 (S1-S4, S10 part), part 2 (S5-S8), part 3 (S9), each merged before the next starts                                                                           | smaller reviews; each part ships value alone                                                     | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 which checkboxes become switches: "Accept the default. Every on/off control becomes a switch, list picks included." - criterion 1
- Q2 where the company is remembered: "Accept the default. One choice per user, kept in the browser and shared by every page with a picker. [...] The link's `?companyId=` still comes first (criterion 11)." - criteria 11, 12
- Q3 audit of a reorder: "Accept the default. A reorder inside a stage writes no audit row; a stage change keeps `deal.move`." - criterion 29
- Q4 where a new deal lands: "Accept the default. A new deal goes to the top of its stage, for people and for `criar_negocio`." - criterion 25
- Q5 phone chat header: "Different decision. Use criterion 21 as written [...] the header shows today's primary action: "Assumir" or "Reabrir" when allowed, otherwise "Resolver". "Mais opções" holds every other allowed action in today's order, plus "Marcar como lida" as a switch item." - criterion 21
- Q6 restricted chips: "Accept the default. Contact tags and AI agent tags/fields only pick existing items; tags are still created on Contacts › Tags." - criterion 10
- Q7 three pull requests: "Accept the default. Three PRs, each merged before the next starts." - Assumptions

## Differences from the source

None - the product matches the source (no binding capture: the audit screenshots are evidence,
the prototypes in `experience.md` are proposals approved with this plan)

## Sources

- Backlog item "Novo layout das telas" (`xr5eair2j20e25ajspim`) - binding - scope
- `.specs/features/41-base-components/audit.md` findings 7-14 - binding - problems per screen
- `experience.md` and https://claude.ai/artifact/J6aoeTC1roE2CgKzZmsTfU - proposal - layout per
  screen, approved with this plan
- ![Team › Companies at 390x844, before](evidence/team-companies-phone-before.png) - evidence - closes finding 10 for Team › Companies
- ![Admin › Agencies at 390x844, before](evidence/admin-agencies-phone-before.png) - evidence - closes finding 10 for Admin › Agencies
