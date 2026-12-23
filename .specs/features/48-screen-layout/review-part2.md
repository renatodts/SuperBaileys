verified_sha: c8cac1a430264d0528b81afa551adb3b695b07d3
fix_pass_sha: f24457670dfa1797e03eb152edb4ddb677117ce6

# Review, part 2 (S5-S8, criteria 14-22)

Scope: `git diff origin/main...HEAD` (6d93e94, c8cac1a); no uncommitted changes. Judged against
the request (`/home/user/request.txt`), plan criteria 14-22, the `## Answers` (Q5 binds S8), the
`## Must never` rows, `experience.md` and the published prototype it cites
(J6aoeTC1roE2CgKzZmsTfU), and the two 390x844 captures in `evidence/`.

How it was checked: a throwaway Playwright spec (`e2e/tests/zz-review48.spec.ts`, deleted after
the run) through `E2E_SKIP_BUILD=1 pnpm e2e -g rev48`, 12/12 passed, at 1280x800 and 390x844 on the
seeded e2e stack (its own compose project, removed on exit). Screenshots in `/tmp/rev48`. No data
stubbed; no database copy needed. Logged in as `ana@` (screens), `mara@` (Team) and `sara@` (Admin).

## Verdict

Pass with findings. S5-S8 are built, and the Q5 answer holds on the phone header. Nothing in this
part touches money, stock, deal positions or the api. The findings are small screen issues:

- criterion 22: a click outside the menu does not give focus back to "More options"
- the new card-title CSS also changes Team › Companies and Admin › Agencies, which the plan
  leaves out of scope (two `differs` rows per capture)
- the phone contact page puts "Fields" first, which goes against the approved prototype's order
  and pushes "Service" off the first screen.

## Findings

1. **Criterion 22: a click outside "More options" closes the menu but focus does not return to
   the button.** Probe: at 390x844, on `/?c=<secondConversationId>` and the other two seeded
   conversations, click "More options", then `page.mouse.click(200, 600)` (message area). Result,
   every time: `menu visible false`, `focused is more false`, and `document.activeElement` is
   `<body>`. Cause: `packages/ui/src/menu.tsx`. The popover's `toggle` handler for light dismiss
   only calls `setOpen(false)`. It never refocuses the button. Only Esc (`close(true)`) does.
   Esc works: the e2e test and the probe both show focus back on the button.
2. **Team › Companies capture (`evidence/team-companies-phone-before.png`): the card title row
   differs.** See the table below. The new rule `.page .ui-card-head h2 { margin: 0 }`
   (`apps/web/app/settings.css`) applies to every `Card` on every page. The plan says Team and
   Admin "only get switches".
3. **Admin › Agencies capture (`evidence/admin-agencies-phone-before.png`): the card title row
   differs.** Same cause as finding 2.

### Capture: Team › Companies, 390x844 (`mara@`, `/team`)

| Thing drawn                                           | Capture                                     | Running screen                                                                     | Result  |
| ----------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------- | ------- |
| Top bar (hamburger, logo, "SuperBaileys", MA, exit)   | as captured                                 | identical                                                                          | same    |
| Page title "Team"                                     | 26 px bold, y≈99                            | identical                                                                          | same    |
| Tabs Companies / People / Invitations / Brand / Audit | two rows, "Companies" selected (white pill) | identical                                                                          | same    |
| Card "Companies" title                                | below the button, own row, y≈293            | same row as the button, top-aligned at y≈261, about 8 px above the button's centre | differs |
| "Add company" button                                  | right, y≈269                                | right, y≈269                                                                       | same    |
| Card height / bottom edge                             | bottom y≈735                                | bottom y≈705 (30 px shorter, from the title row)                                   | differs |
| Company card "Riviera" + "Primary" badge              | label "Company", name, green badge with dot | identical, 30 px higher                                                            | same    |
| "People" / "1"                                        | label and value                             | identical                                                                          | same    |
| "Rename" / "Archive" buttons                          | pill buttons, left                          | identical                                                                          | same    |
| Company card `Outra Empresa`                          | as above, no badge                          | identical                                                                          | same    |
| Spacing between company cards, row heights            | ~12 px gap                                  | identical                                                                          | same    |
| Fits in the window                                    | everything visible, no horizontal scroll    | everything visible, no horizontal scroll                                           | same    |

### Capture: Admin › Agencies, 390x844 (`sara@`, `/admin`)

| Thing drawn                                                               | Capture                       | Running screen                           | Result  |
| ------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------- | ------- |
| Top bar (SA avatar)                                                       | as captured                   | identical                                | same    |
| Page title "Platform administration"                                      | one line                      | identical                                | same    |
| Tabs Agencies / People / IA / Audit                                       | two rows, "Agencies" selected | identical                                | same    |
| Card title "`Agência E2E`"                                                | under "Edit", own row, y≈293  | same row as "Edit", top-aligned at y≈261 | differs |
| "Edit" button                                                             | right, y≈269                  | right, y≈269                             | same    |
| Facts Status ("Active" green badge), Domain "—", Companies "2 / no limit" | first facts row               | identical                                | same    |
| Facts Numbers "1 / no limit", Users "2 / no limit"                        | second facts row              | identical                                | same    |
| Card bottom / "Add agency" position                                       | card ends y≈447, button y≈476 | card ends y≈417, button y≈446            | differs |
| "Add agency" button style                                                 | outlined pill, left           | identical                                | same    |
| Fits in the window                                                        | yes                           | yes                                      | same    |

## Reply Q5 and criteria, as run

- Q5 / criterion 21, phone: `Bia Cliente`, owned by ana. The header shows "Resolve" as the
  primary action, then "More options". The menu reads [Deals, Contact, Transfer, Return,
Mark as read (`menuitemcheckbox`)]. On desktop the same conversation shows [Deals,
Contact, Transfer, Return, Resolve] plus the switch, so nothing is missing and the order
  is kept. Group "`Clientes VIP`" (resolved): "Reopen" is the primary action and the menu holds
  [Group]. Desktop shows [Group, Reopen]. Matches.
- Criterion 14: card titles in DOM order are Fields, Service, Tags, Deals, Conversations,
  Activity. On desktop, Fields is on the left and the other three are stacked on the right,
  which matches. On a phone it is one column, but Fields comes first (see Notes).
- Criteria 15-17: a card per number with the badge in the title and the facts Company, Phone,
  Bot, Last activity. The line reads "History: Finished · 1 conversation" with "Details".
  The Details modal shows the counters and "Sync recent history". After Esc, focus is
  on "Details" at both sizes. "New number" opens a modal with Company and Nickname, and there is
  no add form above the list.
- Criteria 18, 19: "New field" and "New tag" open modals, and the inline forms are gone.
  "Create field" sits in the modal footer (`form="field-create"`, outside the `<form>`). The
  must-never row "a typed word is not lost on save" still holds: `ChipsInput` listens for the
  click in the capture phase on `document`, and the existing e2e "Create field with an option still in the box" passes through the dialog.
- Criterion 20: on a phone the search box and "Filters" share one row. The panel holds Company,
  the status buttons and "My deals". At 1280 the filter row is unchanged.

## Notes

- Phone contact page order is Fields (12 fields, one per line) → Service → Tags →
  Deals. The approved phone prototype has Service → Tags → Fields → Deals, and the
  switches end up far below the first screen. Criterion 14 does not fix the phone order.
- Phone conversation header: the actions sit on a second row under the name. The prototype and
  the plan's "fits the conversation header ... on one row" show back, name, primary action and ⋯
  on one row. Criterion 21 itself does not require one row.
- `experience.md` says "the limit shows only when it blocks the button (disabled reason)". The
  "uses up to 20" limit was removed and nothing replaced it: "Sync recent history" is never
  disabled and never gives a reason (`apps/web/app/numbers/numbers.tsx`, `adminPerHour` is unused
  in the web app).
- The Details modal's visible title is "History sync: Store". Its accessible name
  is "History sync" as criterion 16 asks.
- The Numbers card line reads "History: Finished" with a capital letter mid-sentence. The
  prototype has lower case.
- The Numbers desktop prototype shows two cards per row with the company under the name. The
  build has one card per row with the company in the facts (criterion 15 wording); both are
  acceptable.
- On a phone the primary "Resolve" button loses the tick icon it has on desktop.
- `usePhone()` returns false on the first render, so on a phone the desktop header (and a second
  `ChatDeals` with its own fetch) mounts once before it switches.
- `Menu`: when the first item is disabled (for example while `busy`), opening focuses nothing,
  because `focus()` on a disabled button is a no-op.
- "Mark as read" in the menu closes the menu when toggled. Acceptable, but the switch state
  can only be seen by opening the menu again.
- The phone deals count now lives only in the menu item's name ("Deals: n open"). There
  is no badge in the header.
- ui-guidelines item 10 mentions "a company" among the items created in a dialog. Team already
  does this (45-default-org), so the item is consistent.
- The throwaway spec was deleted; `git status` was clean apart from this file.
