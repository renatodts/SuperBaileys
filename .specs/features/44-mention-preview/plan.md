# Mentions in the chat list preview

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE. Conditions: 1. `mentionsAsNames` uses the same token rule as `mentionSegments` (greedy `@\d+`, matched against the user part); extract one shared rule or pin both with the same test cases, so the preview never differs from the timeline; either the preview also turns `a@123` into a name, or the '@ inside a word' exception of criterion 3 is dropped; the timeline stays unchanged. 2. Resolve names only for JIDs whose user part appears in the text: a '@todos' send expands `mentions` to every participant, and the preview must not build a `nameBook` for all of them; test that '@todos' with an expanded `mentions` list stays '@todos'. 3. The unit tests include the LID case of Renato's report (a LID with a phone `altJid` and no name gives the formatted phone)." No backfill is fine: the preview is overwritten by the group's next message; say so in the PR. (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** fresh reviewer sub-agent on `origin/main..913660c`; verdict: ready, no high or medium; L1 a mention resolved before the group's participants are known is stored as "Participante" until the next message; L2 an edit that adds a mention keeps its digits (stored `payload.mentions`, same in the timeline); L3 the edit's sender order differs from arrival's; L4 an edit of an older message still reads names; L5 no test of criterion 5; L6 24-wa-groups criterion 16 note and `review.md` missing
**Fix pass:** done - L5 test of a group line without mentions and a one-to-one edit; L6 note on 24-wa-groups criterion 16 and `review.md`; L3 break note M4 reworded; L1, L2, L4 accepted (the next message rewrites the preview; edits keep the timeline's rule; one cheap read per edit)
**Side effects check:** all rows of `docs/side-effects.md` walked against `origin/main..HEAD` - applied: docs (24-wa-groups criterion 16 note, `packages/db/AGENTS.md`, STATE progress), deploy (the `main` run after the merge); no route, access rule, table, migration, queue, realtime kind, env var, copy, dependency, log line, contact data, WhatsApp behaviour or paid service touched; decisions: none new (follows AD-043)
**Docs check:** re-read `packages/db/AGENTS.md` (groups.ts line updated), `apps/web/AGENTS.md` (nothing false), `docs/architecture.md` group notes (nothing false), README group section (nothing false); `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 3 - H1 the '@ inside a word' exception contradicted the timeline's chips: dropped, both rules pinned by the same cases (criterion 3, PO condition 1); H2 an edit wrote the preview without the sender name: the edit path rebuilds the sender prefix and the mentions (criterion 1); H3 `bot.ts` also writes the preview: bot replies carry no mentions (25-group-bots sends none), so it is out of scope; M4 two name sources in one line: arrival keeps `senderLabel` (push name first, as before); an edit names the sender with `nameBook` (participant name first), which differs only when the push name changed between the message and its edit; M5/M6 `nameBook` read the whole group: `onlyExtra` reads only the people the text names, and a text with no mentioned `@<user>` makes no query (PO condition 2); L7 a phone-digit token for a LID mention stays raw in both places (out of scope, as in the timeline); L8 a repeated `clientMessageId` writes no preview (unchanged)

## Problem

In a group conversation the chat list preview shows a mention as the raw user part of the
mentioned JID: Renato saw "@15380277915842 blz?" for a message that the conversation itself shows
as "@+55 43 93618-4467 blz?" (backlog item `mention-preview`, his report of 2026-12-21 03:59 UTC).
WhatsApp puts `@<user>` in the text and the JID in `contextInfo.mentionedJid`; for LID-addressed
participants the user part is the LID number, which means nothing to an attendant. The timeline
already resolves these tokens to names (24-wa-groups criterion 16, `mentionSegments` in
`apps/web/lib/groups.ts`, names from `nameBook`), but the preview stored in
`conversations.last_message_preview` is built from the raw text. Who pays: every attendant
scanning the list of a number that belongs to groups.

When this ships, the list preview shows each mention the way the conversation shows it: the
person's name (CRM contact, else participant push name) or formatted phone, and "Participante"
when nothing is known.

## Must never

| Must never                                                    | Mechanism                                                                                                                                              | Criterion |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| The preview names a mention differently from the conversation | one resolver: `nameBook(...).nameOf({jid})` for both; the same token rule as `mentionSegments`                                                         | 1, 2      |
| A number in the text that is not a mention is rewritten       | only a whole `@<digits>` run whose digits are the user part of a JID in the message's `mentions` is replaced                                           | 3         |
| The timeline or the stored message text changes               | only the preview string is built differently; `messages.text` and the timeline API are untouched                                                       | 4         |
| A name from another company's CRM shows in the preview        | `nameBook` reads contacts of the group's company only (24-wa-groups review F1)                                                                         | 1         |
| One-to-one messages or a "@todos" line pay a names query      | names are read only for a group message whose text holds a mentioned `@<user>` (`mentionedInText`), and only for those people (`nameBook` `onlyExtra`) | 3, 5      |

## External behavior

| Behavior relied on                                                                                           | Verified by | Evidence                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------- |
| A WhatsApp mention is `@<user part of the mentioned JID>` in the text, the JID in `contextInfo.mentionedJid` | prior code  | 24-wa-groups criterion 16, `apps/wa-gateway/src/normalize.ts`, Renato's capture (LID digits) |

## Shape

Reuses `nameBook` (`packages/db/src/groups.ts`), `previewOf` and the three places that write
`last_message_preview` for a group message in `packages/db/src/inbox.ts`. Adds one pure function.

1. `mentionsAsNames(text, mentions, nameOf)` and `previewMentions(tx, groupId, text, mentions)`
   (new, `packages/db/src/groups.ts`) - replace each `@<digits>` run (the timeline's
   `mentionSegments` rule) whose digits equal the user part (`jidUser`) of a JID in `mentions`
   with `@<name>`; names come from `nameBook(..., { onlyExtra: true })` for the JIDs the text
   names (`mentionedInText`); anything else stays
2. inbound (`applyInbound`, live and history sync) - a group message with `mentions` builds a
   `nameBook` of those JIDs and passes text and caption through (1) before `previewOf`
3. send (`postMessage`) - a group reply with `mentions` does the same for its text or caption
4. edit (`applyMessageUpdate`, `edited`) - a group message's new text uses the stored
   `payload.mentions` and, for an incoming one, the sender's name first (`editedPreview`)
5. out: `last_message_preview` holds the readable line; list and contact screens read it unchanged

**Changes underneath**

| Front       | What changes                                                                             |
| ----------- | ---------------------------------------------------------------------------------------- |
| domain      | preview text of group messages with mentions                                             |
| stored data | nothing to migrate; previews stored before this keep the old text until the next message |
| readers     | none (list and contact screens read the column as before)                                |

## Criteria

1. WHEN a group message whose `mentions` holds a JID arrives (live or history), is sent from the
   panel, or is edited THEN `last_message_preview` SHALL show each `@<user>` of that JID as
   `@<name>` with the name `nameBook` gives it (CRM contact of the group's company, else
   participant name, else formatted phone, else "Participante"), after the sender prefix
   (24-wa-groups criterion 5).
2. WHEN the mentioned JID is a LID whose participant has a phone `altJid` and no name THEN the
   preview SHALL show the formatted phone (`@+55 43 93618-4467`), as the conversation does.
3. Text that is not a mention SHALL stay as typed: digits not in `mentions`, digits without `@`,
   longer digit runs that only start with a mentioned user, and "@todos" (mention-all keeps its
   text in both the conversation and the preview). The token rule is the timeline's: an `@<user>`
   right after a letter is a mention in both.
4. `messages.text`, `payload` and `GET /conversations/:id/messages` SHALL be unchanged.
5. A one-to-one message and a group message without mentions SHALL get the same preview as
   before.
6. The preview SHALL be cut to 120 characters after the names are put in.

## Side effects

| Item               | Applies? | Where                                                                           |
| ------------------ | -------- | ------------------------------------------------------------------------------- |
| Copy               | no       | names come from data; "Participante" already exists                             |
| WhatsApp behaviour | no       | nothing sent changes                                                            |
| Logs               | no       |                                                                                 |
| Migration          | no       | old previews are left as they are (criterion "stored data")                     |
| Decisions          | no       | follows AD-043; no new AD                                                       |
| Docs               | yes      | 24-wa-groups criterion 16 note; `packages/db/AGENTS.md` if it lists group rules |
| Deploy             | yes      | the `main` run after the merge                                                  |

## Tests

- `packages/db/test/mention-preview.test.ts`: `mentionsAsNames` cases (LID mention, phone
  mention, two mentions, unknown digits, digits without `@`, a longer digit run, `@` after a
  letter, "@todos" with an expanded list) and `mentionedInText`; db tests through `ingestInbound`
  (Renato's LID case with the participant's alt phone, CRM contact in a caption, "@todos", the
  120-character cut after the names), `postMessage` with `mentions`, and an `edited` change
  (sender kept, stored text unchanged); the timeline's chip gives the same name.
- `apps/web/test/groups.test.ts`: `mentionSegments` with the same cases.
