verified_sha: 49e9e4ebbbcbac287b75f755ad28b34df3a8b6bf

# Review: 82-settings-page

**Verdict: approved with fixes.** Fix 1 before the merge: a press on a list row does not open it. No
access escape was found, no action of the Inventory is missing, and every tab starts clean when the
company or the tab changes. Reviewed: `git diff 60d6b8d..HEAD`, 2026-12-22. Run by the reviewer:
`tsc --noEmit` (clean), `vitest run` in `apps/web` (468 passed), and two throwaway Chromium pages
outside the repository (1 and 5). The running app was not opened and e2e was not run, because another
e2e run was using this checkout. So the approved artboards were not compared row by row, and layout
claims come from reading the code.

## Findings

### 1. high - a press on a row, anywhere but its chevron, does nothing

- Where: `apps/web/app/settings-page.css:237` (`.row-open::after`), with `apps/web/app/base.css:161`
- Criterion: 7
- What fails: the row is covered by the chevron button's `::after`. `button:active` gets
  `transform: scale(0.97)`, which makes the button the containing block of that `::after`. On press
  the cover shrinks to the button, the release lands on the row, and the browser sends the click to
  the `tr`. The row shows a hand cursor and then ignores the press, on every list of Settings.
- Probe: the real `base.css`, `settings.css` and `settings-page.css` with one row, pressing on the
  name. At 1280x800 (0, 30, 120, 250 ms) and 390x844 (the same, and a tap) the button got 0 clicks
  and the click target was `TR`. With `transform: none` on `:active`, all of them opened it.
- Why e2e misses it: every test clicks the button at its centre.
- Fix: `.page.settings .row-open:active { transform: none; }`, and an e2e that clicks the name.

### 2. medium - Agency > Companies says "Loading" for ever when the list fails

- Where: `apps/web/app/settings/settings.tsx:89` (`reloadCompanies`), `companies.tsx:28`
- Criterion: 7 ("Loading, empty and failed lists say so")
- What fails: the error is swallowed, `companies` stays null, and `Rows` gets no `failed` or
  `onRetry`. A 500 on `/account/companies` leaves "Loading..." with no way to try again. In People
  the same failure silently hides "Add to company" and can hide "All companies".
- Fix: keep a `companiesFailed` flag in the view and pass it with `onRetry` to `Rows`.

### 3. medium - a one-time link is lost when the category changes

- Where: `apps/web/app/settings/settings.tsx:81` (`link` is page state), `menu.tsx:28` (full page
  links), `people.tsx:108` (`window.location.reload()`)
- Criterion: 6 ("a one-time link stays until the person closes it")
- What fails: invite somebody in People, then open Service to put them in a queue before copying the
  link. The page loads again and the link is gone. In the old Team page Queues was a tab, so the link
  stayed. It is also lost when a master changes their own access while a link shows. The way out is
  a new invitation or a new password link.
- Fix: ask before leaving while a link is open (`beforeunload`, and before the reload), or move
  between categories without a page load and keep the link above them. Do not store the token.

### 4. medium - the panel in Agency > Masters removes from a company that is not on screen

- Where: `apps/web/app/settings/settings.tsx:132` (`companyId = isExtra ? null : chosen`),
  `people.tsx:232` and `:251` (`here`, `removeHere`)
- Criterion: 8, 12; Must never "changes one company thinking it is another"
- What fails: Agency has no picker, but `companyId` is still the remembered company. A master who is
  also a member of it gets "Remove from the company" in the panel, with no company in the label. Only
  the question names it. Which company it is depends on the last picker used on any page.
- Fix: `companyId` null when the category has no `company`.

### 5. medium - "Add to company" gives access on one arrow key

- Where: `apps/web/app/settings/people.tsx:317`
- Criterion: 8; accessibility (WCAG 3.2.2)
- What fails: the select acts on `change`. With it closed and focused, Arrow down picks the first
  company and sends the request, so a keyboard user cannot reach the second company without first
  giving access to the first one. The old form had an "Add" button.
- Probe: the same select in Chromium on Linux; one Arrow down fired `change` with the first option.
- Fix: keep the choice in state and add an "Add" button beside it.

### 6. medium - the buttons of an invitation do not name it

- Where: `apps/web/app/settings/people.tsx:503` ("New link") and `:507` ("Cancel invitation")
- Criterion: 7 ("Every row action has a name with its item")
- What fails: with five invitations a screen reader lists five equal "Cancel invitation" buttons.
- Fix: an accessible name with the e-mail; `ConfirmButton` needs a prop for it.

### 7. medium - the brand preview can show an old agency logo for up to a year

- Where: `apps/web/app/settings/brand.tsx:113`
- Criterion: 15 ("the logo a visitor would see, the agency's included")
- What fails: the preview asks for `/api/branding/logo/<agency>` with no `?v=`. The api answers
  `max-age=31536000, immutable` (`apps/api/src/branding-routes.ts:76`), and everywhere else the
  address has the version (`packages/db/src/branding.ts:111`). Open the brand of a company without a
  logo, change the agency's logo, open the company again: the browser may still draw the old one.
  Read in the code, not probed. Also, when the agency has no logo the image fails with a 404 and the
  preview drops the product's emblem, which a visitor would see.
- Fix: a master can read the versioned address from `/account/branding`. For a company admin, the api
  would have to return the inherited logo, which the plan excludes; until then, add a value that
  changes on each page load.

### 8. low - the address has no company until the person changes something

- Where: `apps/web/app/settings/settings.tsx:123` (`remember` runs only on a change),
  `brand.tsx:86` (reload after Save), `menu.tsx:28`
- Criterion: 6
- What fails: (a) open `/settings/brand` on company A, pick B in another browser tab, save in the
  first: it saves A, as it should, but opens again on B. The old page named the company in the
  address. (b) A link to `?company=B` is not remembered, so the next category opens on A.
- Fix: write the address once the company is known, and carry `company` in the menu's links between
  categories that work in a company.

### 9. low - the panel stays open on somebody who left the list

- Where: `apps/web/app/settings/people.tsx:89` (`current` is looked up in the whole list)
- Criterion: 8
- What fails: an admin of A and B, in A, removes an attendant who also works in B. The row goes, but
  the panel stays with only the e-mail in it.
- Fix: close it when the person is no longer in the rows shown.

### 10. low - focus is lost in Platform > AI

- Where: `apps/web/app/settings/platform-ai.tsx:89-107`
- Criterion: 16; ui-guidelines Focus 1
- What fails: opening a part, or going back, removes the focused button and focus falls to the page,
  so a keyboard user starts again from the top. The way back is named only "AI", like the tab.
- Fix: focus the part's title on open and its row on return; name the button "Back to AI".

### 11. low - criteria with no test that asserts them

- `e2e/tests/settings.spec.ts`, `apps/web/test/settings.test.ts`
- 12: adding a master and cancelling or renewing that invitation. It was the critical point of the
  break round; only the presence of "Add master" is tested.
- 8: "Agency master" on and off, the password link from the panel, the reload after changing one's
  own access.
- 15: the failure of one of the two requests, and the logo of the preview.
- 5: the drag that closes the drawer, and that the edge opens the main menu and not this one.
- 1: the order with Platform (`toHaveLength(6)` only).
- 7: a failed list, which would have shown finding 2.

## Notes

- `plan.md` has no `**Docs check:**` or `**Side effects check:**` line, which `AGENTS.md` rules 3 and
  4 ask for before the review.
- The AD-102 row of `.specs/STATE.md` has one column fewer than the others: the reason is missing, so
  its status and date sit under the wrong titles.
- `.domain-card` keeps `margin-top: 24px` inside a grid that already has an 18 px gap.
- Comments in `apps/api/src` still say "Admin › AI" (`routes.ts:158`, `ai-admin-routes.ts:25`,
  `ai-mcp-routes.ts:36`).
- The CSS classes removed from `settings.css` have no user left. `quiet`, `danger-quiet`, `two-lines`
  and `apart` are used only in Settings, and `.button.primary` only in the brand preview.
- On a company's own domain `isMaster` is false: no Agency, no "All companies", no "Agency default".

## Inventory

| Before                                   | Reachable now, by the same roles                                         |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Companies: add, rename, archive, restore | yes, master                                                              |
| People: every action                     | yes; adding as company admin takes two steps (add, then change the role) |
| Invitations: cancel, new link            | yes; those of masters in Agency > Masters                                |
| Queues, Quick replies                    | yes; delete is inside the dialog                                         |
| Brand, domain                            | yes                                                                      |
| Agencies, people by e-mail, AI, version  | yes; an agency's domain moved from the row to its panel                  |
| Both audit logs                          | yes                                                                      |
| My profile                               | yes; name and language now share one Save                                |

## Criteria

"Read" means checked in the code only. e2e tests named here were read, not run.

| #   | Result  | Evidence                                                                                                              |
| --- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | met     | `settings.test.ts` "follow what the person can manage"; one line before the first of Agency and Platform, read        |
| 2   | met     | `nav.test.ts`; e2e "an attendant has one page"                                                                        |
| 3   | met     | `settings.test.ts` "open on the first one", "know their own addresses"; guard in `[section]/page.tsx`                 |
| 4   | met     | `settings.test.ts` "the old addresses"; a search found no link to the old pages                                       |
| 5   | met     | e2e "the menu opens each category"; the drag is `Drawer`'s own and `canSwipe` is false, read                          |
| 6   | not met | findings 3 and 8; address, reload, empty state and clean tabs are right                                               |
| 7   | not met | findings 1, 2 and 6                                                                                                   |
| 8   | partly  | roles and lists: `settings.test.ts` "the people of a company"; findings 4, 5 and 9                                    |
| 9   | met     | e2e `accounts.spec.ts` "Invite person", `settings.spec.ts` "a master changes a person's roles"                        |
| 10  | met     | `settings.test.ts` "the invitations of a list"; `useInvitations`, read                                                |
| 11  | met     | e2e `accounts.spec.ts` "companies list"; pickers follow through `router.refresh()`, read. Failure: finding 2          |
| 12  | met     | read; the panel has finding 4, and there is no test (11)                                                              |
| 13  | met     | `AuditList`, read                                                                                                     |
| 14  | met     | e2e `queues.spec.ts`, `inbox-tools.spec.ts`; numbers and bot link in the dialog, read                                 |
| 15  | partly  | finding 7; reset order (logo, then name and colour) and the reload after a failure are right, read                    |
| 16  | met     | e2e `accounts.spec.ts`, `ai-tools.spec.ts`, `mcp.spec.ts`; focus: finding 10                                          |
| 17  | met     | e2e `english.spec.ts`, `inbox-tools.spec.ts`, `settings.spec.ts`                                                      |
| 18  | not run | both catalogs have the same keys (`tsc`); the sideways scroll is asserted by e2e "every tab fits the screen", not run |
