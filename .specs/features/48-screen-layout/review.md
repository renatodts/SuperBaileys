verified_sha: e9328600c1aa325786d232952ae883eab3e3d3a4
fix_pass_sha: ea7945dde8b64f24d170ecadb8b9754f23fd04ed

# Review: 48-screen-layout part 1 (S1-S4, AD-062 docs)

**Verdict: changes needed.** Two problems were confirmed by probes. (1) The "Mark as read"
switch still has no busy state and takes a second toggle. After two refused saves it shows "on"
while the server value is "off". This breaks criterion 3 and the first `## Must never` row.
(2) A chips field that blurs shifts the layout of the Contacts › Fields create form. The click
on "Create field" then lands nowhere, so nothing is created and no message is shown. This
undercuts criterion 7 and the second `## Must never` row. The rest of S1-S4 behaves as specified:
the remembered company, `isDefault` on `/me`, the Transcription empty state, the switches and
the chip rules. The two 390x844 captures match the running screens row for row.

Method: I read the diff `origin/main...HEAD` (no uncommitted changes). I ran a throwaway
Playwright spec (deleted afterwards) through `E2E_SKIP_BUILD=1 pnpm e2e -g rev48` against the
e2e compose stack, at 1280x800 and 390x844, with screenshots in `/tmp/rev48`. I also ran
Node scripts in `/tmp/rev48` against `apps/web/lib/bots.ts` and `packages/ui/src/chips.ts`. To
reach states the seed does not have, I stubbed browser responses with `page.route`:
`GET /api/ai-connections` -> `[]`, and `PATCH /api/me/preferences` -> a 2 s delay and then 500.

## Findings

### F1 - "Mark as read" is not busy, takes a second toggle, and shows "on" after the api refused (criterion 3, Must never row 1)

`apps/web/app/inbox.tsx` renders `<Switch label={MARK_READ_LABEL} checked={markRead} …>` with
no `busy`. `toggleMarkRead` (line 524) still flips the value optimistically
(`onMarkReadChange(on)`) before the api answers, and reverts with `onMarkReadChange(!on)`.
Criterion 3 names "Mark as read" explicitly. It asks for `aria-busy` while the request
runs, for a second toggle to be ignored, and for the value from before the click after a
refusal.

Probe (`/tmp/rev48`, Playwright, both viewports, user `ana@`, conversation taken with
"Take", `PATCH /api/me/preferences` stubbed to wait 2 s and then answer 500):

- before: `aria-checked="false"`
- 200 ms after the click: `aria-checked="true"`, `aria-busy` absent
- second click during the request: accepted, so **2 PATCH requests were sent**
- after both refusals: **`aria-checked="true"`**, with the alert "Couldn't save. Try again." (screenshot `/tmp/rev48/phone-chat.png`)

The server value is off, and the switch shows on. Each revert flips the value it is given, so
two refused toggles leave it at the opposite of the stored preference.

### F2 - Contacts › Fields: with text pending in "Options", the first click on "Create field" does nothing (criterion 7, Must never row 2)

The box commits its text on blur, as intended. The commit adds a chip, and the new chip reflows
the `form.inline`. At 1280x800 the button moves from x=1082,y=351 to x=273,y=412 between
mousedown and mouseup, so no click event reaches it. The form is not submitted, no request goes
out, and no message is shown. The chip is kept, so nothing is lost, but the save the person
asked for silently does not happen.

Probe (`/tmp/rev48`, Playwright, "`Outra Empresa`", type List, "Campinas, SP" typed and not
confirmed, then one click on "Create field"):

- desktop: button box before `{"x":1082.8,"y":351.0}`, after `{"x":273.6,"y":412.0}`. **0 POST
  /custom-fields after the first click.** A second click sent `options:["Campinas, SP"]` and
  created the field.
- control: the same form with the option confirmed by Enter first sent its POST on the first
  click (desktop and phone).
- phone: when the commit wraps the chips to a second line, the button moves 47 px. With two
  chips ("Campinas, SP" plus "São Paulo" pending), the click was lost and the field was not
  created (`/tmp/rev48/phone-fields-create.png` and `phone-fields-after.png`). With one chip the
  move was 4 px and the click landed.

Any `ChipsInput` placed above or before its form's submit button has the same exposure.

### Capture inventory - Team › Companies at 390x844 (`evidence/team-companies-phone-before.png`), master `mara@`

Running screen: `/tmp/rev48/phone-team-companies.png`.

| Thing drawn                                                                                                              | Result |
| ------------------------------------------------------------------------------------------------------------------------ | ------ |
| Hamburger icon top left, logo, "SuperBaileys"                                                                            | same   |
| Avatar "MA" (green tint), logout icon top right                                                                          | same   |
| Title "Team", bold, left aligned                                                                                         | same   |
| Tabs on two rows: "Companies" (selected, white pill), "People", "Invitations" / "Brand", "Audit" in a grey rounded group | same   |
| White rounded card with the title "Companies" and "Add company" (outlined pill) at top right                             | same   |
| Company card 1: "Company" small label, "Romantize", green badge "● Main"                                                 | same   |
| "People" label, "1"                                                                                                      | same   |
| "Rename" and "Archive" outlined pill buttons, left aligned                                                               | same   |
| Company card 2: "Company", "`Outra Empresa`" without a badge, "People" "1", "Rename", "Archive"                          | same   |
| Spacing between cards (about 12 px) and row heights (buttons about 38 px)                                                | same   |
| Everything fits in the window width, with no sideways scroll and empty space below the card                              | same   |

### Capture inventory - Admin › Agencies at 390x844 (`evidence/admin-agencies-phone-before.png`), super-admin `sara@`

Running screen: `/tmp/rev48/phone-admin-agencies.png`.

| Thing drawn                                                                               | Result |
| ----------------------------------------------------------------------------------------- | ------ |
| Hamburger, logo, "SuperBaileys", avatar "SA", logout icon                                 | same   |
| Title "Platform administration" on one line                                               | same   |
| Tabs: "Agencies" (selected), "People", "AI" / "Audit"                                     | same   |
| Card "`Agência E2E`" with "Edit" (outlined pill) at top right                             | same   |
| Facts: "Status" with the green badge "● Active", "Domain" "—", "Companies" "2 / no limit" | same   |
| "Numbers" "1 / no limit", "Users" "2 / no limit" on the second row                        | same   |
| "Add agency" outlined pill under the card, left aligned                                   | same   |
| Spacing, card radius, fits the width, no sideways scroll                                  | same   |

The only part 1 change on these screens is the "I will be the master of this agency" switch in "New agency" (`/tmp/rev48/phone-admin-new-agency.png`). It renders as a track and knob, with
`role="switch"` and `aria-checked="false"`.

No `differs` rows.

## Notes

- Probes that passed. `/me` companies carry `isDefault` (Romantize true, `Outra Empresa` false).
  On a fresh browser, Bots opens on the default (Romantize). After "`Outra Empresa`" is picked on
  Bots, the key `sb:company:<userId>` holds it, and Sales and Transcription open on it.
  `/sales?companyId=<Romantize>` opens on Romantize: the link comes first. With `localStorage`
  throwing on access, Bots opens on the default with no page error, and picking still works.
  Criteria 11 and 12 hold.
- Transcription with `GET /api/ai-connections` stubbed to `[]`: the master sees "No AI connections yet." and "Add connection" (link to `/bots/connections`). Admin `ana@` sees "Ask a master to create an AI connection.". In both cases there is no form and no "Save".
  Criterion 13 holds (`/tmp/rev48/desktop-transcription-mara.png`).
- Contacts › Fields select options: "Campinas, SP" stays one chip and is sent as
  `options:["Campinas, SP"]` (H4 holds).
- Opening hours: the chip "08:00-12:00; 13:00-18:00" (`;` is not a chip separator) is marked
  invalid with "Use the format 08:00-18:00.". The editor's save joins the chips and runs
  `parseRanges`, which accepts `;`, so the save goes through and stores two ranges. The stored
  data is right, but criterion 8's "save stays refused" does not hold for this input (Node
  probe `/tmp/rev48/hours.ts`).
- `ConversationBot` ("Bot in this conversation") also flips optimistically (`setOn(next)` before the
  api answers) and reverts on a refusal. `busy` blocks a second toggle, so it cannot end in the
  wrong state, but it does not follow the Must never mechanism ("checked comes from the api
  answer").
- The contact `TagEditor` ignores `onChange` while `busy`, but the ChipsInput has already cleared
  its box, so a tag picked during a save is silently dropped.
- Chip dedupe folds accents (`preço` and `preco` become one keyword). The bot engine and the
  group bot compare keywords accent-folded, so behaviour does not change, and field options are
  folded the same way by `cleanOptions`.
- New strings that are not in `experience.md` (which says "no copy change found" for other
  screens): Admin › AI "Default tools" lost "Turned off here, the tool disappears from the agents from the next turn on, but stays ticked in them."; "Options (one per line)" became "Options"
  with the placeholder "Type an option and press Enter"; the placeholders "Add tag",
  "Search field" and "Search tag" are new; the contact's "No tags." is gone; the hours
  example now reads "08:00-12:00 e 13:00-18:00".
- `NewContactButton` also uses `useCompanyChoice`, so picking a company in "New contact" changes
  the remembered company. Criterion 12's list does not name it. This is harmless.
- AI route fields: any chip change rebuilds `fields` from names only, which drops `about`. The
  old blur handler did the same.
- `Menu` (`packages/ui/src/menu.tsx`) ships in part 1 but nothing uses it yet (S8 is part 2).
  I did not review it against criterion 22.
- `GET /me` now runs one more tenant query per call (`defaultCompanyIds`).
- `Reports` shows its `!companyId` branch for one render before the effect picks a company.
- The phone conversation header still wraps onto two rows, with the "Mark as read" switch in
  the first row (`/tmp/rev48/phone-chat.png`). The "More options" menu is part 2 (criterion 21).
