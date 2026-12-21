# packages/ui

Shared React components of the panel (AD-054), consumed by `apps/web` as TS source. Today:
`Drawer` (`src/drawer.tsx`, a modal side panel from the left with swipe gestures) and its pure
gesture rules (`src/swipe.ts`). Styles in `src/drawer.css`, exported as
`@superbaileys/ui/drawer.css` and imported once in `apps/web/app/layout.tsx`. The rest of the
panel's components still live in `apps/web/app` (`ui.tsx`, `visual.tsx`, `keys.tsx`).

## Rules that bind it

- AD-054 - the shape of a component here: `.tsx`, pure rules in a `.ts` with tests, `.css` with only
  the `base.css` tokens, `react` as a peer dependency
- AD-037 - the UI guideline [ui-guidelines](../../.specs/ui-guidelines.md) (Phone navigation, Focus)
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/ui test` - vitest on the pure rules (`test/swipe.test.ts`)
- The drawer in a browser: `pnpm e2e tests/drawer.spec.ts` (phone and desktop)

## Do not

- Do not put a gesture threshold or rule in the component: it belongs in `swipe.ts`, with a test
- Do not use a raw colour: tokens come from `apps/web/app/base.css`
- Do not import app code (`apps/web/lib`, the api client) here
