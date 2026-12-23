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
   - Probe: `GET /api/bot-agents?…` stubbed as 500, `/bots` at 1280x800. This build: "Criar com IA" enabled, "Novo fluxo" disabled, under "Não foi possível carregar os bots."; clicking "Criar com IA" set
     `aria-expanded="true"` and opened no dialog. Main (4200): no buttons.
   - Fix: hide the action when `failed`, as before; while loading, disable "Create with AI" too (the new rule 18 of `ui-guidelines`: a button that needs the data is there, disabled).
2. **(low) Contacts on a phone: the skeleton is not the shape of the real card.** The skeleton passes `label`, so each cell shows "Nome", "Telefone", "Empresa"; the real cells of `contacts.tsx` have no `data-label`.
   The words vanish and each card shrinks, so everything from the second card on jumps up. Criterion 5 measures only the first row, so it passes.
   - Probe: `/contacts` at 390x844, api held then released. First card: top 574 before and after, height 184 px, then 124 px (60 px for each card).
   - Fix: no `data-label` in this skeleton (keep the header titles), or give the real cells their labels.
3. **(low) A loading text is left in "Export CSV".** `apps/web/app/contacts/export.tsx:143` still draws "Contando os contatos…" while it counts, and the dialog then grows. The request asks for every loading state; no stage of the plan names
   this one, and the search of criterion 8 (`common.loading`, `loading*`, `historyLoading`) will not find it.
   - Probe: `/contacts`, "Exportar CSV", company picked, count held: visible text "Contando os contatos…", 0 bones.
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
