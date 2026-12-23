verified_sha: a3723fb53050c86cb09c28e9fbf89e7e739726b1
fix_pass_sha: 803cfe485c2b7e2c5af570c15f281b1d53cec12d

# Review: Flow editor as a full-page canvas

**Verdict: not ready - 1 high, 3 medium, 4 low.** The two requests are met on the main path: the canvas
fills the window, navigation, tools and keys work, and every bar has dividers between its groups, at
1280x800 and 390x844, light and dark. But the builder's proposal is drawn on a board 0 px high, so an
admin is asked to apply a change they cannot see (finding 1).

Checked by reading the diff and driving the running production build with Playwright. States the data
does not have (the builder's proposal and storing, a person who cannot manage, a failed load) were
stubbed in the browser. Not checked: a real builder turn and its load after a successful apply,
trackpad pinch, a real Mac, browsers other than Chromium.

## Findings

1. **High - the builder's proposal is invisible on this page (criteria 4, 21).** `.page.fe .cv-board`
   (`canvas.css`) makes every board absolute with `inset: 0`, also the read-only one, whose parent
   `.cv-embed` has no height. The board gets 0 px and hides its overflow.
   - Probe: a stored builder session with a proposal for this flow, "Create with AI", "See on the canvas",
     1280x800. Returned: `.fe-proposal .react-flow` is 1280 x 0; its 3 blocks exist and none is
     painted. Still so after 4.5 s.
   - Same at 390x844: board 390 x 0. Same for a proposal of another flow, which opens in a dialog:
     board 586 x 0, with the zoom buttons over the dialog's title.
2. **Medium - Delete on an arrow that an undo took away says "Arrow removed" and loses the redo
   (criteria 14, 15; must never: work lost by a key).** `arrow` in `board.tsx` is not cleared when its
   arrow leaves the flow, and `disconnect` always returns a new flow, so an empty edit is recorded.
   - Probe: draw `pedido -> fim`, click the arrow, Ctrl+Z (arrow gone, Redo enabled), Delete.
     Returned: "Arrow removed. Undo", Redo disabled: the drawn arrow cannot be brought back.
3. **Medium - from 821 px to about 1000 px the tools go past the left edge while a panel is open
   (criterion 9, "no bar ... past the edge", which names only 390x844).** The bar is centred in what the panel
   leaves, without a limit.
   - Probe: open a block, read the box of `.fe-tools`. Returned: left -58 at 821, -52 at 834 (a
     tablet), -19 at 900, 43 at 1024. At 834 "Add block" is off the screen.
4. **Medium - who cannot manage gets no menu on a block (criterion 20: opening works "by key, menu and
   button").** `ask()` returns for `blocks` without `canManage`, after `preventDefault`, so the "Open
   block" item that `askedItems` prepares for them is never shown.
   - Probe: `canManage: false`, right click on `menu`. Returned: 0 menus open, and no browser menu
     either; the canvas menu opens. Click still opens the block.
5. **Low - who cannot manage sees an empty floating bar at the top right (criterion 2).** `.fe-actions`
   is drawn with nothing in it.
   - Probe: `canManage: false`, 1280x800, screenshot. Returned: a blank white sliver about 14 px wide.
6. **Low - duplicating or pasting at the far corner freezes the page (bounds).** In `pasteBlocks` the
   `while` that looks for a free place never ends once `clamp` holds both x and y at `COORD_MAX`.
   - Probe: a stored layout with a block at (100000, 100000), focus it, Ctrl+D. Returned: the page does
     not answer in 8 s. The same at (99000, 99000) duplicates. Hard to reach by hand.
7. **Low - a new block shows the errors of a removed one (criterion 5, "invalid" told apart).** Problems
   are kept by step id, and `newStepId` gives the id again. The old editor kept them the same way.
   - Probe: add an empty Menu (`passo-1`), save (refused), Delete, add a Message. Returned: the new
     `passo-1` says "Incomplete step." before any save.
8. **Low - an undo of a move keeps the test's light (criterion 15, "an undo SHALL also clear").**
   `showBoard` clears it only when the flow changed.
   - Probe: start a test (2 blocks lit), move a block, Ctrl+Z. Returned: still 2 lit. The light is
     still true, since the flow is the same: fix the code or the criterion.

## Notes

- Copy, paste and select all have no button, so a touch screen without a keyboard has only "Duplicate"; criterion 16 is met by the keys.
- Esc with the cursor in the palette's search box does not close the palette; criterion 19 (never in a field) allows it, criterion 18 reads otherwise.
- In 821-1000 px the message bar ("Arrow removed. Undo") covers the start of the open panel's title.
- The header's "Active" and "Delete flow" are not blocked while the builder stores; only saving and edits are. Not probed.
- `leaving.current` stays true after a confirmed leave; a page restored by the browser's back cache would not ask again. Not probed.
- Two picks in the same select within one second join into one undo step, as typing does (`typedField`). Not probed.
- Comments in `board.tsx`, `canvas.css` and `lib/shortcuts.ts` cite AD-119; the decision is AD-121.
- Held when tried: presence beat; wheel, Ctrl + wheel, Space, middle button and Hand over a block; box and Shift selection; group drag as one undo; duplicate, paste, remove with "Undo"; arrow dropped on nothing and on a block; "+" on an arrow; the 100-step limit.
- Held when tried: Ctrl+S commits a chips word, then does nothing with nothing to save; a settings-only save sends no `flow` or `layout`; keys do nothing in Settings, over a proposal, while the builder stores, or to edit without permission; the leave question on the back button; the failed load with its way back.
