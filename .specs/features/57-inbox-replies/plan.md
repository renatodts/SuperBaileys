# Quick replies, attendant signature, who is viewing and customer typing

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 (an idle page stops the typing watch) and 2 (an idle person is not shown as viewing) carried by criterion 25 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** fresh reviewer sub-agent at 9eb42fe; verdict: needs a fix pass, 4 findings (2 high: the raw shortcut could still be sent by the button or after Esc while the list loads; a pick erased what was typed while the picker was open; 1 medium: a late first viewing beat; 1 low: a pick over the length limit)
**Fix pass:** done - high 1: the check moved into `send()`, where every path passes, and the button picks the match like Enter; high 2: the picker reads the box and its caret at the pick; medium: opening a conversation counts as using the page; low: the limit also applies over a `/word`. From the notes: leave waits for the beat before it, tab id works on plain HTTP, the signature is validated before any preference is saved, a late list of another company is dropped, the gateway logs only the job id. Not fixed: the other notes in review.md (cosmetic, or bounded by the 45 s watch)
**Side effects check:** all rows of `docs/side-effects.md` walked - applied: audit (4 sentences), tenant isolation (`quick_replies`), access (inbox-tools-api tests), error texts, queue or job (`wa.presence.watch`), realtime (`viewing`, `typing`), migration (additive), screen (e2e at both sizes), copy, WhatsApp behaviour (step 13), logs (codes only), decisions (AD-073) - gaps: an edit made on the phone of a signed message stored the signature line (fixed, db test)
**Docs check:** user guide (Shared inbox), self-hosting step 13, architecture (queues), AGENTS.md of db, api, wa-gateway and e2e, decisions - updated; apps/web AGENTS.md and ui-guidelines still true
**Break the plan:** round 1, fresh sub-agent, 2026-12-21 - 0 critical, 2 high, both fixed: a fast `/oi` + Enter sent the raw shortcut (6, 7), picking from the button wiped a draft (7)

## Problem

Attendants of the shared inbox type the same answers again and again, customers do not know which
person is answering, two attendants can work on one conversation without noticing each other, and
nobody sees that a customer is still typing before answering. The backlog item `inboxv2` (approved
by Renato on 2026-12-21) asks for four things on top of queues, which are 58-inbox-queues.

When this ships, an attendant types `/` to insert a saved answer, can sign what they send, sees
which colleague has the same conversation open, and, on numbers where an admin switched it on,
sees "typing" while the customer writes.

## Must never

| Must never                                                                                                  | Mechanism                                                                                                                                                | Criterion |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A number is kept online (which can silence the business phone's notifications) without an admin choosing it | `wa_numbers.show_typing` default false; the api queues a watch only when it is true; the gateway goes online only for a watch or for bot typing (AD-068) | 20, 21    |
| A number stays online after nobody is looking                                                               | a watch holds 45 s and is renewed only by a visible, open conversation; the keeper goes offline when it ends; offline on connect and stop                | 22, 24    |
| An abandoned desktop silences the business phone all night                                                  | the heartbeat stops after 5 min without pointer, key, scroll or touch                                                                                    | 25        |
| A quick reply leaves before the attendant read it                                                           | picking only inserts text in the box; Enter in the list picks and never sends                                                                            | 7         |
| The raw `/shortcut` reaches the customer because the list had not loaded                                    | the list is loaded when the conversation opens and kept; while it is loading or failed, Enter on `/word` does not send                                   | 7         |
| Picking a reply erases what was typed                                                                       | a pick replaces only the `/query` token; from the button it inserts at the caret                                                                         | 7         |
| A retry sends a second or a different message                                                               | the signature used is stored in `payload.signature` with the message; a repeat of the `clientMessageId` composes from the stored row                     | 13        |
| A note, or a bot message, is signed                                                                         | the signature is applied only in the customer branch of `postMessage`                                                                                    | 12        |
| Viewing or typing leaks to another company                                                                  | both routes check the conversation through RLS first; events are filtered by company (AD-016)                                                            | 17        |
| Realtime or logs carry content                                                                              | events carry ids and the fixed state `composing`, `recording` or `paused`; gateway logs carry ids and codes                                              | 23        |

## External behavior

| Behavior relied on                                                                                                                                 | Verified by                     | Evidence                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp sends a customer's chat state (typing) only to a client that is marked online                                                             | doc                             | whatsmeow `types/events/events.go` `ChatPresence`: "WhatsApp won't send you these updates unless you mark yourself as online"                   |
| An online linked device can stop push notifications on the phone                                                                                   | doc                             | Baileys README, and AD-027 and AD-068 of this project                                                                                           |
| Baileys emits `presence.update` `{id, presences: {[jid]: {lastKnownPresence}}}`; `paused` arrives as `available`, a voice recording as `recording` | code                            | `baileys` 7.2.4 `lib/Socket/chats.js` `handlePresenceUpdate`                                                                                    |
| `presenceSubscribe(jid)` asks for the presence of one person; whether typing also needs it is not documented, so it is called once per watch       | code, open until the real phone | `lib/Socket/chats.js`; real-phone check in `docs/self-hosting.md` (the sandbox cannot reach WhatsApp). Failure shows nothing and breaks nothing |
| `*text*` is bold in WhatsApp                                                                                                                       | doc                             | WhatsApp formatting help                                                                                                                        |

## Shape

Reuses the preferences of `/me`, the `@` list of the composer, the presence queue and the online
keeper. Rules run in `packages/db/src/quick-replies.ts` (new), `inbox.ts`, `apps/web/lib/quick-replies.ts`
(new) and `apps/wa-gateway/src/online.ts`, all reached by tests.

1. Quick replies: `apps/api/src/inbox-tools-routes.ts` (new) -> `quick-replies.ts`, table `quick_replies` (door 1), audit, no realtime: the composer loads the list when the conversation opens, keeps it per company, and refreshes it in the background each time the list opens.
2. Signature: `PATCH /me/preferences` -> `users.sign_messages`, `users.signature` (door 2) -> `postMessage` stores `payload.signature` and puts `*Name:*` and a line break before the text of the send job only. `messages.text` stays what was typed, so search, previews and the AI context are unchanged.
3. Viewing: the open chat, visible and used in the last 5 min, posts `POST /conversations/:id/viewing` every 20 s -> Redis sorted set `inbox:viewing:<conversationId>` (45 s) -> answer with the other viewers; joining or leaving publishes `viewing` when somebody else is there.
4. Customer typing: the same heartbeat, when the number has `show_typing`, queues `wa.presence.watch` on `wa-presence-<numberId>` (door 3) -> `session.ts` -> `OnlineKeeper.hold(45 s)`, `presenceSubscribe` once -> `presence.update` of a watched one-to-one chat -> `publishRealtime` `{kind: 'typing', conversationId, typing}` -> the chat header.

```mermaid
sequenceDiagram
  participant W as apps/web chat
  participant A as apps/api
  participant R as Redis
  participant G as apps/wa-gateway
  W->>A: 3. POST viewing (every 20 s while visible)
  A->>R: viewer set, 45 s
  A-->>W: other viewers
  A->>G: 4. wa.presence.watch (only if show_typing)
  G->>G: hold online 45 s, subscribe
  G->>R: rt:events {typing, composing}
  R->>W: header shows typing
```

**Changes underneath**

| Front       | What changes                                                                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | the online keeper served bot typing only (AD-068); it now also holds for a watch on an opted-in number. The 2 min cap applies to bot typing without a hold |
| stored data | additive columns and one table; nothing to migrate                                                                                                         |
| readers     | the inbox ignores the two new realtime kinds for its list; other screens listen by kind                                                                    |
| shared code | `waSendSchema.text` max 4096 -> 4200 for the signature line; `postMessage`, callers: `routes.ts`, `media-routes.ts`                                        |

## Surface

| Route                                | In                              | Out                                 | Status                                                                      | Who                       |
| ------------------------------------ | ------------------------------- | ----------------------------------- | --------------------------------------------------------------------------- | ------------------------- |
| `GET /quick-replies?companyId`       |                                 | `[{id, companyId, shortcut, text}]` | 200, 404                                                                    | member                    |
| `POST /quick-replies`                | `companyId, shortcut, text`     | the row                             | 201, 400 `invalid_quick_reply`, 403, 404, 409 `name_taken`, `limit_reached` | company admin, master     |
| `PATCH /quick-replies/:id`, `DELETE` | `shortcut?, text?`              | the row, 204                        | same                                                                        | company admin, master     |
| `PATCH /me/preferences`              | `signMessages?, signature?`     | `/me`                               | 200, 400                                                                    | self                      |
| `POST /conversations/:id/viewing`    | `tab` (uuid of the browser tab) | `{viewers: [{id, name}]}`           | 200, 404                                                                    | who sees the conversation |
| `DELETE /conversations/:id/viewing`  |                                 |                                     | 204, 404                                                                    | same                      |
| `PATCH /numbers/:id`                 | `{showTyping}`                  | `{id, showTyping}`                  | 200, 400, 403, 404                                                          | company admin, master     |

## Landing

| One-way door | Literal shape                                                                                                                                                            | Alternative rejected                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 1. table     | `quick_replies(id, agency_id, company_id, shortcut, text, created_at, updated_at)`, unique `(company_id, lower(shortcut))`, forced RLS                                   | per person: the backlog says per company                                         |
| 2. signature | `users.sign_messages boolean default false`, `users.signature text null` (null = the person's name); `messages.payload.signature`                                        | the signed text in `messages.text`: pollutes search, previews and the AI context |
| 3. job       | `{type: 'wa.presence.watch', numberId, agencyId, companyId, conversationId, jids: 1..2, at}` on `wa-presence-<numberId>`; `wa_numbers.show_typing boolean default false` | always online: silences the phone (AD-027)                                       |
| 4. realtime  | kinds `viewing`, `typing`; field `typing: composing, recording, paused`                                                                                                  | a new channel: one stream is enough                                              |

## Criteria

### S1: Quick replies

1. The api SHALL store a quick reply with a shortcut matching letters, digits, `-` and `_`, 1 to 30 characters, lower-cased, unique in the company ignoring case, and a text of 1 to 4096 characters.
   - `/Oi` -> stored `oi`; `bom dia` -> 400; a second `OI` -> 409 `name_taken`; the same in another company -> accepted
2. IF the company has 200 quick replies THEN creating one SHALL answer 409 `limit_reached`.
3. IF the caller is a member and not an admin THEN writes SHALL answer 403; an id of a company they cannot see, 404. Every member SHALL list them.
4. Each write SHALL add one audit row `quick_reply.created`, `.updated` or `.deleted` with the shortcut and never the text.
5. WHEN an admin opens Team, tab "Quick replies" THEN the screen SHALL list them by shortcut and offer create, edit and delete with a confirmation.
6. WHEN the message box starts with `/` and has no space yet THEN the composer SHALL list the company's quick replies whose shortcut starts with what follows, then those whose shortcut or text contains it, 8 at most, ignoring case and accents; Esc closes it until the text changes. A "Quick replies" button in the composer SHALL open the same list, also on a phone.
7. WHEN the attendant presses Enter, Tab or clicks an item THEN its text SHALL replace the `/query`, or, opened from the button, enter at the caret keeping what was typed; the box is focused with the caret after it and nothing SHALL be sent. With the list loaded and no match, `/x` is an ordinary text and Enter sends it; while the list is loading or failed to load, Enter on `/x` SHALL not send and the list says so with a retry.
8. `{{nome}}` SHALL become the contact's name and `{{atendente}}` the attendant's; with no name, the comma or space before it goes too, as in the bot's texts. In a group `{{nome}}` is empty.
9. WHILE Internal note is on the list SHALL not open.

### S2: Signature

10. WHEN a person switches "Sign my messages" on in the profile THEN the texts and the file captions they send SHALL reach the customer as `*<signature>:*`, a line break, and the text; the signature is their own name until they type another, 1 to 40 characters, one line, without `*`, `_`, `~` or backticks.
11. It SHALL be off by default and per person; a file with no caption and a voice note carry none.
12. Notes, bot messages and phone messages SHALL never be signed.
13. WHEN the same `clientMessageId` is posted again after the signature changed THEN the queued text SHALL be the stored one.
14. The timeline SHALL show the text as typed, with "signed" beside the author, and the profile a preview of what the customer reads.

### S3: Who is viewing

15. WHILE another attendant has the same conversation open in a visible tab THEN the chat SHALL show their name within 2 s of them opening it, and stop within 2 s of them leaving, or within about a minute if their browser died.
16. The caller SHALL never see themselves, whatever the number of tabs.
17. IF the conversation is not visible to the caller THEN both routes SHALL answer 404 and store nothing.
18. WHEN nobody else is viewing THEN no event SHALL be published.

### S4: Customer typing

19. WHILE an attendant has a one-to-one conversation open and visible, WHEN the customer types or records THEN the chat header SHALL show it, and clear it on pause, on a new message or 20 s after the last sign.
20. It SHALL work only on numbers where an admin switched "Show when the customer is typing" on, in the Numbers card; off by default; the switch says that the phone may stop notifying new messages meanwhile. Writes audit `number.typing`.
21. IF the number is off, disconnected, or the conversation is a group THEN no watch SHALL be queued.
22. The gateway SHALL be online during a hold and offline when it ends, unless bot typing keeps it for its idle time; a hold is not cut by the 2 min cap.
23. Only chat states of a chat under watch SHALL be published, repeated at most every 3 s.
24. IF going online fails THEN the watch SHALL be dropped, with no retry loop.
25. IF the page had no pointer, key, scroll or touch for 5 min THEN the chat SHALL stop its heartbeat: the person is no longer shown as viewing and the number goes offline when the hold ends; using the page again SHALL resume both.

## Out of scope

| Excluded                                       | Why                                 |
| ---------------------------------------------- | ----------------------------------- |
| files in quick replies, personal quick replies | not asked; ideas for the backlog    |
| "typing" of a colleague                        | the item asks who is viewing        |
| the attendant's typing shown to the customer   | not asked; needs the number online  |
| typing in the conversation list                | only open conversations are watched |

## Side effects

| Item               | Applies? | Where                                                      |
| ------------------ | -------- | ---------------------------------------------------------- |
| Audit sentence     | yes      | 4, 20                                                      |
| Tenant isolation   | yes      | door 1, `findRlsGaps`                                      |
| Access             | yes      | 3, 17, 20                                                  |
| Error texts        | yes      | `invalid_quick_reply`, `invalid_signature`                 |
| Queue or job       | yes      | door 3; no new queue                                       |
| Realtime           | yes      | door 4                                                     |
| Migration          | yes      | additive                                                   |
| Screen or control  | yes      | composer, Team tab, profile, Numbers card, both sizes, e2e |
| WhatsApp behaviour | yes      | self-hosting: signature and typing steps                   |
| Decisions          | yes      | one AD, narrows AD-068                                     |

## Assumptions

- WhatsApp delivers chat states after one `presenceSubscribe` per watch; only the real-phone check can prove it.

## Answers

By the product-owner proxy, 2026-12-21:

- Q1 who writes quick replies: admins; everyone uses them. They are company texts sent to customers.
- Q2 customer typing: opt-in per number, off by default, with the notification warning.
- Q3 signature: per person, in the profile, off by default.
- Q4 `/`: only at the start of the box, so dates and links never open it; the button covers the middle of a text.
