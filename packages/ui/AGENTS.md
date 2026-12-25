# packages/ui

Shared React components of the panel (AD-054, AD-057), consumed by `apps/web` as TS source:

- `Drawer` (`src/drawer.tsx`): the phone navigation drawer from the left, gestures in `src/swipe.ts`
- `Modal` (`src/modal.tsx`): the dialog of every screen (native modal `<dialog>`, optional title
  bar with a close button and a footer, focus goes back to the opener)
- `SortableList` (`src/sortable.tsx`): a list or table body reordered by a handle (pointer drag,
  touch, keyboard), one move in flight, `onMove(id, after)`; rules in `src/sort.ts`
- `SidePanel` (`src/side-panel.tsx`): a panel docked on the right of a `.side-panel-host` above
  820 px and a modal sheet at 820 px or less, the same `<dialog>` and state across the
  switch; `over` makes it the modal sheet at every size; with `fill` its content fills the height and says what scrolls
- `ChatScroll` (`src/chat-scroll.tsx`): the messages of a chat (AD-133). It follows new ones until the person scrolls up,
  then stays still under a button to the end; when it follows is a pure rule in `src/chat-end.ts`
  With `onLatest` there are newer messages still to load: it never follows, and the button asks for them. `land` puts one message in the middle
- `SectionNav` (`src/section-nav.tsx`): a side list of a page's sections above 820 px, one
  sideways-scrolling row at 820 px or less
- `Card`, `CardSection` (`src/card.tsx`): a titled region with a description and actions
- `FieldGroup`, `Fields`, `WithUnit` (`src/form.tsx`): the layout of every form: groups under a title, labels,
  controls and helps aligned across a row, the unit inside the field
- `Switch` (`src/switch.tsx`): an on/off control (`role="switch"`), optional description and busy
  state; replaces every checkbox of the panel (AD-062)
- `ChipsInput` (`src/chips-input.tsx`): a list of short values as chips, separators per field,
  optional suggestions, restricted picks that keep DB ids, per-chip validation; rules in `src/chips.ts`
- `ComboBox` (`src/combo-box.tsx`): a text box with a list searched while typing, in groups; any text is a value. Rules in
  `src/combo.ts`; `src/place-list.ts` says where a list opens, also for `VariableField`
- `Menu` (`src/menu.tsx`): a button that opens a popover menu of actions and toggles, keyboard
  rules shared with chips (`listMove` in `src/chips.ts`); an item may show its keys (`hint`), be a link
  (`href`), one of several choices (`chosen`) or part of a named `group`; `compact` choices are one row of icons that leaves the menu open.
  `ContextMenu` is the same menu at a point, for a right click
- `Tour` (`src/tour.tsx`): a light over the real screen and a card for each step (AD-117); where the
  card goes and which step is shown are pure rules in `src/tour-place.ts`
- `Skeleton`, `Bone`, `Bones`, `SkeletonTable` (`src/skeleton.tsx`): the shape of what is loading, drawn with
  the real elements and classes (AD-119); the shapes are inert, the word for a screen reader is outside them.
  On a new page or tab (`skeletonsNavigated()`) it stays for at least `SKELETON_MIN_MS` (`src/skeleton-time.ts`, 300 ms and 100 ms):
  who reads data waits for `skeletonsSettled()`. Any other skeleton is never held
- `Toaster`, `toast`, `useToast` (`src/toaster.tsx`): what an action answered, over the page and out of its layout
  (AD-125). One box in the top layer that moves into the modal dialog in front and back; how long, how many and where
  are pure rules in `src/toast.ts`, with the clocks
- `UiTextProvider` (`src/text.tsx`): the few words the components say, English unless the app gives
  its own (`apps/web/app/i18n.tsx` does, AD-084)

Each has a `.css` file exported as `@superbaileys/ui/<name>.css` and imported once in
`apps/web/app/layout.tsx`. `apps/web/app/ui.tsx` re-exports `Modal` for older imports. The rest of
the panel's components still live in `apps/web/app` (`ui.tsx`, `visual.tsx`, `keys.tsx`).

## Rules that bind it

- AD-062 - `Switch` instead of checkboxes, `ChipsInput` for lists, `Menu` for secondary actions
- AD-054 - the shape of a component here: `.tsx`, pure rules in a `.ts` with tests, `.css` with only
  the `base.css` tokens, `react` as a peer dependency
- AD-037 - the UI guideline [ui-guidelines](../../.specs/ui-guidelines.md) (Phone navigation, Focus)
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/ui test` - vitest on the pure rules (`test/swipe.test.ts`,
  `test/sort.test.ts`, `test/chips.test.ts`, `test/combo.test.ts`, `test/tour-place.test.ts`, `test/toast.test.ts`, `test/chat-end.test.ts`) and
  one render test (`test/skeleton.test.tsx`)
- In a browser: `pnpm e2e tests/drawer.spec.ts` (drawer, on the phone) and
  `pnpm e2e tests/board.spec.ts` (sorting); look at the side panel and the section nav by hand

## Do not

- Do not put a gesture threshold or rule in the component: it belongs in `swipe.ts`, `sort.ts`, `chips.ts` or
  `tour-place.ts`,
  with a test
- Do not send a reorder as a position: `SortableList` reports the sibling it now follows (`after`),
  and the api answers 409 `order_changed` when that sibling is gone (AD-057)
- Do not use a raw colour: tokens come from `apps/web/app/base.css`
- Do not import app code (`apps/web/lib`, the api client) here
