verified_sha: 3c19253cf6b0278a14a62fe8192dcaccda931817

# Review: 37-mobile-drawer

Scope: `86e1e0b..3c19253` plus the uncommitted change (only the plan's `**Review:**` line).

**Verdict: PASS.** No probe confirmed a problem, and no capture row differs in a way the spec does not approve. The request is met: a burger button, a drawer from the left, and swipe gestures to open and close it. Each reply in `## Answers` (Q1-Q6) and each PO condition (1-7) is met in the code and in the running app. The notes below cover small risks, including one Must-never path that the code handles weakly (focus on a resize-close).

## How it was checked

- I read the request, the plan (criteria 1-21, Must never, Answers Q1-Q6, the PO conditions) and the code (`packages/ui/src/{swipe.ts,drawer.tsx,drawer.css}`, `apps/web/lib/nav.ts`, `apps/web/app/{chrome.tsx,base.css,layout.tsx}`, ui-guidelines).
- Unit tests: `@superbaileys/ui` 12/12 pass, `apps/web` `nav` 7/7 pass.
- e2e `E2E_SKIP_BUILD=1 pnpm e2e tests/drawer.spec.ts`: 3 passed (desktop, phone x2). The build is newer than HEAD: `.next/BUILD_ID` 15:28:44, last commit 15:24:52, and the bundle contains "Open menu".
- A throwaway spec `e2e/tests/zz-review-drawer.spec.ts`, now deleted, ran against the e2e compose project's database. That database is throwaway: `down -v` removes it at exit. To get the capture's seven items, I set `users.is_super_admin = true` for ana@e2e.test there with `psql`. I did not touch the dev stack. Screenshots are in `/tmp/review-37/`.
- Capture size: the capture is 590 px wide at a 1.5x scale, so it is 393 CSS px wide, and Safari's visible page is about 695 px tall. I ran 393x695 in dark mode (the capture is dark) and 390x844, both on `/numbers`, the captured page.

## Capture: bottom bar on an iPhone, not kept in the repository (393x695, dark, /numbers, seven items)

| Thing in the capture                                                           | Running app                                                                                                  | Mark                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Top bar: brand logo, rounded square at the left                                | logo at x=52, 32x32 (the burger button is now before it)                                                     | same (position shifted by the approved menu button, criterion 1)      |
| Brand name text "Criador de Tecnologia", bold, white                           | "SuperBaileys", bold, white, not truncated                                                                   | same (the name is seeded brand data, not this feature)                |
| No menu/burger control                                                         | 44x44 "Open menu" burger at x=2, before the brand                                                            | differs - approved (request, criterion 1, Q1)                         |
| Avatar circle with initials ("RM") at the right                                | 44x44 avatar "AN" at x=302                                                                                   | same (the initials are data)                                          |
| Logout icon at the far right                                                   | logout button, 37x37 at x=348                                                                                | same                                                                  |
| Agency switcher (none in the capture: one agency)                              | none in the top bar; in the drawer only when there is more than one agency                                   | same                                                                  |
| Page card (content) under the top bar                                          | page card under the top bar                                                                                  | same                                                                  |
| Bottom bar: glass rounded bar, 73 px, fixed above Safari's toolbar             | no bottom bar; `.app` bottom padding 8px; the page fills the window                                          | differs - approved (Differences from the source, AD-054, criterion 1) |
| Item 1: chat icon + "Conversations"                                            | drawer item 1: chat icon + "Conversations", 48 px, full label                                                | same                                                                  |
| Item 2: contacts icon + "Contacts"                                             | drawer item 2: contacts icon + "Contacts", 48 px, full label                                                 | same                                                                  |
| Item 3: funnel icon + "Sales"                                                  | drawer item 3: funnel icon + "Sales", 48 px                                                                  | same                                                                  |
| Item 4: phone icon + "Numbers", current: tinted box, accent colour, rim border | drawer item 4: "Numbers", `aria-current="page"`, sheet background, rim border, accent colour, thicker stroke | same                                                                  |
| Item 5: robot icon + "Bots"                                                    | drawer item 5 "Bots", 48 px                                                                                  | same                                                                  |
| Item 6: people icon + "Team"                                                   | drawer item 6 "Team", 48 px                                                                                  | same                                                                  |
| Item 7: shield icon + "Admin"                                                  | drawer item 7 "Admin", 48 px                                                                                 | same                                                                  |
| Order of the seven items                                                       | same order (from `navItems`)                                                                                 | same                                                                  |
| Labels run together ("ConversasContatos"), about 50 px per item                | each label in full on a 295 px row, no ellipsis (`scrollWidth <= clientWidth`)                               | differs - approved (the point of the request, criterion 19)           |
| Icons above the labels (stacked column)                                        | icon beside the label (row), like the desktop rail                                                           | differs - approved (drawer layout, criterion 2)                       |
| Accent colour violet/blue                                                      | accent green                                                                                                 | same (the accent comes from the tenant brand, not this feature)       |
| What fits in the window: about 600 px of page between the top bar and the bar  | all 695 px below the top bar (the 52 px top bar starts at y=8)                                               | differs - approved (bar removed)                                      |

The 390x844 run matches the rows above: a 320 px drawer (`min(84vw, 320px)`), items 48 px tall, the last item ending at y=432, the header "`Agência E2E`", and a 44x44 "Close menu".

## Findings

None. No probe confirmed a problem, and every `differs` row is one the spec approves (see the table).

## Notes

- Probe (Q2 and criterion 10, "only a horizontal drag ... opens; a tap stays a tap"): a CDP touch drag right from the brand opened the drawer and left the URL at `/contacts`. A drag left starting on the drawer item "Sales" closed it and stayed on `/contacts`. A 3-step flick right starting on the avatar link opened the drawer and did not navigate to `/profile`. Result: no tap leaked from a drag.
- Must never "focus is lost when it closes": on the resize-close path (window grows past 820 px, criterion 6), `hide()` focuses the menu button, which is then `display:none`, so focus falls to `body`. Read in the code, not probed.
- The agency name appears only inside the drawer, never in the phone top bar (PO condition 5 accepts this). With more than one agency it appears twice: in the heading and in the switcher.
- Tapping a different item navigates by a full load and leaves the drawer open until unload. `pageshow` with `persisted` closes it on a bfcache restore, as criterion 13 asks.
- `viewport-fit=cover` is not set. Without it, iOS reports `env(safe-area-inset-*)` as 0, so the criterion 18 padding does nothing in practice. The plan settled this on purpose.
- In dark mode the scrim (`--scrim: #101a2566`) barely dims the page behind the drawer (screenshot `capture-open.png`). This is a visual note only.
- The DOM holds two `nav aria-label="Principal"` landmarks (rail/top row and drawer). Only one is exposed at a time (the other is `display:none` or in a closed dialog).
- `e2e/tests/drawer.spec.ts` hard-codes ana's six items. It failed in my first combined run only because my throwaway spec had made ana super-admin (seven items). Run alone, it passes.
