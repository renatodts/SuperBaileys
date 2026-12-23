verified_sha: f7a339dba00da40359bf64bf2f5639f0dbeffebc
fix_pass_sha: 6313fa05c563c3a7d14a2e45b8bb8749a8ff9155

# 102-loading-skeletons - review

**Verdict: does what the request and stages S1, S2, S5 and S7 ask, after small fixes.** The screens opened show pulsing shapes in place of "Loading…", and the first row,
header and message box stay within 8 px. No screen got stuck loading. Three problems were confirmed: one medium, two low. The medium one breaks
criterion 4 (a failure state changed).

Checked at 1280x800 and 390x844 with the api held back: the inbox and a conversation, contacts, a contact, the board, a deal, closed sales, numbers, flows, knowledge, reports, people, audit log, brand.
Also opened (tabs of Contacts, domain, joining, the bot of a number at both sizes; the rest at 1280x800): the contact, sales and group panels, quick replies, erasing, invitation and new password.
Failures were stubbed as 500 in the browser on this build and on main: conversation, contact, contact list, board, closed sales, numbers, flows, reports, queues, invitation, new password. Only flows differs.

## Findings

1. **(medium) Flows: when the list fails, two buttons that do nothing appear.** `apps/web/app/bots/list.tsx`, `action`: `(!list || list.canManage)` is also true after a failure, because `list` stays null.
   Main showed no button there. "New flow" stays disabled, with no "try again" on the page. "Create with AI" is enabled, but `BuilderHost` opens only with `list?.canManage`.
   - Probe: `GET /api/bot-agents?…` stubbed as 500, `/bots` at 1280x800. This build: "Create with AI" enabled, "New flow" disabled, under the text of the failure; clicking "Create with AI" set
     `aria-expanded="true"` and opened no dialog. Main (4200): no buttons.
   - Fix: hide the action when `failed`, as before; while loading, disable "Create with AI" too (the new rule 19 of `ui-guidelines`: a button that needs the data is there, disabled).
2. **(low) Contacts on a phone: the skeleton is not the shape of the real card.** The skeleton passes `label`, so each cell shows "Name", "Phone", "Company"; the real cells of `contacts.tsx` have no `data-label`.
   The words vanish and each card shrinks, so everything from the second card on jumps up. Criterion 5 measures only the first row, so it passes.
   - Probe: `/contacts` at 390x844, api held then released. First card: top 574 before and after, height 184 px, then 124 px (60 px for each card).
   - Fix: no `data-label` in this skeleton (keep the header titles), or give the real cells their labels.
3. **(low) A loading text is left in "Export CSV".** `apps/web/app/contacts/export.tsx:143` still draws "Counting contacts…" while it counts, and the dialog then grows. The request asks for every loading state; no stage of the plan names
   this one, and the search of criterion 8 (`common.loading`, `loading*`, `historyLoading`) will not find it.
   - Probe: `/contacts`, "Export CSV", company picked, count held: visible text "Counting contacts…", 0 bones.
   - Fix: a skeleton there, or name it in the plan as left out.

## Notes

- Not probed: `settings/privacy.tsx:620` has the same kind of text ("Counting what would be deleted...") in the retention dialog; no stage names it.
- "Create with AI" can be clicked while the flows load; by the code, the builder then opens by itself when the list arrives.
- A contact at 1280x800: the first card grows from 542 to 827 px with 12 fields (6 drawn), so Deals moves 164 px down; the plan accepts a guessed number of rows.
- A deal at 390x844: the two buttons of the next step are drawn side by side and arrive stacked, so the card grows 51 px and what is under it moves.
- Invitation and new password: the card is centered and the real one is taller, so its top moves up when the answer arrives.
- The group panel draws two fields where the bot's settings come, so the participants move far down.
- Joining contacts draws 6 rows where up to 8 come: the dialog grows 125 px.
- By the code, the "tag" filter of Contacts shows disabled while loading and goes away in a company with no tags.
- Loading texts remain on the screens of S3, S4 and S6, as planned; `STATE.md` lists the three stages as open.
- `inert` holds: 12 presses of Tab on a loading conversation never entered the shapes, and "Back" closed it with the api still held.
- Not seen running: QR code, history dialog of a number while loading, comparing two contacts, `/c/[id]`, agencies, privacy requests, an opened closed sale, "Load more" while busy; read in the code only.
- The knowledge failure was not reached (the stub did not match its route); its branch is unchanged in the diff. The pulse and reduced motion were read in the CSS, not watched.
- Scripts and captures: `/tmp/skreview`. The working tree already had an uncommitted line in `plan.md`; it was left as it was.

## S3

verified_sha: 13aef707721c7800cbd6509cc09ce9c405c4e072

**Verdict: does what the request and stage S3 ask; nothing wrong was confirmed.** Every screen of the stage shows pulsing shapes in place of "Loading…", the first row or card starts at the same
height (0 px of difference with the stubbed data, at both sizes), and the failure, empty, retry and disabled states are the ones of the commit before.

**How it was checked.** The app at 4100, its api and its database were down (the machine had restarted) and were not started again. A copy of the build on disk (made 7 s before the commit, same
`BUILD_ID`) ran from `/tmp/skreview3` on another port, against a stub api with invented data. So nothing here was seen with the seed data or the real api. The commit before was compared by reading, not by running it.

- Loading, then loaded, at 1280x800 and 390x844, as a master: AI agents, the page of an agent and its tools tab, skills, connections, credentials, external tools, default tools, transcription; global AI as a super-admin.
- Failed reads (500) at 1280x800: each of them, with the tools and external tools of an agent; none kept a shape, and all say what failed. Global AI at both sizes: "Try again" brings the list.
- Empty: agents, skills, connections, credentials; no connection in AI agents and in transcription.
- Changing the company with a list on screen, the answer held and then failed: agents, skills, external tools and transcription keep what is there; credentials empties first, as before.
- Must never: 25 presses of Tab on a loading agent never entered the shapes and "AI agents" (the way back) stays a link; the hidden "Loading…" is outside the inert box; no animation under reduced motion.

### Findings

None.

### Notes

- AI agents: "New AI agent" now shows disabled while loading, and goes away when the agency has no connection; before, it appeared only with one. After a failed first read it is absent, as before.
- External tools: a real server has one or two lines and two buttons more than its shape, so a card grows from 93 to 116 px (157 to 251 px on a phone) and the ones below move.
- Skills on a phone: the shape lacks the "Actions" name of the last cell, so each card grows from 252 to 290 px; at 1280x800 the columns also change width.
- The tools tab of an agent draws 8 tools in one group; the real card is about twice as tall (707 to 1396 px with 10 tools), and the skills card enters above external tools, which moves far down.
- The page of an agent: the failure has no way back to the list, as before; only the loading state gained it.
- The switch of AI autofill shows off and disabled until its answer comes, as before: no text, but it can look like a value.
- `STATE.md` already says S3 was delivered through a pull request; that is true only after the merge.
- Not seen: a company admin, dark theme, the boxes of an agent's test and of "Create with AI" while they work.
- Scripts and captures: `/tmp/skreview3`.
