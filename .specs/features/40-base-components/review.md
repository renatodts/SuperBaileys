verified_sha: e82e73dde7066de49291b9a7d1bd43a22b23a24f
fix_pass_sha: 4a02d9c3d80906884d0d4e69619035dbbabe0700

# Review of 40-base-components

Scope: `git diff origin/main...HEAD` (every commit after da5777c except what the merge 629767d brought from main); nothing uncommitted at the start.

How it was checked:

- Read the request, Renato's backlog text, his 2026-12-21 reply and each `## Answers` reply (Q1-Q9) against the diff and the running app.
- Read `packages/db/src/order.ts`, `updateStage` and `updateField` (the reorder rule, the lock, renumbering, audit), the api schemas, `sort.ts`, `sortable.tsx`, `side-panel.tsx`, `section-nav.tsx`, `modal.tsx`, `card.tsx`, the Fields and Edit stages screens, the audit sentences and the error texts.
- Ran the app in the e2e stack: `E2E_SKIP_BUILD=1 pnpm e2e` with a throwaway `e2e/tests/zz-review-40.spec.ts`, deleted afterwards. The stack's database is created per run and removed with `down -v`, so no data the user keeps was touched. A second run went with `ai.spec.ts` (it creates an AI agent, needed to open the agent page) and `components.spec.ts`: 12 passed. Screenshots are in `/tmp/review40/`.
- The 409 state was reached by stubbing `PATCH /api/stages/:id` in the browser (`page.route`, answering 409 `{"error":"order_changed"}`).
- Unit tests: `pnpm --filter @superbaileys/ui test` passed (22 tests); `pnpm --filter @superbaileys/db test order.test.ts` passed (3 tests).

Verdict: **pass with findings.** The reorder contract, the access rules, the 409 path, `move` compatibility, the Bots section list and the Modal move work as specified. Two quoted replies are not fully met. Q7 row 3: starting a drag saves the half-typed rename, and on a phone the move goes out before the rename. Q4(c): with the side panel docked at 1280 px, the Fields list breaks words.

## Inventory: captures/stages-dialog-desktop.png (1280x800, "Editar etapas" open, 4 seed stages)

The capture shows the dialog this feature replaces (plan: "they replace" it), so most differences are approved by criterion 1.

| Thing drawn                                      | Capture                                                    | Running screen                                                                                             | Mark                                    |
| ------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Backdrop: blurred Vendas page with scrim         | yes                                                        | yes                                                                                                        | same                                    |
| Dialog box: 430 px wide, centred, 24 px radius   | 430 x ~590, top 105                                        | 430 x 528, top 136                                                                                         | differs (shorter; footer Fechar removed - approved, criterion 1) |
| Title "Etapas do funil"                          | h2, left, y≈174                                            | h2 19 px in a title bar, y≈199                                                                             | same text; position differs - approved (criterion 1/13) |
| Close button in the title bar                    | none                                                       | ✕ icon button "Fechar", right of the title                                                                 | differs - approved (criterion 1)        |
| Stage rows: Novo, Qualificação, Proposta, Negociação, in board order | 4 rows                                 | 4 rows, same order                                                                                        | same                                    |
| Drag handle (grip) at the start of each row      | none                                                       | 44x44 grip button "Reordenar <name>"                                                                       | differs - approved (criterion 1)        |
| Name text box                                    | 192 px wide                                                | 244 px wide (takes the room of the arrows)                                                                 | differs - follows from criterion 1      |
| ← and → buttons (first ← / last → disabled)      | yes                                                        | none                                                                                                       | differs - approved (criterion 1, AD-056)|
| "Excluir" pill per row                           | right-aligned                                              | right-aligned                                                                                              | same                                    |
| Row pitch                                        | 49 px                                                      | 52 px (44 px rows + 8 px gap)                                                                              | differs (3 px, from the 44 px handle)   |
| "Nova etapa" card with label, text box, "Adicionar" | yes, button to the right                                | yes, button to the right                                                                                   | same                                    |
| "Fechar" text button at the bottom right         | yes                                                        | none; closing is the title-bar ✕ or Esc                                                                    | differs - approved (criterion 1)        |
| Everything fits in the window without scrolling  | yes                                                        | yes (dialog scrollHeight = clientHeight)                                                                   | same                                    |

## Inventory: captures/stages-dialog-phone.png (390x844, "Editar etapas" open)

| Thing drawn                                      | Capture                                         | Running screen                                              | Mark                                   |
| ------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| Backdrop: blurred page, top bar visible          | yes                                             | yes                                                         | same                                   |
| Dialog box 356 px wide, 17 px margins            | 356 x ~650, top 97                              | 356 x 576, top 134                                          | differs (shorter; no footer - approved)|
| Title "Etapas do funil"                          | left                                            | left, with ✕ "Fechar" at right                              | text same; close button differs - approved |
| Grip handle per row                              | none                                            | 44x44 grip                                                  | differs - approved                     |
| Name boxes                                       | 118 px; "Qualificação" clipped to "Qualificaçãc" | 170 px; every name in full                                 | differs (better; follows from criterion 1) |
| ← → buttons                                      | yes                                             | none                                                        | differs - approved                     |
| "Excluir" pill                                   | yes                                             | yes                                                         | same                                   |
| Row pitch                                        | 52 px                                           | 52 px                                                       | same                                   |
| "Nova etapa" card, full-width box and full-width "Adicionar" | yes                                 | yes                                                         | same                                   |
| "Fechar" at the bottom                           | yes                                             | none                                                        | differs - approved (criterion 1)       |
| Fits in the window                               | yes                                             | yes                                                         | same                                   |

## Inventory: captures/bots-tabs-desktop.png (1280x800, `mara@`, Bots › Agentes de IA, company "Outra Empresa", no connection)

| Thing drawn                                     | Capture                                                         | Running screen                                                                       | Mark                                    |
| ----------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------- |
| Side rail: brand, 6 items, "Bots" active, Mara footer | yes                                                       | yes                                                                                  | same                                    |
| Heading "Bots"                                  | yes                                                             | yes                                                                                  | same                                    |
| Sections: 8 tabs in one horizontal pill row, full width | Fluxos … Conexões de IA                                  | vertical list 210 px wide, 40 px items, same 8 labels in the same order, in full   | differs - approved (criterion 11)       |
| Current item "Agentes de IA" white pill         | yes                                                             | white pill, `aria-current="page"`                                                    | same                                    |
| Description line                                | "…Nesta versão eles podem ser testados aqui; a etapa de fluxo que os usa vem a seguir." | "…Use-os na etapa Chat com IA dos fluxos."                 | differs - approved (criterion 14)       |
| "Empresa" label and select                      | select full content width (~966 px)                             | select ~320 px, in the column right of the list                                      | differs (not named in the spec; follows from the side list) |
| Autofill checkbox and its description           | one line: checkbox, label, description                          | description wraps to its own line under the checkbox                                 | differs (narrower column)               |
| Notice "Nenhuma conexão de IA ainda. Adicionar conexão" | yes                                                     | yes                                                                                  | same                                    |
| Empty state: bot icon, "Nenhum agente de IA ainda." | centred in the page                                         | centred in the content column                                                        | same                                    |
| Page scroll: no horizontal scroll, fits 800 px  | yes                                                             | yes (scrollWidth 1280, scrollHeight 800)                                             | same                                    |

## Inventory: captures/bots-tabs-phone.png (390x844, `mara@`, Bots › Fluxos)

| Thing drawn                                     | Capture                                         | Running screen                                                                              | Mark                                 |
| ----------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| Top bar: menu, brand, avatar MA, exit           | yes                                             | yes                                                                                         | same                                 |
| Heading "Bots"                                  | yes                                             | yes                                                                                         | same                                 |
| Sections block: 8 tabs wrapped into 4 rows, ~170 px tall | yes                                    | one row 47 px tall that scrolls sideways; "Base de co…" cut at the right edge; page does not scroll sideways on any of the 8 Bots pages | differs - approved (criterion 11) |
| Current "Fluxos" white pill                     | yes                                             | yes, in view (also checked: the current item is in view on all 8 pages)                    | same                                 |
| Description "Agentes de fluxo que respondem…"  | y≈327                                           | y≈217                                                                                       | text same; position differs - approved (the space gained) |
| "Empresa" select, full width                    | yes                                             | yes                                                                                         | same                                 |
| "Nome do agente" card with text box and "+ Novo agente" | yes                                     | yes                                                                                         | same                                 |
| Empty state: icon, "Nenhum agente ainda.", guidance | partly below the fold                       | fully in the window                                                                         | differs (better; follows from criterion 11) |

## Findings

1. **Q7 row 3 is not met: starting a drag saves a half-typed rename, and on a phone the move goes out before the rename (criterion 1 says rename, then move).** Probe: in the e2e stack, as `ana@`, open "Editar etapas", type " X" into the last stage's name box without leaving it, then drag that stage's handle to the top. Desktop (mouse): requests `[{"name":"Negociação X"},{"after":null}]`, server order `["Negociação X","Novo","Qualificação","Proposta"]`. Phone (CDP touch): requests `[{"after":null},{"name":"Proposta X"}]`, server order `["Proposta X","Negociação X","Novo","Qualificação"]`. Nothing is dropped. But the Q7 reply forbids "saves a half-typed rename by accident", and the plan's mechanism ("pressing it blurs the name box, which saves") saves it on purpose. On a touch drag no `mousedown` fires, so the blur, and with it the rename, comes only when the row's DOM node moves, after the move request. The plan's criterion 1 and the reply disagree; the build follows neither fully on a phone.
2. **Q4(c) "the list beside it must stay readable at 1280 px" is not fully met.** Probe: Contacts › Campos, Romantize, "Editar Cidade" at 1280x800 (`/tmp/review40/fields-panel-desktop.png`). There is no horizontal scroll (document 1280/1280, `.page` 1057/1057, `.table-scroll` 590/590). But the table shrinks to 590 px, "Texto" in the Tipo column breaks mid-word into "Text" / "o" on every row, "Data de aniversário" and "Data da última compra" wrap, "Editar" and "Excluir" stack, and each row grows from 83 px to 125 px. Only about 5 rows fit where 4 of 12 fitted before.

## Notes

- Q1 (backlog item updated with findings 7-14) and the factory dashboard are outside the repository; not verifiable here. audit.md lists 7-14 and says they go to "Novo layout das telas".
- Approval condition 7 asks for a test of each of the three Q7 rows; only the discard question (side panel) has an e2e check. No test covers the one-move-at-a-time rule or the rename-during-drag rule.
- Escape, "Fechar", "Cancelar" and a tap on the phone backdrop close the side panel with typed changes and no question. Probe: typed "Cidade natal", pressed Fechar, then panel hidden, no question. This is allowed by criterion 9, but the Must never row "Text typed in a side panel is lost without warning" reads wider than its mechanism.
- A realtime reload that deletes the field open in the side panel closes it and drops the draft silently (`editingField` becomes null).
- Phone side-panel sheet: the list behind shows through the sheet as faint text (`/tmp/review40/fields-panel-phone.png`). Possibly a translucent `--solid` mix, or the screenshot caught the transition.
- `SortableList as="tbody"` renders its live-region `<span>` as a direct child of `<table>`, which is invalid HTML; it works only because the table renders on the client.
- A keyboard pick is cancelled only when the reloaded order differs (`idsKey`), not on every reload; harmless with the `after` contract, but narrower than criterion 3's wording.
- If `onMove` resolves true but the reload brings back exactly the old order, `pending` is never cleared and the screen keeps the dropped order until the next change. This is an edge case: a colleague's simultaneous reverse move.
- `updateStage` with `name` and `after` in one request writes the move's audit row with the old name (`stage.name` read before the rename).
- A field update that changes the label and the order in one request is shown only as "mudou a ordem do campo"; the panel never sends both together.
- Tools card keeps the "Áudios: quando a Transcrição estiver ligada…" paragraph, and the MCP card keeps "Até N. O servidor recebe…" as body text. The Card descriptions themselves guide the user (Q9); these paragraphs explain rules, but they are not descriptions.
- Agent page: the four Cards keep their accessible names (Configuração, Ferramentas, Skills, Ferramentas MCP) at both sizes, with no horizontal scroll.
- Bots desktop: the company select narrowed from full width to ~320 px, and the autofill description moved to its own line (inventory rows above). These are a consequence of the side list, not named in the spec.
- audit.md still says findings "marked **38**" are fixed here; the feature was renumbered to 40.
- `e2e/AGENTS.md` lists the spec files but not `components.spec.ts`.
- While the side panel is open, Fields' handles are disabled (`disabled={editing !== null}`). This is reasonable, but it means "the list staying usable" does not cover reordering.
- `move` (`left`/`right`, `up`/`down`) still works on both routes and is refused together with `after` (Q3 met). The 409 stub returned the screen to the server order with the exact Q9 text (criterion 4 met).
