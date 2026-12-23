# Mobile navigation drawer

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. While the drawer is open at 390x844, the page behind it does not scroll. The phone e2e project checks this by attempting a scroll and asserting that `scrollY` is unchanged. 2. The drawer pads its content by `env(safe-area-inset-top/bottom/left)`, and the viewport meta includes `viewport-fit=cover` if the app does not already set it. 3. Every drawer item and "Close menu" is at least 44 px tall. Labels show in full at 390 px wide, with no ellipsis for the seven current items. 4. A tap with no movement on a top-bar control does what it does today, and an e2e test covers one such tap (for example the avatar). 5. On a phone, the drawer shows the current agency's name even when the agency switcher is hidden. 6. The 40% and 0.4 px/ms values are exported constants in `packages/ui/src/swipe.ts`, and the unit tests reference them. 7. The UI text is exactly "Open menu", "Close menu" and "Menu" (Portuguese). Code, comments, docs and AD-054 are in English." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** PO condition 2, `viewport-fit=cover`: not set. With it every screen (not only the drawer) would draw under the notch and the home indicator; the drawer pads by `env(safe-area-inset-*)`, which is correct with or without it (criterion 18)
**Review:** sent at 3c19253 - fresh reviewer sub-agent on `86e1e0b..3c19253`; verdict: PASS, no findings; five `differs` rows against the old-layout capture, all approved by the spec (see review.md)
**Fix pass:** done - no changes needed (no findings); notes left as notes in review.md
**Side effects check:** all rows of `docs/side-effects.md` walked against `86e1e0b..HEAD` - applied: screen or control (every top bar at 390x844 and 1280x800, `drawer.spec.ts` on both projects, screenshots checked), copy ("Open menu", "Close menu", "Menu"), dependency (`@superbaileys/ui` workspace dependency of web, `react` peer, `pnpm build` green; the Dockerfile copies the whole repo), docs, deploy (the `main` run after the merge); no route, access rule, table, migration, queue, env var, error code, realtime, WhatsApp behaviour, contact data, log line or paid service; decisions: AD-054
**Docs check:** re-read `apps/web/AGENTS.md`, `docs/patterns/web.md`, `.specs/ui-guidelines.md`, `packages/ui/AGENTS.md`, `e2e/AGENTS.md`, `docs/architecture.md`, README package list, root `AGENTS.md` - all updated for `packages/ui` and the phone drawer; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 1 - H1 Safari's Back swipe may take a left-edge touch (leaving the page, or cancelling a drag without a clean end), and a page restored from bfcache could show a half-dragged drawer over an inert page: the top bar is the documented opening swipe (the 24 px edge is best effort), any drag ends closed-or-open on `touchcancel`, `pagehide`, `visibilitychange` and a lost touch, and `pageshow` (bfcache) closes the drawer (criterion 13, new Must never rows)

## Problem

On a phone (390x844, the `phone` e2e project, and Renato's iPhone in Safari) the panel shows its
main navigation as a fixed bar at the bottom of the screen. A user who manages the team and is a
super-admin gets seven items there (Conversations, Contacts, Sales, Numbers, Bots, Team, Admin):
each label gets about 50 px, the labels run into each other ("ConversasContatos" in the capture),
the bar takes 73 px of every screen and sits right above Safari's own bottom toolbar, and every
new area (the phase-2 builder and canvas are queued) makes it worse. Who pays: every agent and
admin who works from a phone. Evidence: Renato's request (2026-12-21 06:24 UTC) "in the mobile menu,
make a drawer with a burger icon and gestures, since there are MANY menus down there" (translated), with the iPhone capture
below.

When this ships, a phone shows no bottom bar: a menu button in the top bar opens a drawer from the
left with every item, its full label and the agency switcher; a swipe opens and closes it, and
tablet and desktop layouts stay as they are.

## Must never

| Must never                                                                                                                            | Mechanism                                                                                                                                                                                                                                                          | Criterion |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A navigation item the user had on the phone becomes unreachable                                                                       | one list `navItems(me)` (`apps/web/lib/nav.ts`) feeds the rail, the tablet row and the drawer; unit test per role; e2e taps a drawer item                                                                                                                          | 2, 3, 15  |
| The drawer opens or moves while the user scrolls a page or a board                                                                    | `swipe.ts` locks the axis after 10 px and gives up on a mostly vertical move; an edge touch inside a box scrolled away from its left start is ignored; unit tests                                                                                                  | 9, 10, 11 |
| A desktop or tablet user sees a changed layout                                                                                        | the menu button, the drawer and the gesture listener only act at width <= 820 px (`matchMedia`); e2e desktop asserts the rail and no menu button                                                                                                                   | 6         |
| The page behind an open drawer can be used, or keyboard focus is lost when it closes                                                  | the drawer is a modal native `<dialog>` (`showModal`: inert page, Esc); on every close path focus goes back to the menu button (ui-guidelines Focus 5)                                                                                                             | 2, 4      |
| The phone keyboard pops up when the drawer opens                                                                                      | focus goes to the dialog element, never to a field (ui-guidelines Focus 4)                                                                                                                                                                                         | 5         |
| A swipe meant to open the drawer is taken by the browser (Safari Back) and the guideline told the user to make it                     | ui-guidelines names the top-bar swipe and the button as the ways to open; the edge is not documented as a gesture to rely on                                                                                                                                       | 16        |
| A drawer stays frozen half-open, or open over an inert page, after a cancelled gesture or a page restored from the back-forward cache | every drag ends on `touchend`, `touchcancel`, `pagehide`, `visibilitychange` (hidden) or a `touchstart` with a different finger, settling fully open or closed; `pageshow` with `persisted` closes the drawer; unit tests of the reset and an e2e of `touchcancel` | 13        |
| The page behind an open drawer scrolls (iOS Safari ignores `inert` for touch scrolling)                                               | the document's scroll is locked while the drawer is open; e2e scroll attempt                                                                                                                                                                                       | 17        |
| Drawer content sits under the notch or the home indicator                                                                             | safe-area padding on the drawer                                                                                                                                                                                                                                    | 18        |
| A drawer item is under 44 px tall or its label is cut                                                                                 | CSS min-height and no ellipsis; e2e measures the boxes                                                                                                                                                                                                             | 19        |
| A chat open on the phone loses room or gets a drawer over it by a stray swipe                                                         | the top bar stays hidden in an open chat (as today); the gesture listener ignores touches while the menu button is not rendered visible                                                                                                                            | 11        |

## External behavior

| Behavior relied on                                                                                                                                     | Verified by | Evidence                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Touch events (`touchstart`/`touchmove`/`touchend`/`touchcancel`) reach the page for touches the browser does not take for itself                       | test        | the phone e2e project (`hasTouch: true`) drives the open and close swipes through Chromium's CDP `Input.dispatchTouchEvent` (criteria 8, 9)                                                                                       |
| Safari on iPhone and Android with gesture navigation may take a touch that starts at the screen's left edge for their own Back gesture (`touchcancel`) | doc         | Apple iPhone User Guide, Safari: "swipe right from the left edge" goes back; Android 10+ gesture navigation: back = swipe from either edge. The plan does not rely on the edge: the top-bar swipe and the menu button always work |
| Native `<dialog>` `showModal()` makes the rest of the page inert, closes on Esc (`cancel`) and draws a `::backdrop` whose clicks target the dialog     | test        | `Modal` (`apps/web/app/ui.tsx`) relies on the same since 05; e2e asserts Esc and backdrop close (criterion 4)                                                                                                                     |

## Shape

Reuses the existing `TopBar` (`apps/web/app/chrome.tsx`), its links, `Icon` and the Glass tokens of
`base.css`; the drawer is a native `<dialog>` like `Modal`. The rules that change an outcome run
where vitest reaches: which items a user gets in `apps/web/lib/nav.ts` (`navItems`), and the
gesture decisions (start, axis lock, follow, open or close on release) as pure functions in
`packages/ui/src/swipe.ts`.

1. any page -> `TopBar` (exists) builds its items from `navItems(me)` (new, `lib/nav.ts`) and renders them in the rail / tablet row (> 820 px) as today
2. `TopBar` (exists), at <= 820 px - renders the "Open menu" button (only when `navItems` is not empty) and `Drawer` (door 1) holding the same items, the agency switcher and "Close menu"
3. `useSwipeDrawer` (door 1, `packages/ui`) - document touch listeners feed `swipe.ts` (door 1): start zone, axis lock, drag offset, release decision; the drawer follows the finger while dragging
4. out: the drawer opens or closes; on close focus returns to the menu button; a tapped item navigates (full page load, as the links do today)

```mermaid
flowchart LR
    P[1. TopBar exists] --> N[navItems new]
    N --> R[1. rail and tablet row exists]
    N --> B[2. Drawer door 1]
    T[3. useSwipeDrawer door 1] --> S[3. swipe.ts door 1]
    S -->|follow| B
    B -->|4. close, focus| P
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                                                                                                                                     |
| stored data | nothing to migrate                                                                                                                                                                                                                                                                                                                                                                       |
| readers     | every page that renders `TopBar` (20 files under `apps/web/app`); their props do not change                                                                                                                                                                                                                                                                                              |
| shared code | `TopBar` keeps its signature; the `.topbar nav` rules of `base.css` below 820 px (bottom bar, `.app` bottom padding) are replaced; `packages/ui` stops being a placeholder: `@superbaileys/ui` gains `react` as a peer dependency, `apps/web` gains it as a workspace dependency and in `transpilePackages`. Callers of `UI_PACKAGE` (`grep -rn UI_PACKAGE`): none outside `packages/ui` |

Data: none - nothing stored is read or written. States: the drawer only (no entity):

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Dragging : touch on the left edge or the top bar moves right (axis locked horizontal)
    Closed --> Open : tap menu button
    Dragging --> Open : release past 40 percent or a flick right
    Dragging --> Closed : release short of it, vertical move, touchcancel
    Open --> Closing : touch on the drawer or backdrop moves left (axis locked horizontal)
    Closing --> Closed : release past 40 percent or a flick left
    Closing --> Open : release short of it, touchcancel
    Open --> Closed : Esc, backdrop tap, Close menu, item tap, window wider than 820 px
```

## Surface

None - nothing consumed outside the panel; no api route changes.

## Landing

| One-way door                                                 | Literal shape                                                                                                                                                                                                                                                                                                                                                                          | Alternative rejected                                                                                                                                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. `packages/ui` becomes the home of shared React components | `packages/ui/src/<name>.tsx` (component), `src/<name>.ts` (pure logic, vitest in `packages/ui/test`), `src/<name>.css` exported as `@superbaileys/ui/<name>.css` and imported once in `apps/web/app/layout.tsx`; `react` is a peer dependency; `apps/web` has `"@superbaileys/ui": "workspace:*"` and `transpilePackages: ['@superbaileys/ui']`; styles use only the `base.css` tokens | keep the drawer in `apps/web/app`: the backlog item asks for base components in `packages/ui`, and the queued builder and canvas screens reuse them; a compiled package (tsup) breaks AD-008 (TS source) |
| 2. Phone navigation breakpoint                               | the drawer replaces the bottom bar at `max-width: 820px`, the same breakpoint as today; 821-1060 px keeps the top row, above 1060 px the side rail                                                                                                                                                                                                                                     | a drawer at every width below 1060 px: changes the tablet layout nobody asked about                                                                                                                      |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the menu button and the drawer (P1)

On a phone, the bottom bar is gone and the drawer holds the navigation.

**Acceptance Criteria**

1. WHILE the window is 820 px wide or less and the user has at least one navigation item THEN the top bar SHALL show an icon button labelled "Open menu" (`aria-expanded`, `aria-controls` the drawer) before the brand, and the panel SHALL show no bottom navigation bar and reserve no bottom space for it (the bar in the capture named in `## Sources` is what this replaces)
2. WHEN the user taps "Open menu" THEN the system SHALL slide in, from the left, a modal drawer labelled "Menu" at most `min(84vw, 320px)` wide over a dimmed backdrop, listing every item of `navItems(me)` in the same order with its icon and full label, the current page marked `aria-current="page"`, the agency switcher when the top bar shows it today (more than one agency and no pinned brand), and a "Close menu" button; the page behind SHALL not respond while it is open
3. WHEN the user taps an item in the drawer THEN the system SHALL open that page; tapping the current page's item SHALL only close the drawer
4. WHEN the user taps the backdrop, presses Esc or taps "Close menu" THEN the system SHALL close the drawer and put focus on "Open menu"
5. WHEN the drawer opens THEN focus SHALL go to the drawer itself, not to a field or the agency switcher
6. WHILE the window is wider than 820 px THEN the system SHALL show the side rail (wider than 1060 px) or the top row (821-1060 px) exactly as before, and no "Open menu"; IF the window grows past 820 px while the drawer is open THEN the drawer SHALL close
7. IF the user has no navigation item THEN the system SHALL show no "Open menu" and no drawer
   - a user with no active agency and not a super-admin → no button; a super-admin with no membership → the button, with only Admin
8. The account controls (profile avatar, "Sign out") SHALL stay in the top bar as today

### S2: gestures (P1)

**Acceptance Criteria**

9. WHEN, with the drawer closed, a touch starts within 24 px of the left edge of the window or on the top bar and moves right THEN the drawer SHALL follow the finger, and on release SHALL open IF it was dragged at least 40% of its width or released moving right at 0.4 px/ms or more, and slide back closed otherwise
   - drag 50% → opens; drag 30% slowly → closes; drag 20% at 0.6 px/ms → opens; a `touchcancel` → closes
10. WHEN, with the drawer open, a touch on the drawer or the backdrop moves left THEN the drawer SHALL follow the finger, and on release SHALL close IF it moved at least 40% of its width or was released moving left at 0.4 px/ms or more, and slide back open otherwise; a tap with no move keeps today's tap behaviour (item, backdrop, buttons)
    - move 45% → closes; move 10% slowly → stays open; a `touchcancel` → stays open
11. IF a touch's first 10 px of travel are not mostly horizontal (|dx| <= |dy|) THEN the system SHALL not move the drawer for that touch and the page SHALL scroll as usual; IF the touch starts inside an element scrolled away from its left start (`scrollLeft > 0`) THEN an edge touch SHALL not open the drawer; IF "Open menu" is not shown (wider window, an open chat, no items) or another modal dialog is open THEN touches SHALL not move the drawer
    - 12 px down and 4 px right → ignored; the sales board scrolled right, swipe right from the edge → the board scrolls back
12. WHILE `prefers-reduced-motion: reduce` THEN the drawer SHALL open and close without the slide transition (it still follows a finger)

13. IF a drag is interrupted (`touchcancel`, `pagehide`, the page hidden, a second finger) THEN the drawer SHALL settle at once in the state it had before the drag (closed for an opening drag, open for a closing one), never in between; WHEN the page is restored from the back-forward cache (`pageshow` with `persisted`) THEN the drawer SHALL be closed

### S3: the shared component (P2)

**Acceptance Criteria**

14. The drawer SHALL be `Drawer` in `packages/ui` (door 1) with its gesture rules in `packages/ui/src/swipe.ts`, each rule of criteria 9-11 and 13 covered by a unit test there, the thresholds (40%, 0.4 px/ms, 24 px, 10 px) exported as named constants the tests use, and used by `apps/web` through `@superbaileys/ui`
15. `navItems(me)` SHALL return, in order, Conversations, Contacts, Sales, Numbers (when `canWork`), Bots (team manager and `canWork`), Team (team manager), Admin (super-admin), the same items the top bar showed before; a unit test covers each role
16. The project SHALL record in `.specs/ui-guidelines.md` a "Phone navigation" rule (no bottom bar, drawer at 820 px or less, gestures) naming `Drawer` among the components, naming the top-bar swipe and the menu button as the ways to open (the edge as best effort, since the browser may take it for Back), and the phone e2e project SHALL cover criteria 1-4, 9, 10 and the `touchcancel` case of 13; the desktop project criterion 6

17. WHILE the drawer is open THEN the page behind it SHALL not scroll (a scroll attempt at 390x844 leaves `scrollY` unchanged), and it SHALL scroll again once the drawer closes
18. The drawer SHALL pad its content by `env(safe-area-inset-top)`, `env(safe-area-inset-bottom)` and `env(safe-area-inset-left)`
19. Every drawer item and "Close menu" SHALL be at least 44 px tall, and the seven current labels SHALL show in full (no ellipsis) at 390 px wide
20. WHEN the user taps, with no movement, a control of the top bar (the avatar, "Sign out", "Open menu") THEN it SHALL do what it does today (the avatar opens the profile); only a horizontal drag past the 10 px axis lock moves the drawer
21. WHILE the user has an active agency THEN the drawer SHALL show its name above the items, with or without the agency switcher

## Out of scope

| Excluded                                                                                         | Why                                                                                  |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Visual audit of every screen, drag-and-drop ordering, sidebars, section cards, screen migrations | the rest of backlog item "New screen layout", still queued; they reuse `packages/ui` |
| Drawer on tablets (821-1060 px) or desktop                                                       | not asked; Landing door 2                                                            |
| Moving the profile and "Sign out" into the drawer                                                | the top bar keeps room for them; a later layout feature may decide                   |
| Moving `Modal`, `Tip`, `Icon` into `packages/ui`                                                 | no behaviour change; the next layout feature moves what it touches                   |
| Client-side navigation (no full page load)                                                       | the links are plain `<a>` today on every width                                       |

## Assumptions

| Assumption                 | Chosen default                               | Rationale                                                                          | Confirmed? |
| -------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| Side the drawer opens from | left, menu button at the left of the top bar | the usual place of a hamburger; matches the desktop rail on the left               | y (Q1)     |
| Opening swipe zone         | the left 24 px edge and the whole top bar    | Safari and Android may take the edge for Back; the top bar always reaches the page | y (Q2)     |
| Agency switcher            | moves from the phone top bar into the drawer | it took 36% of the phone top bar                                                   | y (Q3)     |
| Thresholds                 | 40% of the drawer width or 0.4 px/ms         | common values for side drawers                                                     | y (Q4)     |

**Open questions:** none - all resolved or logged above.

## Side effects

| Item              | Applies? | Where                                                                                                                |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| Screen or control | yes      | every page's top bar at 390x844 and 1280x800; e2e (criterion 16)                                                     |
| Copy              | yes      | "Open menu", "Close menu", "Menu"                                                                                    |
| Dependency        | yes      | `@superbaileys/ui` workspace dependency of web, `react` peer; `pnpm build` and the web image                         |
| Docs              | yes      | `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, `docs/patterns/web.md`, `docs/architecture.md`, ui-guidelines, AD-054 |
| Deploy            | yes      | the `main` run after the merge                                                                                       |
| Access            | no       | the same items by the same rules (`navItems`)                                                                        |

## Answers

- Q1 drawer side: "Accept the default. It opens from the left, with the menu button at the left of the top bar. That matches the desktop rail and what people expect from a hamburger menu." - criterion 2 / Assumptions
- Q2 opening swipe zone: "Accept the default: the 24 px left edge (best effort) plus the whole top bar. A plain tap on a top-bar control (avatar, "Sign out", brand) must still act as a tap. Only a horizontal drag that passes the 10 px axis lock opens the drawer." - criteria 9, 11, 20 / Assumptions
- Q3 agency switcher: "Accept. It frees the phone top bar, which is the point of this change. On a phone, the drawer must show the current agency's name where the agent can see it, so they always know which tenant they are working in." - criteria 2, 21 / Assumptions
- Q4 thresholds: "Accept. Keep both values as named constants in `swipe.ts` so they can be tuned after Renato tries it on his iPhone." - criterion 14 / Assumptions
- Q5 must never: "Accept the table and add three rows: The page behind an open drawer scrolls on iOS Safari. [...] Drawer content sits under the notch or the home indicator. Use `env(safe-area-inset-*)` padding. A drawer item has a touch target under 44 px high, or its label gets cut off." - criteria 17, 18, 19 / Must never
- Q6 landing doors: "Accept both." - AD-054

## Differences from the source

| Source shows                  | Product shows                                     | Confirmed  |
| ----------------------------- | ------------------------------------------------- | ---------- |
| a bottom bar with seven items | no bottom bar; the same seven items in the drawer | y - AD-054 |

## Sources

- Renato, 2026-12-21 06:24 UTC, project thread: "and another refactor: in the mobile menu, make a drawer with a burger icon and gestures, since there are MANY menus down there" (translated) - binding - the drawer, the hamburger, the gestures
- capture of the bottom bar on an iPhone (not kept in the repository) - binding - today's phone layout this replaces: the seven items and their labels
- Dashboard backlog item "New screen layout" (ingest 2026-12-21) - binding - first part = drawer component in `packages/ui` and the phone navigation, tested at 390x844; the rest stays queued
