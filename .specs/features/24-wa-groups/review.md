verified_sha: 42585d40a4d903119023cfdc154f740575ab5d53
fix_pass_sha: b0303680dbdd5335ddcb81dd2656237038da20fa

# Review: 24-wa-groups (WhatsApp groups in the inbox)

**Verdict: changes needed.** Part (a) of the request is built end to end. Group messages are stored with their author, metadata and participants. Replies, quotes, one-person mentions and "Everyone" work. The reopen rule, bot refusal, on-demand media and the not-in-group / admins-only blocks also work, and every `## Must never` row holds on the paths read. Three behaviours are wrong, and a probe confirmed each one:

1. Participant names and contact links can come from a CRM contact of another company.
2. A picked mention rewrites the start of a longer `@word` the attendant typed by hand.
3. When two participants share a name, the second one picked is mentioned as the first.

Scope checked: every commit `88c785e..HEAD` (7 commits, no uncommitted changes). `pnpm typecheck` is green (12/12).

How it was checked:

- The request, the ingest and split notes, each reply quoted in `## Answers`, and the PO approval conditions, read line by line against the code.
- The code read: db (`groups.ts`, `inbox.ts`, bot and AI paths), shared contracts, gateway (`normalize.ts`, `groups.ts`, `session.ts`, `publisher.ts`, `socket.ts`), worker lanes, api routes, and web (`inbox.tsx`, `group-panel.tsx`, `lib/groups.ts`, `lib/format.ts`).
- A browser run of the real app (`E2E_SKIP_BUILD=1 pnpm e2e`, build current with HEAD) at 1280x800 and 390x844. It used a throwaway spec, since removed. The left-group state and the on-demand and failed files were reached by stubbing `GET /api/conversations/:id` and `GET .../messages` in the browser (`page.route`). No data was changed.

## Design captures

`.specs/features/24-wa-groups/captures/` does not exist, and the plan says "None - no binding capture". There was nothing to inventory. The screens seen in the browser run are described under Notes.

## Findings

### F1. Participant names and contact links can come from another company's CRM contact (criteria 6, 13)

`nameBook` in `packages/db/src/groups.ts` looks up `contacts` by `jid`/`lid` with no `company_id` filter. It relies on RLS, but the api's tenant context covers every company the user can see. That is all of them for a `master`, and several for an agent in more than one company.

The group panel and the timeline of company X's group can therefore show the name of company Y's contact and link to `/contacts/<Y contact>`. Criterion 13 says "when a contact **of the company** matches". `senderLabel` (the list preview) does filter by company, so the list and the timeline can name the same person differently.

- **Probe** (`/tmp/sb-probes/crossco.probe.ts`, throwaway test database via `@superbaileys/db/testing` helpers). Setup: agency A with companies X and Y; user U is an agent in both; the number is in X; a contact of Y named "Contact of company Y" has `lid 111111111111111@lid`. A group message from `111111111111111@lid` (pushName "Ana from the group") is ingested on X's number, then `groupPanel` and `listMessages` are read as U.
- **Returned:**
  - panel: `participants [{"jid":"111111111111111@lid","name":"Contato da empresa Y","contactId":"0ecff314-…"}]`, where `contactId` is company Y's contact.
  - timeline: `sender {"name":"Contato da empresa Y"}`.

### F2. A picked mention rewrites the start of a longer `@word` (criterion 17, Q4 "typed by hand stays plain text")

`encodeMentions` in `apps/web/lib/groups.ts` replaces the picked token with `split(token).join(...)` and checks no word boundary. Text the attendant typed by hand is changed, and WhatsApp receives a broken word.

- **Probe** (`/tmp/sb-probes/mentions.probe.ts`, vitest on the web lib): `encodeMentions('@Ana confere com @Anabela?', [{ token: '@Ana', jid: '111@lid' }])`
- **Returned:** `{"text":"@111 confere com @111bela?","mentions":["111@lid"],"mentionAll":false}`. The hand-typed `@Anabela` became `@111bela`.

### F3. Two participants with the same name: the second pick is sent as the first person (criterion 17)

Both picks produce the token `@Ana`. The first replacement rewrites every `@Ana` to the first JID, and the second pick then finds nothing. The second person is not mentioned and is not notified, while the text shows the first person twice.

- **Probe** (same file): `encodeMentions('@Ana e @Ana', [{ token: '@Ana', jid: '111@lid' }, { token: '@Ana', jid: '222@lid' }])`
- **Returned:** `{"text":"@111 e @111","mentions":["111@lid"],"mentionAll":false}`

## Notes

- Plan numbering is inconsistent:
  - Criteria 14 and 15 appear twice: the S2 panel and left state, and the across-slices bot rules.
  - The Answers and Must-never rows cite criteria 20 (blocked sends) and 21 (read receipts), but the plan defines criterion 20 as reactions and has no 21. Code comments cite 19, 21 and 25 with yet another meaning.
- `applyGroupUpdate` `snapshot` clears `left_at` even when the snapshot's participants do not include the number. A `groupMetadata` call that succeeds for a group the number has left would mark it back in. Not probed.
- `snapshot` replaces the participant set by `jid` only. A participant learnt from a message under the other JID form (PN vs LID) is deleted, and its push name is lost. Duplicate rows for one person are also possible (`touchParticipant` and the snapshot both conflict on `(group_id, jid)` only). Not probed.
- The business number itself becomes a participant row (from `fromMe` senders and snapshots). It is offered in the `@` list (seen in the browser as "+55 48 99999-0000") and included in the "Everyone" expansion.
- `mentionAll` in `encodeMentions` holds while a "Everyone" pick is in `picked`. Picking it, deleting it and then typing "@todos" by hand would still send everyone. `picked` is also not cleared after a file send.
- On-demand fetch retries use suffixed job ids, but `processMediaExpiry` removes only the unsuffixed fetch job. An earlier attempt's 24 h expiry can fail a later attempt's `pending` file early.
- "Try again" appears for any failed group file with a sender, including `reason: too_large`. For those the api answers 409 `not_on_demand` with the text "This file is already being downloaded." The button is also never offered on failed files the business sent from the phone (no `sender` in the timeline), although the api would accept the retry.
- The on-demand image bubble shows the kind twice ("[Image]" as the label and again as the file name), seen at both sizes.
- Reaction in a group with no `reaction.key.participant` (own reaction from the phone): the reactor falls back to `'me'` only when the reacted message is `fromMe`, else to the group JID. Such reactions can collapse into one key.
- `ingestInbound` creates the `wa_groups` row before it drops a non-`fromMe` group message without a sender (an empty group row is possible). The gateway drops those first, so this is only reachable with a malformed job.
- Media route: `mentions` / `mentionAll` on a 1:1 conversation are refused only by `postMessage`, after the file is already uploaded to S3, which leaves an orphan object.
- `publish group update failed` logs the raw `err`. A zod error there carries paths, not values, so it stays within AD-006 unless the error's text changes.
- README describes the picker item as **Everyone**; the UI label is "Everyone".
- PO condition 8 (Backlog item `groupadmin` after `groupbots`) lives in the external dashboard. The plan names it but it could not be verified here.
- `.specs/STATE.md` already says "delivered through a pull request" while review is pending.
- Browser run, 1280x800 and 390x844:
  - Groups view lists "`Clientes VIP`" with the "Group" badge.
  - Header shows the subject, badge and "3 participants", with no "See contact" and no deals button.
  - The panel shows the description and participants, admins first, with "admin" tags.
  - The `@` list shows "Everyone" first, then the participants.
  - The stubbed left state shows "This number is no longer in the group" above a disabled box. The placeholder offers a note, and "Internal note" stays available.
  - On-demand and failed files show "Download" and "The download failed · Try again".
  - A mention of the business is highlighted with a chip.
  - Everything fits at 390 wide.
