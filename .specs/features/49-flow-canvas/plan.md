# Flow canvas: blocks and arrows for the bot flow editor

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: HTTP and Negócio as disabled 'Em breve' tiles plus a backlog idea for the deal step; closing the tester keeps the light; the phone 'Adicionar bloco' list uses Modal or Drawer; the Q7 copy; a highlight input for the Builder; the trigger as a fixed block with the entry-rule field; Answers and Differences filled; 'Em breve' checks in canvas.spec.ts." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** a Save sends `flow` only when it changed, so moving blocks never bumps `flow_version` (review 7); step ids naming an Object.prototype member (`constructor`, `__proto__`) are refused as `invalid_step_id` (review 8)
**Review:** done 2026-12-21 by a fresh reviewer sub-agent, approve with fixes, see review.md (3 medium, 7 low, no high)
**Fix pass:** done 2026-12-21: all 10 findings answered (see review.md, Fix pass)
**Side effects check:** done: Bots editor (list replaced by the board; StepFields kept), AI agent editor `.flow-layout` CSS kept, `ai-step.spec` updated, simulate/simulate-ai answer `path`, PATCH accepts `layout`; worker runs ignore `visited`
**Docs check:** done: AD-063 in docs/decisions.md and STATE.md (AD-035 item 6 points to it), architecture, README, AGENTS files, ui-guidelines shortcut note; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 2 - high: 5 - C1 `path` leaked the bridged flow's ids (taken from the turn before the bridge loop, criterion 11); C2 "Aguardando" on another flow's step or after `customer_asked`/`limit` (criterion 11); H3 the old api's strict `agentPatch` refuses `layout` (api first, web sends `layout` only when changed, missing `path` = `[]`); H4 stale ids filled the layout cap (pruned on both sides, door 1); H5 xyflow's Backspace/Ctrl keys (all off, one registered shortcut, blocks removed only by "Remover", criterion 8); H6 the tester lost its test and the phone sheet hid the board (kept mounted, "Ver no fluxo", criterion 11); H7 required outputs with no arrow ("Escolha para onde vai", criteria 1-2); M8 shared targets (`via` per entry, door 3); M9 `visited` edge cases (Shape 5); M10 drag re-renders (commit on drag stop); M11 overlap needs sizes (`blockSize`); M12 wheel zoom trapped the page (criterion 5); M13 labels from `STEP_LABEL`; M14 accessible names, arrows not focusable; M15 e2e selectors and one "Salvar"; M16 read-only viewers (criterion 10); M17 flow-level problems (criterion 17); L18 audit only when the layout changed; L19 base.css before globals.css; L20 migration renumbering by regeneration; L21 self-loops drawn; L22 start removal keeps today's rule; L23 panel edits go to the draft; L24 docked panel resizes the board: accepted, no refit on select; L25 missing names

## Problem

The flow editor of a bot (`apps/web/app/bots/[id]/editor.tsx`) is a vertical list of step cards
where every arrow is a "Vai para" select naming a step id. With menus, conditions and "Chat com
IA" steps whose routes point to other AI steps or bridges, nobody can see the shape of the flow:
which step leads where, which step is never reached, where the AI hands over. Renato approved on
2026-12-21 the canvas prototype (phase-2 design, Canvas section; backlog item `canvas`): a board of
blocks and arrows in the style of n8n, a palette on the left, one arrow per output or route, the AI
chat drawn as a router with dashed bridges, a side panel for the selected block, "Testar" lighting
the path the conversation took, the same flow JSON, existing bots opening straight in it. The
Builder (next feature) shows its proposals on this board, so it must exist first.

When this ships, an admin opening a bot sees its flow as a board: the trigger, one block per step,
one arrow per output. They drag blocks from the palette, connect outputs to blocks by dragging,
select a block to edit it in the side panel (the same fields as today), delete blocks and arrows,
and save; the positions they arranged are kept. "Testar" runs the flow and lights the blocks and
arrows the conversation passed. A bot saved before this feature opens laid out automatically.

## Must never

| Must never                                                             | Mechanism                                                                                                                                                                                    | Criterion |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A flow saved from the canvas runs differently from the same flow today | the canvas edits the same `Flow` object through pure helpers in `apps/web/lib/canvas.ts`; the api validates with `checkFlow` as today; no engine behaviour change (`visited` is output only) | 3, 13     |
| A stored flow's shape changes                                          | positions live in a new column `bot_agents.layout`, never inside `flow`; flow JSON stays v2                                                                                                  | 12        |
| A layout blocks a save                                                 | the client builds `layout` only from current step ids, rounds and clamps to ±100000 (`translateExtent`); the api prunes ids not in the flow, so the entry cap is never reached               | 9, 12     |
| Something can be done only by dragging                                 | every connection can also be set in the panel's "Vai para" selects, every palette block added by a click or Enter, deletion by the panel's "Remover"                                         | 6, 8      |
| "Testar" lights steps of another flow                                  | `path` comes from the turn's first result only (before any bridge is followed) and only while the run is in the edited flow; "Aguardando" only for a step of the draft                       | 11        |
| A key silently throws work away                                        | xyflow's own key bindings are off; only Delete/Backspace on a selected arrow, through the shortcut registry, with focus on the board; blocks are removed only by "Remover"                   | 8         |
| The editor says "Salvo." after the api refused                         | unchanged `run()` flow: notice only after 200; problems shown on the blocks and above the board                                                                                              | 13, 17    |

## External behavior

- Bot page (`/bots/:id`): the "Fluxo" section becomes the canvas; Configuração and Números stay above it unchanged; one "Salvar" (the page header) saves everything.
- `PATCH /bot-agents/:id` accepts `layout`; `GET /bot-agents/:id` returns it.
- `POST /bot-agents/simulate` and `/simulate-ai` answer a new `path`.

## Shape

1. `@xyflow/react` (MIT) in `apps/web` only, pinned exactly; `@xyflow/react/dist/base.css` imported in `app/layout.tsx` before `globals.css`; board styles in `apps/web/app/canvas.css`. The canvas is a client component loaded after the agent (no SSR concern: the page renders "Carregando…" first).
2. `apps/web/lib/canvas.ts` - pure, tested: `blockSize(step)`, `toGraph(flow, layout, names)` (nodes, edges with ids `<source>:<handle>`, handle problems), `connect` / `disconnect`, `autoLayout(flow)`, `addBlock(flow, layout, type, at)` (nearest free spot), `pruneLayout(layout, flow)`, `pathLight(flow, path)` → `{nodes, edges, waiting}` and a generic `Highlight {kind: 'test' | 'proposal', nodes, edges}` input the board draws.
3. `apps/web/app/bots/[id]/canvas.tsx` - the board (custom nodes memoised, `nodeTypes` at module scope, positions in xyflow node state during a drag and committed on drag stop), palette, toolbar, and the `SidePanel` with the block form or the tester (kept mounted). `step-fields.tsx` - the field UI of each step type moved out of `editor.tsx` unchanged.
4. `packages/db`: column `bot_agents.layout jsonb` (nullable), `checkLayout` + prune, `updateAgent` / `getAgent` carry it; migration `0039_flow_layout.sql` via `pnpm db:generate` (regenerated, never hand-renamed, if main took the number).
5. `packages/bot-engine/src/run.ts`: `TurnResult.visited: {id, via?}[]` - every step the turn ran, in order, with the output it left by (`next`, `opt:<i>`, `yes`, `no`, `route:<i>`, `nodecision`); the answered menu/question step and the AI step whose route or "Sem decisão" fired lead the list with their `via`. Pushed only after the missing-step and `STEPS_PER_TURN` checks. Retries, AI replies, "Atendente", `customer_asked` and `limit` add nothing new.

## Surface

| Surface | Change                                                                     |
| ------- | -------------------------------------------------------------------------- |
| Screen  | `/bots/:id` flow section → canvas; side panel; tester inside the panel     |
| Api     | `layout` on PATCH/GET `/bot-agents/:id`; `path` on the two simulate routes |
| Data    | `bot_agents.layout jsonb null`                                             |
| Engine  | `TurnResult.visited` (output only)                                         |

## Landing

| One-way door            | Literal shape                                                                                                                                                                                                                                                           | Alternative rejected                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Where positions live | `bot_agents.layout jsonb NULL` = `{"v":1,"nodes":{"<step id or $trigger>":{"x":<int>,"y":<int>}}}`; keys `$trigger` or `STEP_ID`, at most `STEP_LIMIT + 1`, integers within ±100000; the api drops keys that are not steps of the flow being saved (or the stored flow) | inside the flow JSON: changes the engine contract (needs v3) for data the engine never reads; per-browser storage: a colleague and the Builder would not see it |
| 2. Canvas library       | `@xyflow/react` 13.1.0, pinned, client only, its key bindings off                                                                                                                                                                                                       | own SVG board: pan, zoom, touch and edge routing are weeks of work; named in the approved vision                                                                |
| 3. Simulate `path`      | `path: {id, via?}[]` on both simulate answers; absent from an old api = `[]`                                                                                                                                                                                            | consecutive ids only: two outputs of one step with the same target could not be told apart                                                                      |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the flow as a board (P1)

**Acceptance Criteria**

1. WHEN an admin opens a bot THEN the "Fluxo" section SHALL show a board (fixed height `min(70dvh, 640px)`) with a fixed "Gatilho" block ("Quando entra: <entry label>") whose arrow goes to the start step and that cannot be deleted, one block per step (`STEP_LABEL` type, step id, a one-line preview, "Início" on the start step) and one arrow per connected output; a block with problems (api problems of its step, or a required output with no arrow: "Escolha para onde vai") SHALL be marked and list them; a block no step leads to SHALL show "Nenhum bloco leva a este."; each block SHALL have an accessible name and description (type, id, "Início", one line per output: "1. Comprar → passo-3", "Próximo → fim do fluxo")
2. Outputs SHALL be one handle each, labelled: message/question/tag "Próximo" (unconnected: "Fim do fluxo (atendente assume)"); menu one per option ("1. <label>"); condition "Sim" and "Não"; "Chat com IA" one per route (its name) plus "Sem decisão" (unconnected: "Sem decisão → atendente"), and the fixed line "Atendente: sempre disponível" without a handle; handoff, end and bridge have no output. A "Chat com IA" block SHALL be drawn as a router (wider, the AI agent's name or "Agente não encontrado"); arrows from it to another "Chat com IA" step or to an "Ir para outro bot" block SHALL be dashed; a bridge block SHALL show the target flow's name or "Fluxo não encontrado"; a stored self-loop SHALL be drawn
3. WHEN a flow is loaded and saved without any edit THEN the `flow` sent SHALL equal what `cleanFlow` gives today for the same draft (round trip, unit test on a v1 flow, the starter flow and an AI flow)
4. WHEN a bot has no stored layout, or a step has no stored position THEN those blocks SHALL be placed by `autoLayout`: columns by distance from the start, left to right, unreachable steps in a last column, sizes from `blockSize`, no two blocks overlapping; "Organizar" SHALL re-run it for all blocks in the draft (stored only on "Salvar")
5. The board SHALL pan by dragging, zoom with the buttons "Aproximar", "Afastar", "Ajustar à tela" (each with a `Tip`) and pinch, never on the mouse wheel (the page scrolls), and fit the flow on open; arrows SHALL not be focusable (edited in the panel); Tab SHALL reach the blocks start first. WHILE the window is 820 px wide or less THEN the palette SHALL be a button "Adicionar bloco" opening the list in a `Modal` from `@superbaileys/ui`, a tap on a tile adding at the centre of the view, connections made through the panel selects. An empty board SHALL say "Arraste um bloco da paleta ou clique nele para começar." (phone: "Toque em Adicionar bloco para começar.")

### S2: editing on the board (P1)

**Acceptance Criteria**

6. The palette SHALL list, in this order: Mensagem, Pergunta, Menu, Chat com IA, Condição, HTTP, Etiqueta, Negócio, Transferir para atendente, Encerrar, Ir para outro bot (labels from `STEP_LABEL`); HTTP and Negócio SHALL carry the chip "Em breve", be focusable with `aria-disabled="true"` and a `Tip` "Em breve", and add nothing; WHEN another tile is dragged onto the board THEN a step of that type SHALL be created at the drop point with `newStepId`; WHEN clicked or activated with Enter THEN at the centre of the view (the nearest free spot); the new block SHALL be selected and its panel opened; the first step of an empty flow SHALL become the start
7. WHEN an output handle is dragged to a block THEN that output SHALL point to it (replacing its previous arrow); from the trigger THEN that block SHALL become the start; a connection to the block itself SHALL be refused
8. WHEN a block is selected THEN the side panel (dialog named "<STEP_LABEL> · <id>") SHALL show the fields the step card shows today, unchanged, including "Vai para", "Começar aqui" and "Remover" (which removes the block with `removeStep`, its position dropped; removing the start keeps today's rule); WHEN the trigger is selected THEN the panel "Gatilho" SHALL show the "Quando entra" select (the same draft value as Configuração) and a "Começa em" select; WHEN an arrow is selected and Delete or Backspace is pressed with focus on the board THEN that output SHALL be cleared (shortcut `board-delete-arrow` in `lib/shortcuts.ts`); xyflow's own delete, selection and zoom keys SHALL be off; a panel edit SHALL redraw the board at once and clear that block's api problems; panel edits go straight to the page draft, so closing the panel discards nothing
9. WHEN a block is moved THEN its position SHALL go into the draft layout on drag stop; "Salvar" SHALL send `flow`, and `layout` only when it differs from the loaded one, built from current step ids only
10. WHEN the viewer cannot manage the bot THEN blocks SHALL not move or connect, the palette, "Organizar", "Testar" and Delete SHALL be absent and the panel fields disabled

### S3: "Testar" lights the path (P1)

**Acceptance Criteria**

11. The toolbar "Testar" SHALL open the tester (today's texts and behaviour) in the side panel; the tester SHALL stay mounted while a block's panel is shown, so a test is not lost; WHEN a test turn runs THEN the api SHALL answer `path` (door 3) taken from the turn before any bridge is followed and only while `state.run.flowId` was absent at the turn's start (else `[]`); the board SHALL light every block of the accumulated path and every arrow `<id>:<via>` that exists in the current draft, as a `Highlight` of kind `test`; the step the test waits on SHALL be marked "Aguardando" only when the test has not ended, the run is in the edited flow and the step exists in the draft; the tester SHALL show a line "Caminho: <id> → <id> …" and, at 820 px or less, a button "Ver no fluxo" that closes the sheet; the light SHALL clear on "Recomeçar"/"Começar teste" and on any flow edit, and stay when the tester closes; `invalid_flow` problems from the tester SHALL also mark their blocks
    - menu → option 2 → message → question: turn 1 path `[{menu}]`; turn 2 `[{menu, via: opt:1}, {msg, via: next}, {question}]`; lit arrows `menu:opt:1`, `msg:next`
    - draft step `a` bridges to a saved flow that also has a step `a`: path `[{a?}, {<bridge id>}]` only
12. The board SHALL accept a `Highlight` of kind `proposal` from its props (drawn differently from `test`), unused in this feature, for the Builder; unit-tested in `canvas.ts`

### S4: data and api (P1)

**Acceptance Criteria**

13. WHEN `PATCH /bot-agents/:id` has `layout` THEN `checkLayout` SHALL accept door 1's shape (numbers rounded, ids not in the flow dropped) and store it, adding `layout` to the audit's changed list only when it differs from the stored one; IF it breaks a bound THEN 400 `invalid_request` and nothing SHALL change; `layout: null` SHALL clear it; `GET` SHALL return `layout` (null when none); a PATCH with only `layout` SHALL not bump `flow_version`; flow validation (`checkFlow`, references) and access (company admin or master) SHALL be unchanged
14. WHEN the stored layout names a step that no longer exists THEN the screen SHALL ignore it

### S5: tests and docs (P2)

**Acceptance Criteria**

15. vitest: `canvas.ts` (`toGraph` for every handle kind and self-loop, `connect`/`disconnect`, `autoLayout` no overlap and unreachable column, `addBlock` free spot, `pruneLayout`, round trip, `pathLight` with shared targets and edited drafts, `Highlight` kinds); db: `checkLayout`, PATCH/GET, `path` with a bridge, `customer_asked`, a retry; engine: `visited` for each case of Shape 5; e2e: `ai-step.spec.ts` and the other specs driving the old step list use the board and the panel dialog; new `canvas.spec.ts` (desktop and phone): add a block by click, the "Em breve" tiles add nothing, connect by drag (desktop) and by the panel select (phone), save, reload with positions kept, "Testar" with the lit path visible (phone after "Ver no fluxo"), Delete on an arrow, no page side scroll; a 100-step flow opens and drags without errors
16. README bot section, `apps/web/AGENTS.md`, `docs/architecture.md` data model, `.specs/ui-guidelines.md` (board shortcut) and an AD for doors 1-3 SHALL describe the canvas; a backlog idea (state `ideia`) "Passo de fluxo 'Criar negócio' (funil, etapa, título)" SHALL be added
17. Problems without a step (`missing_start`, `no_steps`, `too_many_steps`, a stepless `invalid_shape`) SHALL show above the board; `missing_start` also marks the trigger

## Out of scope

| Excluded                                 | Why                                                               |
| ---------------------------------------- | ----------------------------------------------------------------- |
| The Builder's preview on the board       | its feature (`builder`); criterion 12 leaves the input            |
| The HTTP step and a "Criar negócio" step | `http` feature; backlog idea for Renato (criterion 16)            |
| Renaming step ids, copy/paste, undo      | not in the approved prototype                                     |
| Live co-editing of a flow                | last save wins, as today                                          |
| Moving blocks with the keyboard          | positions are cosmetic; every edit is reachable through the panel |

## Assumptions

| Assumption        | Chosen default                                                                   | Rationale                                           | Confirmed? |
| ----------------- | -------------------------------------------------------------------------------- | --------------------------------------------------- | ---------- |
| Palette "HTTP"    | disabled tile "Em breve"                                                         | the `http` feature enables it                       | y (Q1)     |
| Palette "Negócio" | disabled tile "Em breve" + backlog idea                                          | keeps this a pure editor                            | y (Q2)     |
| Tester placement  | inside the side panel, kept mounted; light survives closing                      | board keeps its width; phone sheet covers the board | y (Q3)     |
| Old list editor   | removed; step fields reused in the panel                                         | "os bots existentes abrem direto no canvas"         | y (Q4)     |
| Layout storage    | one column per bot, shared, last save wins; "Organizar" draft-only               | colleagues and the Builder see it                   | y (Q5)     |
| Phone             | full-width board, "Adicionar bloco" `Modal`, panel as sheet                      | new layout components                               | y (Q6)     |
| Deploy order      | api before web (CI deploys api first, AD-049); web treats missing `path` as `[]` | a rollback of only the api still saves              | y          |

**Open questions:** none - all resolved by the product-owner proxy (Answers).

## Side effects

| Item                                                             | Applies? | Where                                                                      |
| ---------------------------------------------------------------- | -------- | -------------------------------------------------------------------------- |
| Audit sentence                                                   | yes      | `bot_agent.update` changed list gains `layout` (criterion 13)              |
| Tenant isolation                                                 | no       | a column on an existing table with RLS                                     |
| Access                                                           | yes      | unchanged checks on the same routes (criterion 13); read-only viewers (10) |
| Migration                                                        | yes      | `bot_agents.layout` nullable; the old api never reads it                   |
| Screen or control                                                | yes      | the board at 1280x800 and 390x844, e2e (criteria 5, 15)                    |
| Copy                                                             | yes      | criteria 1, 2, 5, 6, 8, 11                                                 |
| Dependency                                                       | yes      | `@xyflow/react` in `apps/web` (door 2)                                     |
| Docs                                                             | yes      | criterion 16                                                               |
| Decisions                                                        | yes      | AD for doors 1-3                                                           |
| Deploy                                                           | yes      | the `main` run after the merge; api first                                  |
| Queue, env, realtime, WhatsApp, logs, paid service, contact data | no       | none                                                                       |

## Answers

- Q1 HTTP tile: "ACCEPT (a) ... tile 'HTTP' with a chip 'Em breve' ... focusable with aria-disabled ... no text explaining why" - criterion 6
- Q2 Negócio tile: "ACCEPT (b) ... chip 'Em breve' ... add a backlog idea (state ideia): Passo de fluxo 'Criar negócio' (funil, etapa, título)" - criteria 6, 16
- Q3 tester: "ACCEPT, with one change: closing the tester must not clear the light ... clears on Recomeçar, on a new Começar teste, or on any edit to the flow" - criterion 11
- Q4 old editor removed: "ACCEPT" - criterion 8
- Q5 layout: "ACCEPT ... 'Organizar' changes only the draft layout" - criterion 4
- Q6 phone: "ACCEPT, with one condition: the 'Adicionar bloco' list must use Modal or Drawer from @superbaileys/ui ... tap adds at the centre ... connections through the panel's selects" - criterion 5
- Q7 copy: "Atendente: sempre disponível", "Nenhum bloco leva a este.", zoom tooltips "Aproximar"/"Afastar"/"Ajustar à tela", handoff tile "Transferir para atendente" (STEP_LABEL), the palette order, empty-board texts - criteria 1, 2, 5, 6
- Q8 gaps: generic highlight input for the Builder (criterion 12); fixed trigger block with the entry-rule field (criterion 8); "no engine behaviour change" wording (Must never); "Em breve" checks in `canvas.spec.ts` (criterion 15)
- Verdict: "APPROVE with conditions" (the eight conditions above, all written into the criteria) (Approved by proxy under Renato's standing authorization of 2026-12-20)

## Differences from the source

| Source shows                    | Product shows                                              | Confirmed |
| ------------------------------- | ---------------------------------------------------------- | --------- |
| "Gatilho" as a palette block    | a fixed "Gatilho" block, one per bot                       | y - Q8    |
| HTTP and Negócio blocks to drag | the same tiles, disabled, chip "Em breve"                  | y - Q1/Q2 |
| "Testar acende o caminho"       | the light stays after the tester closes; a "Caminho:" line | y - Q3    |

## Sources

- Backlog item `canvas` notes (Renato's approved vision, 2026-12-21 18:18 UTC) - binding
- Phase-2 design https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h, Canvas section - binding
- `.specs/features/41-base-components/plan.md` - `SidePanel`, `SortableList` contracts (AD-057)
- `.specs/features/16-ai-step/plan.md` - flow JSON v2, routes, bridges (AD-036)
