# Special messages in the inbox: menus, codes, polls, locations and contact cards

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - the six are carried by criteria 10, 16, 17, 18 and Out of scope - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** criterion 17, 2026-12-22 - release 2 merges before a real phone received a poll and returned a vote; decided by the project's coordinator (not by Renato), because the button is easy to take back and earlier inbox features went live the same way. The real-phone poll test (self-hosting step 16) is still open
**Review:** release 1 sent at 609ecae ; release 2 at c335031 - review.md
**Fix pass:** release 1 done - all nine findings fixed (1 high, 2 medium, 6 low); release 2 done - all seven (1 high, 3 medium, 3 low)
**Side effects check:** release 1: access (no new route), realtime, queues (doors 1, 3, 4), migration (none), screen, copy, previews, bots, AI, deletion, WhatsApp behaviour, contact data, docs, decisions - found: a deleted message kept its transcript, now removed; contact data goes to the `lgpd` backlog item at the merge
**Docs check:** user-guide, architecture (inbound, updates), self-hosting (step 16), decisions, STATE, AGENTS.md of wa-gateway, shared, db, web, e2e - changed; README and bot-engine's AGENTS.md need nothing
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 2 - high: 5 - medium: 4, all changed the plan: C1 a cut emoji or a NUL makes Postgres refuse the row: one cleaner, tested on a real database (9); C2 Baileys keeps only the last of several votes in one buffer: votes are read from their own message and decrypted there (15); H1 a repeated poll went as plain text (13); H2 votes carry their time (15); H3 voter identity fixed per chat (15); H4 votes stored and published from release 1 (17); H5 a row's description broke bot matching (4); M1 restricted messages arrive as stubs, and the notice must not reach the bot (5); M2 edits of a menu with a picture (11); M3 the AI read deleted messages (10); M4 whole-message caps, options never cut before the body (9)

## Problem

A menu with buttons, a list, a one-time code, a poll, an event or a product that reaches a connected
number shows as "unsupported message": `toInbound` (`apps/wa-gateway/src/normalize.ts`) maps every
type it does not name to kind `other` and drops the content for good, so the bot, the AI agent and
the attendant see nothing. The customer's own answer to a menu (a button or row they tapped) is lost
the same way. A contact card also reads "unsupported" in the bubble and loses its phone; a named
place loses its name and address; an album adds an empty "unsupported" bubble before its photos.
Evidence: backlog item `q1h33wkfmgdf1m17hz0z`, approved by Renato; the `default` branch of
`toInbound`; `kindLabel` in `apps/web/lib/format.ts`.

When this ships the attendant reads these messages as cards, copies a code with one press, and the
bot and the AI read an equivalent text. The attendant can also send a poll and see the votes.

## Must never

| Must never                                                             | Mechanism                                                                                                                                                     | Criterion |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A strange or huge special message makes the whole message disappear    | one cleaner for every string (no NUL, no half emoji), caps per list and in total; the reader falls back to `other`; `special` parses as absent when it is bad | 9         |
| A code its sender hid from linked devices reaches the panel, bot or AI | `maskLinkedDevices` and placeholder messages store no content, only "see it on the phone"                                                                     | 5         |
| A button in the panel sends something or opens a dangerous address     | reply options are plain text; only `http` and `https` addresses become links                                                                                  | 2, 3      |
| A poll goes out twice, or stays "sending" forever                      | the `clientMessageId` contract of AD-011; the gateway learns the job one release before the api can queue it (AD-077)                                         | 14, 17    |
| Votes counted twice, lost in a burst, or undone by an older one        | one entry per voter with the vote's time; only a newer vote replaces it; each vote is read from its own message                                               | 15        |
| Message content in logs                                                | no new log line carries content (AD-006)                                                                                                                      | 9         |

## External behavior

| Behavior relied on                                                                                                                                                              | Verified by | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types that arrive in Baileys 7.2.4                                                                                                                                              | doc         | `protococktail` `IMessage`: `buttonsMessage`, `listMessage`, `templateMessage` (`hydratedTemplate`, `hydratedFourRowTemplate`, `interactiveMessageTemplate`), `highlyStructuredMessage.hydratedHsm`, `interactiveMessage` (`nativeFlowMessage`, `carouselMessage`), the four replies, `pollCreationMessage` and V2, V3, V5, V6 (V4 is a wrapper), `eventMessage`, `productMessage`, `orderMessage`, `groupInviteMessage`, `ptvMessage`, `lottieStickerMessage` (wrapper), `albumMessage`, `placeholderMessage` |
| Baileys keeps the secret of every poll sent or received in the auth key store, and a vote also arrives as its own `messages.upsert`                                             | doc         | `lib/Utils/message-secret-store.js`; `decryptMessageAddon` is exported; options come as SHA-256 hashes (`getAggregateVotesInPollMessage`)                                                                                                                                                                                                                                                                                                                                                                      |
| The `messages.update` Baileys emits for votes loses all but the last vote of one buffer                                                                                         | sandbox     | `event-buffer.js` merges with `Object.assign`; three votes in, one out (2026-12-22)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `auth-store.ts` stores any key type, so `message-secret` too                                                                                                                    | doc         | `keys.set` loops over every type of the data                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| A "copy code" button is either native flow `cta_copy` with `copy_code`, or a template url button to `www.whatsapp.com/otp/code/` with the code in `code` after the prefix `otp` | assumed     | first: `buildNativeFlowButton`; second: Meta's authentication templates, from memory; read tolerantly, an unknown shape stays a normal link                                                                                                                                                                                                                                                                                                                                                                    |
| Authentication templates may be hidden from linked devices                                                                                                                      | doc         | proto `maskLinkedDevices`, `placeholderMessage` type `MASK_LINKED_DEVICES`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Sending a poll from a normal account                                                                                                                                            | doc         | Baileys builds it like WhatsApp Web does; polls are a feature of every WhatsApp account. Real-phone step added                                                                                                                                                                                                                                                                                                                                                                                                 |
| Sending buttons, lists or templates from a normal account                                                                                                                       | doc         | not stable: see "Impossible"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### Impossible: sending buttons, lists and templates

Baileys 7.2.4 has the functions, but WhatsApp offers these messages only to its Business API.
Baileys itself says a `buttonsMessage` is dropped and templates render only with a node the server
adds for Business API senders (`interactive-messages.js`); lists and native flow depend on a forged
`<biz>` node. Library maintainers describe WhatsApp breaking each workaround in turn (2021, 2022,
2023) until they removed the feature
(https://dev.to/purpshell/buttons-and-lists-get-deprecated-by-many-libraries-54h). Nothing we can
test here says it is safe for the number. Not built; a numbered text menu stays the way for bots.

## Shape

The gateway turns each type into a text everyone already reads plus an optional structure for the
screen. A menu without media is kind `text`, with media it is that media's kind and the text is its
caption, so previews, quotes, bot conditions, the AI context and links need no new case.

1. WhatsApp -> `toInbound` (exists) -> `src/special.ts` (new): `{kind, text | caption, media, special}`
2. `wa.message.inbound` (exists, door 1) -> `ingestInboundTx` (exists) -> `messages.text`, `payload.special` (door 2)
3. `getTimeline` (exists) -> `special` -> bubble `SpecialCard` (new)
4. Vote: `messages.upsert` with `pollUpdateMessage` -> `SocketLike.pollVote` (new, decrypts) -> `toPollVote` (new) -> `wa.message.update` `poll_vote` (door 3) -> `applyMessageUpdate` (exists) -> `payload.votes`
5. Poll: composer dialog (new) -> `POST /conversations/:id/messages` with `poll` -> `postMessage` (exists) -> `wa.message.send` with `poll` (door 4) -> gateway

```mermaid
flowchart LR
  W[WhatsApp] -->|1| N["normalize.ts (exists), special.ts (new)"]
  N -->|"2. special (door 1)"| I["ingestInboundTx (exists)"]
  N -->|"4. poll_vote (door 3)"| U["applyMessageUpdate (exists)"]
  I --> P[("messages.payload.special, votes (door 2)")]
  U --> P
  P -->|3| B["SpecialCard (new)"]
  C["poll dialog (new)"] -->|5| M["postMessage (exists)"]
  M -->|"wa.message.send poll (door 4)"| G["gateway processSend (exists)"]
  G --> W
```

**Changes underneath**

| Front       | What changes                                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | no new kind; `other` now means only what has no text at all                                                                                                         |
| stored data | `payload.special`, `payload.votes`; no migration. Old messages stored as `other` keep their label: their content was never stored                                   |
| readers     | bot input, `contextText`, previews and quotes read `text` or `caption` as today; `[Localização]` preview gains the place; labels of location and contact for the AI |

## Landing

| One-way door     | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Alternative rejected                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1. inbound field | `special?: {type:'menu', title?, body?, footer?, menuLabel?, actions?:[{type:'reply'\|'url'\|'call'\|'copy', text, value?}], sections?:[{title?, rows:[{title, description?}]}], cards?:[{title?, body?, footer?, actions?}]} \| {type:'poll', question, options:string[], multiple} \| {type:'event', name, description?, place?, startsAt?, endsAt?, link?, canceled?} \| {type:'contacts', contacts:[{name, phones:string[]}]} \| {type:'choice', text, description} \| {type:'phone_only'}` | new kinds: a worker one deploy behind would refuse the message, and every reader would need a case |
| 2. stored        | the same object in `messages.payload.special`; `payload.votes: {<voter>: {options: string[], at: ISO}}`, voter `me`, `contact` (one-to-one) or the participant's jid                                                                                                                                                                                                                                                                                                                            | a table: read only with its message                                                                |
| 3. update        | `change:'poll_vote', vote: {voter, voterAlt?, hashes: string[] (sha-256 hex), at}`; `edited` may carry `special`                                                                                                                                                                                                                                                                                                                                                                                | names from the gateway: it does not keep the poll                                                  |
| 4. send          | `wa.message.send` `poll?: {question, options: 2..12, multiple}`, without `text`, so an older gateway reports it failed instead of sending text; release 1 teaches the gateway, release 2 lets the api queue it                                                                                                                                                                                                                                                                                  | one release: the api could queue a job an older gateway fails                                      |

## Criteria

### S1: Receive and show (release 1)

1. WHEN a buttons, list, template, highly structured, interactive or carousel message arrives THEN it SHALL be stored with a text of its title, body, footer and options, one per line, an address or phone after its option, and `special` type `menu`; with a picture, video or document in its header it has that kind, its file and the text as caption.
2. The bubble SHALL show title, body, footer (muted) and the options as a read-only list: reply options as plain text, list rows under their section titles with descriptions, cards of a carousel one after the other; an `http(s)` option is a link that shows its host and opens in a new tab, a phone shows its number; any other address is plain text.
3. WHEN an option copies a code (`cta_copy`, a one-time-code address, a Pix key or Pix code) THEN the bubble SHALL show the code and a "Copiar código" button that copies it and says "Copiado"; if copying fails it says so and the code stays selectable.
4. WHEN a person answers a menu (button, template button, list row or native flow) THEN the message SHALL be a text with the chosen option's title alone, quoting the menu; a bot condition matches it like typed text; a row's description shows muted under it.
5. IF the sender hid the message from linked devices, or WhatsApp sent a placeholder or a restricted-message stub (`sender_drop`, `hosted`) in its place, THEN no content SHALL be stored (kind `other`, `special` `phone_only`); the bubble and the preview say that it can be seen only on the phone, and no bot turn runs on it.
6. WHEN a location arrives THEN its name, address and live-location caption SHALL be its text, shown under the map link and in the preview; WHEN a contact card arrives, one or several, THEN the bubble SHALL show each name with its phones and a copy button, and the text SHALL hold the names and phones. Old contact messages show their name instead of "unsupported".
7. WHEN a poll or an event arrives THEN the bubble SHALL show the question and options, or the name, date, place, description, link and whether it was canceled; the text says the same. A product, an order and a group invite become a text with name, price, count or link when they have them.
8. A video note SHALL arrive as a video and an animated sticker as a sticker; types wrapped in a container Baileys does not open SHALL be read from inside it. An album header, a pin, and key or history exchange SHALL store nothing and never start a bot.
9. Every string SHALL lose NUL and lone surrogates and be cut without splitting an emoji (body 4096, address 2000, others 300), lists too (30 options, 100 rows, 10 cards, 20 contacts of 5 phones, 20 poll options); the composed text is at most 1900 characters and shortens the body before the options, so the AI (2000 per message) sees them; a `special` above 64 KB or that fails its schema is dropped and the text stays. A message that cannot be read SHALL still be stored as `other`.
10. The AI SHALL read each of these messages by its text, with Portuguese labels for location (with coordinates) and contact; the timeline, quotes and synced history use the same text. Deleting a message SHALL remove `special` and `votes` from its row, and the AI reads a deleted message only as deleted.
11. WHEN a special message is edited THEN its text (its caption when it has a file) and structure SHALL be replaced by the new ones; an edit with neither changes nothing.

### S2: Polls

12. An attendant who may reply SHALL open "Enquete" beside the attach button, write a question (1-255 characters) and 2 to 12 different options (1-100 characters), choose whether several answers are allowed, and send; nothing is sent while a field is invalid, and the dialog keeps what was typed when the api refuses.
13. WHEN the api gets `poll` THEN it SHALL apply every rule of a reply (ownership, group rules, repeats by `clientMessageId`), refuse an invalid poll or one combined with a note, text or mentions with 400 `invalid_poll`, and store kind `text` with `special` type `poll`. A poll carries no signature. A repeat of a pending poll queues the poll again; the same id used for a poll and a text answers 409.
14. The gateway SHALL send it as a WhatsApp poll, with one or any number of choices, and report as any send.
15. WHEN a vote arrives for a poll sent or received by the number THEN the voter's entry SHALL be replaced unless it is as new or newer, hashes that match no option are ignored, and the bubble SHALL show votes per option, live (a poll from synced history shows no count until a vote arrives: history brings none). Several votes in one burst all count. The business's own vote is `me`; a one-to-one customer is one voter whatever id they use; a group member is found by either id.
16. WHEN a customer gives their first vote, in a one-to-one chat, in a poll of the business, at most 24 h old, THEN the conversation SHALL count one unread, move up with the preview "Votou: <options>" (only forward in time) and, if resolved, reopen as a message would; it never starts a bot turn. A changed or removed vote only updates the counts, and the preview while it still shows that vote. In a group a vote only updates the counts.
17. Release 1 carries S1, the gateway and worker side of polls and votes (doors 1-4) and their display; release 2 carries the dialog and the api (12, 13). Release 2 merges only after release 1 is live (AD-077) and after a real phone received a poll and returned a vote, or Renato accepts to test after the merge. In the few minutes of a deploy when a new gateway meets an old worker, a message keeps its text without the card and a vote is lost: accepted.

18. Search: the inbox has no message search; `text` and `caption` hold the words for the day it exists.

## Out of scope

| Excluded                                | Why                                                          |
| --------------------------------------- | ------------------------------------------------------------ |
| sending buttons, lists, templates       | see Impossible                                               |
| pressing a menu's option from the panel | the item says read-only; the attendant can type the answer   |
| polls sent by bots or AI                | new flow step; an idea for the backlog                       |
| answering events, paying orders         | not asked                                                    |
| showing who voted                       | count is enough in a one-to-one chat; a group can come later |
| content of old "unsupported" messages   | never stored                                                 |

## Side effects

| Item               | Applies? | Where                                                                                                                       |
| ------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| Access             | yes      | 13, same route and checks                                                                                                   |
| Error texts        | yes      | `invalid_poll`                                                                                                              |
| Queue or job       | yes      | doors 1, 3, 4; no new queue                                                                                                 |
| Realtime           | yes      | existing `message` event for votes                                                                                          |
| Screen or control  | yes      | bubble, poll dialog, both sizes, e2e                                                                                        |
| Copy               | yes      | all new texts                                                                                                               |
| WhatsApp behaviour | yes      | self-hosting: a real-phone step for menus, codes and polls                                                                  |
| Contact data       | yes      | `payload.special` and `payload.votes` (other people's names and phones in contact cards), noted for the paused erasure item |
| Decisions          | yes      | AD-081: a special message is a text plus an optional structure, never a new kind                                            |

## Assumptions

| Assumption                      | Chosen default                         | Rationale             | Confirmed?      |
| ------------------------------- | -------------------------------------- | --------------------- | --------------- |
| the one-time-code address shape | code read when it matches, else a link | cannot be tested here | real-phone step |

**Open questions:** none.

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 codes hidden from linked devices: "Yes, honour hidden codes. The sender chose to keep the code on the phone" - criterion 5
- Q2 sending polls: "Yes, polls as release 2", after one real poll was tested - criteria 12-17
- Q3 a vote as unread: "Yes, a vote counts as unread and reopens", only the first and only when recent - criterion 16
- Q4 Pix keys: "Yes, copy only. No payment, QR or order handling" - criterion 3

## Sources

- Backlog item `q1h33wkfmgdf1m17hz0z` of the factory dashboard - binding - scope
