# Review: 49-flow-canvas

**Verdict:** APPROVE WITH FIXES. No high findings. The flow and layout round trip, the server-side
layout validation, `visited`/`path` and the read-only mode hold up. Three medium findings
(keyboard focus on off-screen blocks, the whole board rebuilding on every render, block heights
missing from `blockSize`) and some low gaps.

Checked: `pnpm --filter @superbaileys/web test canvas` (17 passed), `bot-engine test visited`
(7 passed), `db test flow-layout` (6 passed), `tsc --noEmit` on apps/web (clean). I did not run
the e2e specs and did not try the app in a browser.

Checked and found correct (no finding):

- Save sends `cleanFlow(draft.flow)` as before. `layout` is built from the cleaned flow and sent
  only when it changed. `savedLayout` moves only after a 200.
- `connect`/`disconnect`/`addBlock`/`removeBlock` give valid v2 flows. An optional output loses
  its key, a required output gets `''`, which is the same as the old selects. The trigger sets
  `start`. A connection to the block itself is refused.
- `checkLayout`: exact keys only, `STEP_ID` keys, a cap before pruning, finite numbers within
  ±100000, pruned against `set.flow ?? a.flow`. A bad layout gives 400 before any write. Tenant
  scope comes from `loadAgent` + `assertCanManage`.
- `visited`: pushed after the missing-step and loop checks. Answer, route and no-decision entries
  lead the list. Retries, replies, "Atendente" and keywords add nothing. `path` is taken from
  `first` before the bridge loop, and only when `prev.run.flowId` is absent.
- `SidePanel` keeps the dialog mounted, so the tester survives the panel closing and "Ver no
  fluxo". Read-only users get disabled fieldsets, no palette, no "Organizar", no "Testar" and no
  Delete.

## Findings

1. **medium** – `apps/web/app/bots/[id]/canvas.tsx:108` and `:596` (keyboard reach, criterion 5).
   With `nodesFocusable={false}` and `disableKeyboardA11y`, the only focus stops are the
   `.cv-head` buttons inside the transformed viewport. When Tab reaches a block that is off
   screen, the browser scrolls the nearest scrollable box, which is xyflow's overflow-hidden
   `.react-flow` container. xyflow does not know about that scroll. Likely result: the focused
   block stays out of view, or the whole board shifts and dragging/panning goes out of line until
   reload. On a 100-step flow, keyboard users cannot see what they are editing. I did not confirm
   this in a browser.
   _Fix:_ add `onFocus` on `.cv-head` that calls
   `rf.fitView({ nodes: [{ id }], maxZoom: 1, duration: 150 })` (or `setCenter`). Reset
   `scrollLeft`/`scrollTop` of `.react-flow` to 0 on its `scroll` event. Add an e2e step that
   tabs to a far block and checks it is in view.

2. **medium** – `apps/web/app/bots/[id]/editor.tsx` (the `names` / `light` constants before
   `orphans`) and `canvas.tsx:242-345` (state sync, criterion 15's 100-step flow).
   - `names` and `light` are new objects on every editor render. So `base` recomputes on every
     keystroke in the panel, and so does `autoLayout` for the whole flow.
   - Every node gets a new `data` object, so every memoised `Block` re-renders. On 100 steps that
     is noticeable typing lag.
   - The `useEffect([base])` sync also overwrites the node state xyflow is dragging. If the editor
     re-renders during a drag (an `aiTurns` answer coming back, a notice clearing), the dragged
     block jumps back to its stored position.

   _Fix:_ `useMemo` for `names` (on aiAgents/flows/tags) and for `light`/`waiting` (on
   draft.flow/testPath/testState). In the sync effect, keep `position`/`dragging` of nodes whose
   previous state has `dragging: true`. Optionally reuse a previous node's `data` when nothing in
   it changed.

3. **medium** – `apps/web/lib/canvas.ts:116` (`blockSize`, criterion 4 "no two blocks
   overlapping").
   - The size counts the head and the output rows only. The rendered block adds one line (~21 px)
     each for "Nenhum bloco leva a este.", for "Escolha para onde vai" and for every api problem.
     A wrapped head (id + "Início" + "Aguardando" on a 240 px block) adds height too.
   - `ROW_GAP` (36) absorbs one extra line, not two. Every block in the unreachable column shows
     the warning, and a fresh menu or condition there also shows "Escolha para onde vai". So it
     overlaps the block below.
   - `autoLayout`, "Organizar" and `freeSpot` (adding at the centre) all rely on this size.
     The unit test only checks the computed rectangles, so it passes.

   _Fix:_ pass the extra rows to `blockSize` (unreachable, missing outputs, problem count; the
   board knows them). Or use xyflow's `measured` size when present (`rf.getNodes()`) for
   "Organizar" and `addBlock`. Or give those lines a fixed height and count them.

4. **low** – `apps/web/app/bots/[id]/tester.tsx` (`follow`) and `editor.tsx` (`setFlow`)
   (criterion 11).
   - A flow edit clears the board's light and `testState`, but not the tester's "Caminho:" trail.
     The trail keeps the old ids and later turns are appended to it, while the board shows only
     the new ones.
   - An answer that was in flight during the edit lights its path on the edited draft.

   _Fix:_ pass a `lightKey` (bumped by `setFlow`) to `Tester` and reset `trail` when it changes.
   Drop `onTurn` results whose request flow is no longer `draft.flow`.

5. **low** – `tester.tsx` (catch block) / `editor.tsx` (`onProblems={setProblems}`).
   `invalid_flow` problems from a test replace the editor's problems. A later successful test
   turn never clears them, so blocks stay marked until a save or an edit of that block.
   _Fix:_ call `onProblems?.([])` after a successful first turn ("Começar teste"/"Recomeçar").

6. **low** – `e2e/tests/canvas.spec.ts:126-134` (criterion 15 not fully met).
   - There is no 100-step flow test ("opens and drags without errors").
   - "Reload with positions kept" is not checked: the test only checks the stored layout's keys
     and that `passo-1` is visible after reload.

   _Fix:_ compare `humano`'s bounding box (or `stored.layout.nodes.humano`) before and after
   reload. Add a test that PATCHes a 100-step flow, opens it, drags one block and checks there
   are no `pageerror` events.

7. **low** – `editor.tsx` (`save`) vs criterion 13 / AD-063 ("a layout-only change does not bump
   `flow_version`"). The web always sends `flow`, so "move a block, Salvar" still bumps
   `flow_version` and audits `flow` + `layout`. The engine is unaffected (`flowVersion` is only
   recorded on new runs), but the audit and AD-063 read as if moving blocks were a layout-only
   change.
   _Fix:_ send `flow` only when `JSON.stringify(cleanFlow(draft.flow))` differs from the loaded
   `cleanFlow(agent.flow)`. Or reword AD-063 to "a PATCH with only `layout`".

8. **low** – `packages/db/src/flow-layout.ts:43` and `apps/web/lib/canvas.ts:207-216`,
   `canvas.tsx:257` (key safety).
   - `STEP_ID` allows `__proto__` and `constructor`. On the server, `nodes[id] = {x,y}` with
     `__proto__` sets the object's prototype: no global pollution, but the position is silently
     lost.
   - On the client, the lookups `out[id]`, `positions[id] ?? auto[id]` and `flow.steps[k]` read
     `Object.prototype` members for a step named `constructor`. That step is then drawn at a
     function instead of a point (`{x: undefined}`). Such ids can only come from the api or the
     Builder, not the UI.

   _Fix:_ build `nodes` with `Object.create(null)` or `Object.fromEntries(...)` on the server, and
   use `Object.hasOwn` in `positionsFor`/`layoutOf`/`at()`. Or have `checkFlow` refuse these
   reserved ids.

9. **low** – `canvas.tsx:258` (criterion 5 "Tab SHALL reach the blocks start first"). The trigger
   comes first in `nodes`, so Tab reaches "Gatilho" before the start block. This is fine if the
   trigger counts as part of the start; otherwise put the start node first.

10. **low** – docs (criterion 16).
    - `.specs/STATE.md` AD-035 item (6) still says "positions stored in the flow JSON". It
      contradicts AD-063 and should be marked superseded by AD-063 for that part.
    - The backlog idea "Passo de fluxo 'Criar negócio'" belongs in the external dashboard
      Backlog, so it cannot be checked from this repo. Confirm it was added.

## Fix pass (2026-12-21)

1. Fixed: a block header focused by keyboard (`:focus-visible`) undoes the clipped pane's scroll and pans to the block at the current zoom (`reveal` in canvas.tsx).
2. Fixed: `names`, the test light and the Builder proposal are kept by value (`useStable`), so the board memo reruns only on real changes; `autoLayout` runs only when a position is missing; a block being dragged keeps its live position through a sync.
3. Fixed: `stepSize` counts the "Nenhum bloco leva a este." and "Escolha para onde vai" lines, the row gap is 44, and "Organizar" uses the measured heights from the board.
4. Fixed: the tester's trail belongs to the flow it was walked in (hidden after an edit), and an answer for a flow edited meanwhile lights nothing.
5. Fixed: a first test turn the api accepts clears the problems shown on the blocks.
6. Fixed in part: the e2e checks every reloaded block is drawn at its stored position. A 100-step flow stays covered by the unit tests (autoLayout, layoutOf caps), not by e2e.
7. Fixed: "Salvar" sends `flow` only when it differs from the loaded or last saved flow, so a move-only save leaves `flow_version` and the flow audit alone.
8. Fixed: `checkFlow` refuses step ids that name an Object.prototype member; `checkLayout` builds `nodes` with `Object.fromEntries`; web and db `sameLayout`/`positionsFor` use `Object.hasOwn`.
9. Kept: the trigger is the board's start, so Tab reaching "Gatilho" first is intended.
10. Fixed: STATE.md AD-035 item (6) now points to `bot_agents.layout` (AD-063). The backlog idea `passo-criar-negocio` exists in the dashboard backlog (state ideia).
