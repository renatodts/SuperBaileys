# packages/ui

Shared React components of the panel (AD-054, AD-056), consumed by `apps/web` as TS source:

- `Drawer` (`src/drawer.tsx`): the phone navigation drawer from the left, gestures in `src/swipe.ts`
- `Modal` (`src/modal.tsx`): the dialog of every screen (native modal `<dialog>`, optional title
  bar with a close button and a footer, focus goes back to the opener)
- `SortableList` (`src/sortable.tsx`): a list or table body reordered by a handle (pointer drag,
  touch, keyboard), one move in flight, `onMove(id, after)`; rules in `src/sort.ts`
- `SidePanel` (`src/side-panel.tsx`): a panel docked on the right of a `.side-panel-host` above
  820 px and a modal sheet at 820 px or less, the same `<dialog>` and state across the switch
- `SectionNav` (`src/section-nav.tsx`): a side list of a page's sections above 820 px, one
  sideways-scrolling row at 820 px or less
- `Card`, `CardSection` (`src/card.tsx`): a titled region with a description and actions

Each has a `.css` file exported as `@superbaileys/ui/<name>.css` and imported once in
`apps/web/app/layout.tsx`. `apps/web/app/ui.tsx` re-exports `Modal` for older imports. The rest of
the panel's components still live in `apps/web/app` (`ui.tsx`, `visual.tsx`, `keys.tsx`).

## Rules that bind it

- AD-054 - the shape of a component here: `.tsx`, pure rules in a `.ts` with tests, `.css` with only
  the `base.css` tokens, `react` as a peer dependency
- AD-037 - the UI guideline [ui-guidelines](../../.specs/ui-guidelines.md) (Phone navigation, Focus)
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/ui test` - vitest on the pure rules (`test/swipe.test.ts`,
  `test/sort.test.ts`)
- In a browser (phone and desktop): `pnpm e2e tests/drawer.spec.ts` (drawer) and
  `pnpm e2e tests/components.spec.ts` (sorting, side panel, section nav)

## Do not

- Do not put a gesture threshold or rule in the component: it belongs in `swipe.ts` or `sort.ts`,
  with a test
- Do not send a reorder as a position: `SortableList` reports the sibling it now follows (`after`),
  and the api answers 409 `order_changed` when that sibling is gone (AD-056)
- Do not use a raw colour: tokens come from `apps/web/app/base.css`
- Do not import app code (`apps/web/lib`, the api client) here
