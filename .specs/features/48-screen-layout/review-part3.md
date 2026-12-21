fix_pass_sha: 6e0b9741ef73eac577f5f43a3d4f24aeda493f0a
verified_sha: e2a7501

# Review, part 3 (S9, criteria 23-37)

Scope: `git show e2a7501` against its parent (manual Sales card order, AD-064). Judged against
plan criteria 23-37, the part-3 side effects and docs checks in `plan.md`, AD-064 in
`.specs/STATE.md`, `.specs/ui-guidelines.md` (Components 2 and 11, Focus 3) and the existing
`SortableList` (`packages/ui/src/sortable.tsx`), which sets the pattern for drag by handle.

How it was checked: by reading the code. `pnpm --filter @superbaileys/web test` (25 files, 202
tests), `pnpm --filter @superbaileys/ui test` (3 files, 39 tests) and `pnpm -s typecheck` all
pass. The db and api tests and the e2e suite were not run (they need services), so the api
behaviour in criteria 23-33 is checked only by reading the tests, not by running them. Migration
meta: `0040_snapshot.json` `prevId` equals the id of `0039_snapshot.json`. The only table that
differs is `public.deals` (`position double precision not null default 0`, `deals_order_idx`).
The journal entry idx 40 / `0040_deal_position` follows 0039. The backfill partitions by
`stage_id` over every status, ordered `updated_at desc, id desc`, as criterion 23 asks. No
other code inserts into `deals` (only `createDeal` in `deals.ts` and in `ai-crm.ts`), so no new
row is left with the default 0.

## Verdict

Pass with findings. The api side is sound. It places deals at the midpoint and renumbers.
409 and 400 are told apart. A deal of another company answers 409 through RLS. A move inside a
stage writes neither `updated_at` nor audit, and the migration and its meta are consistent. One
finding is major: a card picked with the keyboard is never let go when focus leaves its handle.
Each later render pulls focus back to the handle, so typing in the search box is interrupted.
The card also blocks every pointer drag and holds off the realtime refetch until Esc.
`SortableList` already solves this with `onBlur`. The other findings are minor: a rare deadlock
on renumber, a board refetch that can overwrite a drag in progress, focus lost after Esc or a
refusal across columns, a count in the announcement that leaves out unloaded cards, and test
gaps (the AI tools, criterion 36, a pointer or finger drag across columns, criterion 33's
deferral).

## Findings

1. **major - `apps/web/app/sales/board-drag.tsx:210-215`, `:242-293`: a keyboard pick is never
   cancelled when focus leaves, and the effect then steals focus back.** Only Esc and Tab end a
   key pick. A mouse click elsewhere does not, and neither does a tap or a screen-reader jump.
   The effect at 211-215 has no deps. It runs after every render while
   `drag.mode === 'key'` and calls `el.focus()` whenever `document.activeElement` is not the
   handle. Repro: focus "Mover X", press Space, click the search box, type a letter. The
   `setQ` render moves focus back to the handle, so the search box loses each keystroke after
   the first. This breaks ui-guidelines Focus 3 ("Async results never steal focus"). While the
   pick stays, `dragRef.current` is set, so `onPointerDown` returns early on every handle and no
   mouse or finger drag can start. `active.current` also stays true, so the realtime loop in
   `board.tsx:99-108` defers the refetch with no end (criterion 33). `SortableList`
   (`packages/ui/src/sortable.tsx:344-352`) handles this with an `onBlur` that cancels when
   `relatedTarget` is another element. Its comment explains why a remount blur (null
   `relatedTarget`) must not cancel.
   **Fix:** add `onBlur` on `.card-handle`. When the key-picked card's handle loses focus to
   another element (`e.relatedTarget && e.relatedTarget !== e.currentTarget`), call
   `finish(false)` and announce "Movimento cancelado.". Keep the refocus only for the remount
   after a column change. Use a `refocus` ref that is set by an arrow move and cleared once
   focused, the same as `SortableList`, instead of an effect that runs on every render. Add an
   e2e step: pick, click the search box, type. The text stays typed, and the card is back.

2. **minor - `packages/db/src/deals.ts:543`, `:595`, `:400-405`: the renumber can deadlock with
   a concurrent move in the same stage.** `updateDeal` locks the deal row (`lockDeal`) first
   and the target stage (`FOR UPDATE`) second. The renumber `UPDATE` then needs the row lock of
   every other deal in the stage. Take tx A, which moves X inside stage S and needs a renumber:
   it holds X and S and waits on Y's row. Tx B, which moves Y (also in S) inside S, holds Y and
   waits on S. That is a cycle. Postgres aborts one of them with 40P01 and the api answers 500
   ("Não foi possível mover o negócio."). It is rare because it needs a gap under 1e-9, but the
   comment "The stage's lock serialises moves into it" claims more than the code does.
   **Fix:** take the stage locks before the deal lock. Read the deal's `stage_id` without a
   lock, lock the source and target stages `FOR UPDATE` in id order, then `lockDeal` and check
   that `stage_id` has not changed (retry or 409 if it has). Another option is
   `SELECT id FROM deals WHERE stage_id = $1 ORDER BY id FOR UPDATE` before the renumber, under
   the stage lock, which only narrows the window. Add a db test with two concurrent
   transactions.

3. **minor - `packages/db/src/deals.ts:479`, `packages/db/src/ai-crm.ts:359`, `:395-403`: new
   deals and `mover_negocio` read `topPosition` without the stage lock.** `createDeal` (both of
   them) and the AI `moveDeal` read `min(position)` and write `min - 1` without the stage
   `FOR UPDATE` that `updateDeal` takes. The AI `moveDeal` does not lock the deal row either.
   Two concurrent creates, a create racing a `{stageId}` move, or a create racing a renumber
   (which sets positions to 0..n-1 while the create read an older min) can give two deals the
   same position. They are then ordered by uuid, so the newest deal is not always on top
   (criterion 25). Ties do not break `positionAfter`, which compares `(position, id)` and
   renumbers on a zero gap.
   **Fix:** lock the stage row inside `topPosition` (or in a small `lockStageTop(tx, stageId)`
   used by all three callers) before it reads `min(position)`. In `ai-crm.ts` `moveDeal`, lock
   the deal row too.

4. **minor - `apps/web/app/sales/board.tsx:78-88`, `:111`; `board-drag.tsx:101-106`, `:145`,
   `:163`: a refetch already in flight or not deferred can overwrite a drag in progress.** The
   realtime handler defers only the refetches it schedules. Several others call
   `setBoard(await api('/board'))` with no regard for `cardBusy`: a `load()` already running
   when the pick starts (the 300 ms search debounce, a filter change, the first load), the
   reconnect callback (`() => void load()`, line 111), and "Carregar mais" (`more`). When one
   resolves mid-drag, the dragged card jumps to its server spot. `d.origin` is stale by then,
   so Esc or a refusal puts back an older board (for example, it drops the page "Carregar mais"
   just added).
   **Fix:** in `load()` and `more()`, skip `setBoard` while `cardBusy.current` is true and set a
   "dirty" flag. Run `load()` once from `finish` (after the PATCH settles, or on cancel) when the
   flag is set. Gate the reconnect callback the same way.

5. **minor - `apps/web/app/sales/board-drag.tsx:136-176`: Esc or a refused drop after a move to
   another column leaves focus on `<body>`.** `setBoard(d.origin)` sends the card's `<li>` back
   to its first column, and React remounts it in the other `<ol>`. `update(null)` has already
   run, so the refocus effect no longer fires. The keyboard user loses their place. Criterion 35
   says Esc puts the card back, and Focus 1 says focus goes where the work continues. The e2e
   Esc step stays in one column, so it does not catch this.
   **Fix:** after a revert in key mode, refocus `[data-card-handle="<id>"]` once React has
   rendered it, through the same refocus ref proposed in finding 1. Extend the Esc e2e step:
   ArrowRight, then Esc, then `toBeFocused()`.

6. **minor - `apps/web/app/sales/board-drag.tsx:238`: "posição i de n" counts only the loaded
   cards.** `say` passes `stage.items.length`. A stage with more than 50 deals has only its
   first page loaded, so the board reads "posição 3 de 50" while the column header shows 120.
   **Fix:** use `stage.count` for n. Keep `index + 1` as it is (it is exact for the loaded
   prefix). If the end of a loaded page has to be distinguished, say "de pelo menos n" instead.

7. **minor - tests for criteria 25, 27, 33, 34, 36 and 37 are missing or thinner than the
   plan's side effects line claims.**
   - Criteria 25 and 27, AI half: no test checks that `criar_negocio` lands on top or that
     `mover_negocio` lands on top of the new stage. `grep position` finds nothing in
     `apps/worker/test/bot-ai.test.ts` or `apps/api/test/ai-api.test.ts`.
   - Criterion 34, "in any column": the only pointer and finger drag in `e2e/tests/board.spec.ts`
     stays in one column. Nothing drags across columns by mouse or finger. The refused-move test
     uses the keys, so the mouse path's revert and the generic "Não foi possível mover o
     negócio." message (any non-409 error) are untested.
   - Criterion 36: edge auto-scroll has no e2e test, sideways or inside a column. It matters
     most on the phone. There each column is about one screen wide, so a finger can only reach
     another column through the sideways scroll. `.kanban` also has
     `scroll-snap-type: x proximity` (`sales.css:46`), and small `scrollLeft` steps can fight
     with snapping. Not verified here.
   - Criterion 33: the api test checks that the event is published. Nothing tests that the
     board holds its refetch while a card is held, or that it refetches after the drop.

   **Fix:** add a worker or api test for the two AI tools' positions. Add an e2e test at both
   sizes that drags a card by mouse or finger from column 0 into column 1 between two cards. On
   the phone, that means holding the finger near the right edge until column 1 scrolls in.
   Assert the PATCH body `{stageId, after}`. Add a mouse-drop variant with a routed 500 that
   expects the card back and "Não foi possível mover o negócio.". If snapping blocks the
   sideways auto-scroll, set `scroll-snap-type: none` on `.kanban` while
   `html.sortable-dragging` is on.

8. **nit - `.specs/features/48-screen-layout/plan.md:168`: the migration note understates its
   locks.** "no lock beyond the column add" is not accurate. The backfill `UPDATE` rewrites
   every `deals` row, holding row locks and bloating the table. The plain `CREATE INDEX` takes a
   SHARE lock that blocks writes to `deals` until it is built. It is harmless at today's sizes,
   but the note should say so.
   **Fix:** reword it to "rewrites every deal once (backfill) and builds an index without
   CONCURRENTLY; deal writes wait for both".

9. **nit - `packages/db/src/schema.ts:634`: `deals_board_idx (stage_id, status, updated_at)` is
   no longer used.** The board and the stage pages now order by `position, id`. The contact list
   orders by status and `updated_at` but filters on `contact_id` (its own index). The old index
   only costs writes now. Also, `positionAfter` and `topPosition` filter on `stage_id` with no
   status filter, so `deals_order_idx` serves them only through its leading column.
   **Fix:** drop `deals_board_idx` in a later migration, or in 0040 if it has not been deployed
   yet.

10. **nit - `packages/db/src/deals.ts:354-359`: `POSITION_EPSILON` is absolute.** Positions go
    down by 1 for each new deal. At magnitudes above about 2^23 (about 8.4M), one ulp of a
    double is larger than 1e-9. A midpoint could then round onto a neighbour without
    triggering the renumber. This is unreachable in practice. **Fix (optional):** test
    `mid <= before || mid >= next` instead of the absolute gap, or use a relative epsilon.

11. **nit - `docs/user-guide.md:61-62`: the new sentence makes line 62 much longer than the
    wrapped lines around it.** **Fix:** re-wrap the paragraph to the file's width.

## Criteria

| #   | Met                                                                                                                  | Tested                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 23  | yes (backfill by stage over every status, `updated_at desc, id desc`)                                                | db test runs the migration's UPDATE                          |
| 24  | yes (`getBoard`, `listDeals ?stageId=` order by `position, id`)                                                      | api test (open only; other status filters not tested)        |
| 25  | yes, with a race (F3)                                                                                                | api test for a person; AI `criar_negocio` untested (F7)      |
| 26  | yes (no `updated_at`, no audit)                                                                                      | api test                                                     |
| 27  | yes                                                                                                                  | api test; AI `mover_negocio` untested (F7)                   |
| 28  | yes; possible deadlock (F2)                                                                                          | api test (1e-12 gap)                                         |
| 29  | yes                                                                                                                  | api test                                                     |
| 30  | yes (deleted, other stage = 409; itself = 400)                                                                       | api test                                                     |
| 31  | yes (RLS hides the sibling, so 409)                                                                                  | api test (ana -> company W deal)                             |
| 32  | yes (unchanged)                                                                                                      | existing tests                                               |
| 33  | api yes; board deferral leaks (F1, F4)                                                                               | event only (F7)                                              |
| 34  | yes, within and across columns                                                                                       | e2e within a column only; refusal by keys with 409 only (F7) |
| 35  | mostly; no cancel on blur, focus stealing (F1); focus lost after Esc across columns (F5); n counts loaded cards (F6) | e2e: pick, ArrowRight, Home, drop, Esc in one column         |
| 36  | code present (`tick`, `autoScrollStep`)                                                                              | unit only; no e2e; phone snapping not verified (F7)          |
| 37  | likely                                                                                                               | e2e at both sizes, finger within one column only (F7)        |

Docs: ui-guidelines Components 11, README Sales, `docs/user-guide.md`, `docs/decisions.md` and
STATE AD-064 match the code, apart from F8 (the plan's migration note) and F11 (line wrap).
AD-064's "renumbers the stage 0..n-1" leaves the moved deal out of the renumber and then places
it, which is consistent with the code.

## Fix pass

- F1 fixed: `onBlur` on the handle puts a picked card back when focus goes to another element
  (a remount on a column change blurs with no next target and is ignored); the refocus effect
  runs once per move through a `refocus` ref. e2e: pick, move, click the search box, type.
- F2, F3 fixed: `lockStage` in `deals.ts`; `updateDeal` locks the target stage before the deal
  (409 `order_changed` if the deal changed stage in between), and `createDeal`, `criar_negocio`
  and `mover_negocio` lock the stage before `topPosition`.
- F4 fixed: `load` drops a board that lands while a card is held and retries 200 ms later;
  "Carregar mais" does nothing while a card is held.
- F5 fixed: Esc and a refused key drop focus the card's handle again.
- F6 fixed: "posição i de n" uses the stage's total.
- F7 partly: e2e for a mouse/finger drag to another stage that fails (generic error, card back,
  `stageId` sent); worker test checks the AI deal is first in its stage after `criar_negocio` and
  `mover_negocio`. Edge auto-scroll and the deferred refetch stay without an e2e.
- F8 fixed in the plan's side-effects note. F11 reflowed.
- Not fixed: F9 (`deals_board_idx` kept; dropping it is a separate migration once the query
  plans are measured), F10 (absolute epsilon, positions stay small in practice).
