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

## S4, S6 and S8

verified_sha: 3aa63e8846594261fc77b6886b87f98e467604cc

**Verdict: does what was asked, with three things to fix, all from the wait of S8.** The new shapes of S4 and S6 are right at both sizes, their failure, empty and retry states are the ones of 691caa6,
and no visible text says that a list or page is loading. A skeleton stays for one second or a little more after an answer or an error of the api. Findings 1 and 2 are races that the wait opens or widens; 3 is a case it misses.

**How it was checked.** The app at 4100, with answers held or replaced in the browser. Nothing was saved; the panel only sent what it sends by itself when a page opens (presence, the refresh of a sale). 691caa6 was compared by reading, not by running it.

- Held, then loaded, at 1280x800 and 390x844: new deal, step of a sale, its products, store, its events, operation mode, an account, setup, webhooks of a flow. No sideways scroll, no shape left behind.
- Failed (500) at 1280x800, webhooks at both sizes: each of them says what failed or, in setup, shows the form, as before. A new deal with a store that does not answer, or without a store, shows the value field.
- Must never: 20 presses of Tab on a loading account never entered the shapes; no animation under reduced motion; "Try again" on an account brings shapes, then the account.
- Conversations switched every 300 ms: none showed the data of another. By reading: answers that wait keep their order, a wait always ends, and only GETs wait.
- Stubbed: the flow (the seed has an empty one that the editor cannot open), its webhooks, the setup answer, failures and live events.

### Findings

1. **Medium - The inbox shows the conversations of the tab just left under the new tab** (`apps/web/app/inbox.tsx`, `loadList`). It has no check that the answer is of the tab on screen. The answer of the first tab, already here
   but held, lands after the person changed tab, takes the skeleton away and stays until the new answer comes. Before S8 it was drawn as it came, and changing tab cleared it; only a slow answer could do this.
   - Probe (`g.cjs`): the first list answered in 40 ms, "Resolved" pressed about 500 ms after the skeleton appeared, its answer delayed to 1.5 s: "Resolved" selected, 0 bones, 7 rows of the first tab for about 1 s, then the empty state.
     It shows when the new answer comes after the first second ends.
   - Fix: a ticket in `loadList`, as in `usePages`.
2. **Medium - The next step of a deal can stay a skeleton for ever** (`apps/web/app/sales/[id]/step.tsx`, `useSale`). An order event during the first read of a sale makes `ask` discard that read; if the store then does not answer,
   nothing sets the sale nor the failure. The race is older, but the read is now held for up to a second when a deal on screen becomes a sale, and the skeleton also hides the title that used to stay. It breaks the "failure looks like loading" row.
   - Probe (`c.cjs`): a deal without a sale on screen, a deal event that gives it one, an order event 350 ms later, refresh answered 503: still 10 bones and only the hidden loading text 5 s later. With no order event it loads in 1.06 s.
     With a refresh that works, the skeleton leaves after about 0.4 s, since a POST does not wait.
   - Fix: `ask` takes the turn only when it has an answer, or its failure sets `failed` when there is no sale yet.
3. **Low - A read that fails on the network does not wait** (`apps/web/lib/client.ts`). `fetch` throws before `skeletonsSettled()`, so the shapes flash and the error takes their place; criterion 9 says that a failure waits too.
   It can also pass an older answer that is waiting.
   - Probe (`a.cjs`): the list request aborted: the skeleton of Contacts stayed 158 ms and the one of the inbox 161 ms; with a 500, 1155 and 1158 ms.
   - Fix: wait in that path too, for GETs.

### Notes

- Flows and Contacts have the same missing check when the company changes, but they already kept the old list on screen meanwhile, so S8 does not make them worse.
- A part that takes the place of a page's skeleton keeps its time, as the plan says: on a deal, the shapes of its parts were seen for 77 ms after the first 1.16 s.
- New deal, first opening with a store: the value field's shape for 1 s, the products' for about 50 ms, then the products, and the dialog grows; the plan says so.
- Webhooks draw two cards; a flow without any closes that room. With two, the section grows from 462 to 508 px (470 to 520 on a phone), because of the "New webhook" button.
- By the code, `/setup` on an installation already set up can show the form's shape for a second before going to sign in; it was blank before.
- By the code, the store check before closing a sale can lose up to 1 s of its 5 s if a skeleton has just appeared; it then says that the store did not answer.
- A saved number of the store's messages shows "…" in its select while the numbers load; it is not a loading text.
- The retention dialog still says that it is counting, as the plan leaves out. Buttons that are working keep their own words.
- `STATE.md` already says that S1 to S8 were delivered through pull requests; that is true only after the merge.
- Not seen: the board of the builder while its code loads, the dialog of a deal just made, "Show more" of the events while busy, dark theme.
- Scripts and captures: `/tmp/skreview4`.

### Visual check (Renato's rule of 2026-12-23)

A fresh agent looked at the loading and the loaded state of 15 screens at both sizes, three of them also in the dark theme, and judged: easy to understand, easy to use, beautiful
and organized. Understanding and beauty passed everywhere. Five screens still moved, and were fixed and looked at again: the rows of conversations (4 px each), the deal page
(two cards, stacked buttons on a phone), "New deal" (it draws the products at once), the wide dialogs (their top stays where it is, whatever comes in them) and the flow editor
(its two bars). Left: the columns of Contacts and Flows slide sideways as their texts arrive, and the step of a sale grows with the notes it has.

### Fix pass

Findings 1 to 3 fixed: the list of conversations has a ticket, a refresh that fails with no sale on screen shows the failure, and a read that fails on the network waits too. The three
probes were run again.

## S9 - 500 ms, only on a new page or tab (2026-12-23)

A fresh reviewer read the change, and another one looked at the screens at both sizes. One fix pass, all fixed:

- A page left and opened again through one with no skeleton was not held: `PageOpened` says it for each address.
- A part that takes the place of a held skeleton goes on with its time; a tab with nothing to load holds for 200 ms at most, not a second.
- `Tabs` notices its own change, so a tab changed by the screen counts as well.
- With reduced motion, a skeleton that is not held also waits 150 ms. Empty bubbles of a chat came before their bars and flashed: they come together.

Measured in a browser with a fast api: every page and tab about 500 ms; another chat about 50 ms, a view of the inbox 16 ms.
The whole browser suite passed (70 and 13 tests).

## S10 - 300 ms on a page, 100 ms on a tab (2026-12-23)

A fresh reviewer read the change and looked at screens at both sizes. Fixed: the bars of a held skeleton took 120 ms to fade in, longer than a tab holds them, so a tab
flickered; they show at once. Left: a reload of a tab of Bots counts as a tab again (the browser keeps where the person came from), and on a phone the fields of Contacts end about
40 px shorter than their shape.

Measured in a browser with a fast api: pages 300 to 400 ms, tabs 100 ms, tabs of Bots 110 to 140 ms, another chat 35 to 60 ms.
