# Read receipts: the customer sees blue ticks only when the person handling the conversation chose "Mark as read"

**Approved**: 2026-12-20 - product-owner proxy: "I APPROVE: under the conditions that (1) the Must never section gains the line \"the receipt never puts the number online / sends no presence\", with a mechanism (`markOnlineOnConnect: false` kept; the read worker only calls `readMessages`) and a criterion with a FakeSocket test; (2) criterion 3/4 and the Assumptions table say explicitly that the owner marks whatever their role (an assigned master/admin included) and that looking without being the owner never marks; (3) a 503 in `/read` can't show an error at every refresh nor cause new calls outside the triggers of criterion 16; (4) the answers Q1–Q8 are recorded in the Answers section of plan.md and the Assumptions lines become \"Confirmed? y (PO proxy)\"" - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at 8523412
**Fix pass:** done - finding 1: after a failed `/read` the panel pauses live-refresh calls for 5 s (`READ_RETRY_PAUSE_MS`), so the refresh its own realtime event causes no longer calls `/read` again; opening, the tab turning visible and checking the box still call it (criterion 16a; checked in the browser with a 503 stubbed after the real call: 2 calls, both from the dev StrictMode double mount, was 3). Notes not fixed (listed in review.md): duplicate receipts from two parallel calls or a late queue after the 5 s timeout are accepted as harmless pending the README step 6 check
**Break the plan:** round 1 - critical: 1 - high: 0 - C1 an endless refresh-and-read loop: every `/read` publishes a realtime event, the tab refreshes, and a `whatsappUnread` above 0 that the viewer cannot clear (not the owner, box unchecked, 503) calls `/read` again forever, loading api, Postgres, Redis and every panel of the company: `whatsappUnread` now counts only for the viewer who can mark (criterion 17) and `/read` publishes only when something changed (criterion 17a, Must never row)

## Problem

SuperBaileys never tells WhatsApp that a customer's message was read. The gateway never calls
Baileys `readMessages` (`apps/wa-gateway/src/socket.ts` exposes no such call, and the socket runs
with `markOnlineOnConnect: false`), and `POST /conversations/:id/read` only zeroes the panel's own
unread count (`markRead` in `packages/db/src/inbox.ts`). So the customer's messages stay at two
grey ticks forever, even while an attendant is answering them: the customer cannot tell that
someone saw the message, and the business has no way to show it. Renato does not want the opposite
either: messages turning blue just because somebody glanced at the inbox, or because a reply went
out. Evidence: the repository at `15e5725` (2026-12-20); Renato, 2026-12-20: "don't the messages become read? only when it is assigned to someone, and if the person leaves \"Mark as read\" ticked. Of course, if they reply, it marks too - because it shows they read it" (translated) and then "actually, ignore the part about replying marking... better to leave a checkbox" (translated).

(Since 2026-12-21 the switch shows in every conversation: criterion 15.)
When this ships, the attendant who has a conversation assigned to them sees a "Mark as read"
checkbox in the conversation. While it is checked and they have the conversation open on screen,
the customer's messages in it turn blue on the customer's phone. Nobody else's viewing marks
anything, a waiting (unassigned) conversation is never marked, and a reply alone never marks.

## Must never

| Must never                                                                                                                                                                                                         | Mechanism                                                                                                                                                                                                                                                                                                   | Criterion     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| A customer's message is marked read on WhatsApp without the person handling the conversation having chosen it (someone else opened it, it is unassigned, the bot holds it, a reply went out, the box is unchecked) | `collectReadReceipts` in `@superbaileys/db` returns nothing unless the conversation is `open`, `owner_type = 'user'`, the owner is the caller and the caller's `mark_read_on_whatsapp` is true; it is called only from `POST /conversations/:id/read`; `postMessage` and the worker never enqueue a receipt | 3, 4, 5, 6, 7 |
| A receipt goes to the wrong chat or for another tenant's message                                                                                                                                                   | ids come from `messages` read through `withTenant` (forced RLS, AD-003) filtered by the conversation id and `direction = 'in'`; the chat id sent is the one WhatsApp delivered the message on (`payload.chatJid`, stored by the worker), never rebuilt from the contact                                     | 8, 9          |
| Read receipts spend the number's send budget or delay customer replies                                                                                                                                             | receipts travel on their own queue `wa-read-<numberId>` (door 2), not `wa-send-<numberId>`, and do not pass the send limiter                                                                                                                                                                                | 12            |
| Two gateways send for the same number                                                                                                                                                                              | only the lock holder consumes `wa-read-<numberId>`, like sends (AD-009)                                                                                                                                                                                                                                     | 11            |
| A receipt job loops forever or piles up while the number is offline                                                                                                                                                | the job waits for an open socket in 5 s delays and is dropped once 24 h old                                                                                                                                                                                                                                 | 13            |
| Sending a read receipt puts the number "online" on WhatsApp (the business's phone would stop getting notifications)                                                                                                | `markOnlineOnConnect: false` stays; the read worker calls only `readMessages`, never `sendPresenceUpdate`                                                                                                                                                                                                   | 13a           |
| The panel loops calling `/read` and refreshing (each call publishes an event that refreshes every panel of the company)                                                                                            | `whatsappUnread` is 0 for a viewer who cannot mark; `/read` publishes only when it changed the panel count or queued a receipt                                                                                                                                                                              | 17, 17a       |
| A failure to queue a receipt loses the panel's "read" for the attendant, or the reverse marks rows that were never queued                                                                                          | the panel's unread count is zeroed as today; receipt rows are stamped `wa_read_sent_at` only after the job was queued, so a failed queue leaves them for the next open                                                                                                                                      | 10            |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                            | Verified by | Evidence                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sock.readMessages(keys)` sends one `receipt` node per chat with the message ids, type `read` when the business's privacy setting "Read receipts" is on and `read-self` (no blue ticks for the customer) when it is off; keys with `fromMe: true` are skipped | doc         | Baileys 7.2.4 source, `lib/Socket/messages-send.js` `readMessages`/`sendReceipts`/`sendReceipt` and `lib/Utils/messages.js` `aggregateMessageKeysNotFromMe` (read 2026-12-20, the pinned version, AD-012) |
| Baileys never sends a read receipt on its own; incoming messages get only delivery receipts (`inactive` while not marked online)                                                                                                                              | doc         | same source, `lib/Socket/messages-recv.js` lines 2070 and 2282: only delivery, `inactive` and `hist_sync` receipts (read 2026-12-20)                                                                      |
| `readMessages` first fetches the privacy settings once per socket (cached)                                                                                                                                                                                    | doc         | `lib/Socket/chats.js` `fetchPrivacySettings` caches `privacySettings` until a privacy update (read 2026-12-20)                                                                                            |
| The customer's phone shows blue ticks after such a receipt from a linked device that is not marked online                                                                                                                                                     | assumed     | cannot be run here: `web.whatsapp.com` is blocked in the sandbox (AD-012). `blocks go-live`: a new step 6 of the README real-phone check, run by Renato                                                   |
| Sending the same read receipt twice is harmless (the message is already read)                                                                                                                                                                                 | assumed     | WhatsApp Web itself repeats receipts on reconnect; `blocks go-live` with the same README step (open the conversation twice)                                                                               |

## Shape

This reuses the inbox's `POST /conversations/:id/read` (exists), the ownership rules of
03-inbox (`status`, `owner_type`, `owner_user_id`), the per-number queue pattern of the gateway
(send and media, AD-011, AD-019) and the lock that decides which gateway owns a number (AD-009).
Every rule that decides whether a receipt goes out (who is the owner, the preference, which
messages are still unmarked, the cap per job) runs in `@superbaileys/db` (`collectReadReceipts`,
`stampReadReceipts`) and the api route, driven by Vitest against real Postgres and Redis; the
gateway only turns a job into `readMessages`, tested with the FakeSocket harness; the web decides
only when the conversation counts as on screen (a pure function with a unit test).

1. worker `ingestInbound` (exists, changes) - stores the chat id WhatsApp delivered the message on as `messages.payload.chatJid` (door 1)
2. attendant -> `apps/web` conversation (exists, changes) - shows the "Mark as read" switch (criteria 14, 15); toggling it calls `PATCH /me/preferences` (new), which writes `users.mark_read_on_whatsapp` (door 1)
3. `apps/web` conversation (exists, changes) - while the conversation is on screen (tab visible) it calls `POST /conversations/:id/read` when the panel count or the WhatsApp count (`whatsappUnread`, new on `GET /conversations/:id`) is above 0, on open, on each refresh and when the box is checked
4. `apps/api` `POST /conversations/:id/read` (exists, changes) - zeroes the panel count as today; then `collectReadReceipts` (new) returns the newest 100 inbound messages of the conversation with a WhatsApp id and a `chatJid` and no `wa_read_sent_at`, only when the caller owns the open conversation and has the preference on
5. `apps/api` (changes) - queues one `wa.message.read` on `wa-read-<numberId>` (door 2) with those keys, then `stampReadReceipts` sets `wa_read_sent_at` (door 1)
6. `apps/wa-gateway` session (exists, changes) - the lock holder's read worker calls `sock.readMessages` once the socket is open; a job older than 24 h is dropped
7. out: the customer's phone shows blue ticks (or nothing, if the business turned read receipts off on its phone)

```mermaid
flowchart LR
    W[1. worker ingestInbound, exists] -->|1. messages.payload.chatJid| DB[(Postgres, exists)]
    U[attendant] --> WEB[2-3. apps/web conversation, exists]
    WEB -->|"2. PATCH /me/preferences, new"| API[apps/api, exists]
    WEB -->|"3. POST /conversations/:id/read"| API
    API -->|"4. collectReadReceipts / 5. stamp"| DB
    API -->|"5. wa.message.read, door 2"| Q[["5. wa-read-<numberId>"]]
    Q -->|6. lock holder| GW[apps/wa-gateway session, exists]
    GW -->|"6. readMessages"| WA((WhatsApp))
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "read" meant only the panel's unread count; now the panel count and the WhatsApp receipt are two things: the count still zeroes for anyone who opens the conversation (unchanged), the receipt follows the rules above                                                                                                                                                                                                                                                                                                                                      |
| stored data | nothing to migrate: messages stored before this feature have no `payload.chatJid` and are never receipted; `mark_read_on_whatsapp` starts false for everyone, `wa_read_sent_at` null                                                                                                                                                                                                                                                                                                                                                                        |
| readers     | `GET /conversations/:id` adds `whatsappUnread`; `GET /me` adds `preferences.markReadOnWhatsApp`; the conversation screen reads both                                                                                                                                                                                                                                                                                                                                                                                                                         |
| shared code | `markRead` (`packages/db/src/inbox.ts`) keeps its behaviour - callers: `apps/api/src/routes.ts` (`POST /conversations/:id/read`), `packages/db/test/inbox.test.ts`; `ingestInbound` payload gains `chatJid` - callers: `apps/worker` inbound consumer, db and worker tests; `SocketLike` gains `readMessages` - implementers: `baileysSocketFactory`, `apps/wa-gateway/test/harness.ts` FakeSocket; `getConversation` result gains `whatsappUnread` - callers: `GET /conversations/:id`; `meOf` gains `preferences` - callers: `GET /me`, `POST /me/agency` |

```mermaid
erDiagram
    users ||--o{ conversations : "owns (owner_user_id)"
    conversations ||--o{ messages : "has"
    wa_numbers ||--o{ conversations : "receives"
```

New: `users.mark_read_on_whatsapp` (boolean, not null, default false), `messages.wa_read_sent_at`
(timestamptz, null), `messages.payload.chatJid` on inbound rows (door 1). No new table.

```mermaid
stateDiagram-v2
    [*] --> Unmarked : customer message stored with chatJid
    Unmarked --> Queued : owner with the box checked has it on screen
    Queued --> Stamped : job queued, wa_read_sent_at set
    Stamped --> Sent : lock holder's socket open, readMessages
    Stamped --> Dropped : job 24 h old, number never reconnected
    Unmarked --> Unmarked : someone else views / reply / box unchecked
```

## Surface

| Route                                    | In                              | Out                                      | Status                              | Who                                                                  |
| ---------------------------------------- | ------------------------------- | ---------------------------------------- | ----------------------------------- | -------------------------------------------------------------------- |
| `PATCH /me/preferences`                  | `{markReadOnWhatsApp: boolean}` | the `/me` body                           | `200`, `400 invalid_request`, `401` | any logged-in user, for themselves                                   |
| `GET /me` (changes)                      | -                               | adds `preferences: {markReadOnWhatsApp}` | `200`, `401`                        | as today                                                             |
| `GET /conversations/:id` (changes)       | -                               | adds `whatsappUnread: number`            | `200`, `404` invisible id, `401`    | as today                                                             |
| `POST /conversations/:id/read` (changes) | -                               | `204`                                    | `204`, `404` invisible id, `401`    | as today; the receipt part only for the owner with the preference on |

## Landing

| One-way door      | Literal shape                                                                                                                                                                                                                                                                                                                    | Alternative rejected                                                                                                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Stored fields  | migration `0009_read_receipts.sql`: `users.mark_read_on_whatsapp boolean not null default false`; `messages.wa_read_sent_at timestamptz`; partial index `messages_read_pending_idx on messages (conversation_id) where direction = 'in' and wa_read_sent_at is null`; inbound `messages.payload.chatJid` = the event's `chatJid` | the preference per conversation: it resets on every transfer and asks the attendant again each time, while Renato speaks of the person leaving it checked; rebuilding the chat id from the contact (`lid` or `jid`): a message delivered on the phone JID would get a receipt addressed to the LID, which nobody verified WhatsApp accepts |
| 2. Queue contract | queue `wa-read-<numberId>` (`waReadQueueName`), job `{type: 'wa.message.read', numberId, agencyId, companyId, at, keys: [{chatJid, waMessageId}] (1-100)}` in `@superbaileys/shared` with a zod schema, `WA_JOB_OPTIONS` plus 3 attempts from 5 s                                                                                | putting receipts on `wa-send-<numberId>`: they would spend the 20-per-minute send budget and queue behind replies                                                                                                                                                                                                                          |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the owner with the box checked marks a conversation read on WhatsApp (P1)

An attendant assigned to a conversation checks "Mark as read"; the gateway sends a read receipt
for the customer's messages in it.

**Acceptance Criteria**

1. WHEN the worker stores an inbound customer message THEN it SHALL keep the event's `chatJid` in `messages.payload.chatJid`
   - `chatJid` `5511…@s.whatsapp.net` → stored as is; `123…@lid` → stored as is; a `fromMe` message → not needed, not used
2. WHEN a logged-in user sends `PATCH /me/preferences` `{markReadOnWhatsApp: true}` THEN the api SHALL store it on their user and answer `200` with the `/me` body whose `preferences.markReadOnWhatsApp` is `true`; `GET /me` SHALL return the stored value (default `false`)
   - body `{markReadOnWhatsApp: "yes"}` → `400 invalid_request`; no session → `401`
3. WHEN the owner of an `open` conversation (`owner_type = 'user'`, whatever their role: agent, company admin or agency master) with `markReadOnWhatsApp` on calls `POST /conversations/:id/read` THEN the api SHALL queue one `wa.message.read` on `wa-read-<numberId>` with every inbound message of the conversation that has a WhatsApp id, a `chatJid` and no `wa_read_sent_at` (newest first, at most 100) and set their `wa_read_sent_at`
   - 3 unmarked inbound + 2 outbound + 1 note → one job with the 3 inbound keys; 130 unmarked → the newest 100, the other 30 on the next call
4. IF the caller of `POST /conversations/:id/read` is not the conversation's owner, or the conversation is `waiting` or `resolved`, or held by the bot, THEN the api SHALL queue no receipt and leave `wa_read_sent_at` null, and SHALL still zero the panel count as today
   - a master opens Ana's conversation → no job; Ana opens a `waiting` one → no job; a master who took the conversation and has the box checked → job
5. IF the owner's `markReadOnWhatsApp` is off THEN `POST /conversations/:id/read` SHALL queue no receipt
6. WHEN an agent replies (`POST /conversations/:id/messages`, a text, a file or a note) THEN the system SHALL queue no read receipt, whatever the preference
7. IF there is nothing unmarked (all stamped, or only messages stored before this feature, without `chatJid`) THEN the api SHALL queue no job
8. The receipt keys SHALL carry the `chatJid` each message was delivered on, and `fromMe: false`
   - one conversation with messages on `…@s.whatsapp.net` and on `…@lid` → both keys in one job, each with its own chat id
9. IF the conversation id is not visible to the caller THEN `POST /conversations/:id/read` SHALL answer `404` and queue nothing (AD-018)
10. IF queuing the job fails THEN the api SHALL leave `wa_read_sent_at` null on those rows (so the next call retries them) and answer `503 queue_unavailable`; the panel count SHALL already be zeroed
11. WHEN a `wa.message.read` job is on `wa-read-<numberId>` THEN only the gateway holding the number's lock SHALL consume it, calling `sock.readMessages` with the job's keys as `{remoteJid: chatJid, id: waMessageId, fromMe: false}` once the socket is open
12. The read worker SHALL be separate from the send worker: a queued receipt SHALL NOT count against `WA_SEND_PER_MINUTE` nor wait behind queued sends
13. IF the socket is not open THEN the job SHALL wait in 5 s delays; IF the job's `at` is more than 24 h old THEN the gateway SHALL drop it without calling WhatsApp; IF `readMessages` throws THEN the job SHALL be retried (3 attempts) and then kept as failed
    Criterion 13a follows 13 (PO proxy condition 1).

13a. WHEN the gateway processes a `wa.message.read` job THEN it SHALL call only `readMessages` on the socket (no presence update, no other call), and the socket SHALL keep `markOnlineOnConnect: false`

14. WHEN the owner opens the conversation in `/` THEN the screen SHALL show, in the conversation header, a checkbox labelled "Mark as read" reflecting `preferences.markReadOnWhatsApp`; WHEN they check it THEN the panel SHALL save it (`PATCH /me/preferences`) and call `POST /conversations/:id/read` at once; WHEN they uncheck it THEN no further receipts SHALL go out (messages already marked stay read on WhatsApp)
15. IF the conversation is not assigned to the viewer THEN the screen SHALL still show the switch, with a hint that it applies to the conversations they handle; turning it on there SHALL send no receipt (changed 2026-12-21: Renato could not find the switch on a conversation the bot held; option chosen and approved by proxy under Renato's standing authorization of 2026-12-20)
16. WHILE the conversation is open on screen and the browser tab is visible, the panel SHALL call `POST /conversations/:id/read` when the panel count or `whatsappUnread` is above 0 (on open, on each live refresh, and when the tab becomes visible again); WHILE the tab is hidden it SHALL NOT call it
    - tab hidden, a customer message arrives → no call; tab shown again → one call
17. WHEN a user reads `GET /conversations/:id` THEN the api SHALL return `whatsappUnread` = the number of inbound messages with a WhatsApp id and a `chatJid` and no `wa_read_sent_at` only when that user could mark them (owner of the `open` conversation with `markReadOnWhatsApp` on), and `0` for everyone else

- a master, a colleague, or the owner with the box unchecked → `0` even with unmarked messages; the owner with the box checked → the count

Criterion 17a follows 17 (break C1).

17a. WHEN `POST /conversations/:id/read` changes nothing (the panel count was already 0 and no receipt was queued) THEN the api SHALL publish no realtime event

- panel count 2 → event; count 0 and 3 receipts queued → event; count 0 and nothing queued → no event

Criterion 16a follows 16 (PO proxy condition 3).

16a. IF `POST /conversations/:id/read` fails (`503 queue_unavailable` or a network error) THEN the panel SHALL NOT show an error line for it and SHALL NOT call it again until the next trigger of criterion 16 (open, a live refresh caused by another event, the tab becoming visible, the box checked)

18. IF saving the preference fails THEN the checkbox SHALL return to its previous state and the conversation SHALL show the error line "Couldn't save. Try again."
19. The README real-phone check SHALL gain a step 6: with the box checked, open a conversation of the test number whose customer message is unread; the other phone shows blue ticks within a minute; uncheck it, receive another message, open the conversation: the ticks stay grey

## Out of scope

| Excluded                                                                   | Why                                                                                                   |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Marking read on reply                                                      | Renato: "actually, ignore the part about replying marking... better to leave a checkbox" (translated) |
| Marking read for messages stored before this feature                       | they have no stored chat id (door 1 alternative rejected); nothing to recover                         |
| Reading the business's WhatsApp privacy setting or showing it in the panel | Baileys already falls back to `read-self`; a panel line about it is a new capability                  |
| Marking unread on WhatsApp when the box is unchecked                       | WhatsApp has no "unread" receipt for the customer                                                     |
| The bot marking read                                                       | the bot feature decides it                                                                            |
| Typing / "online" presence                                                 | Inbox v2 backlog                                                                                      |

## Assumptions

| Assumption                                               | Chosen default                                           | Rationale                                                                              | Confirmed?   |
| -------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------ |
| Where the choice lives                                   | per person, remembered across conversations and sessions | "if the person leaves it ticked" (translated)                                          | y (PO proxy) |
| Default of the box                                       | unchecked                                                | Renato asked that nothing turns blue unless chosen                                     | y (PO proxy) |
| Who marks (any role; viewing without owning never marks) | only the person the conversation is assigned to          | "only when it is assigned to someone, and if the person leaves it ticked" (translated) | y (PO proxy) |
| What counts as reading                                   | the conversation open on screen with the tab visible     | mirrors WhatsApp Web                                                                   | y (PO proxy) |
| Messages received before the assignment                  | marked too when the owner opens it                       | the owner reads the whole conversation                                                 | y (PO proxy) |

**Open questions:** none - all resolved or logged above; Q7 stays `blocks go-live` (README step 6, criterion 19, run by Renato), not a merge blocker since the feature starts off for everyone.

## Answers

- Q1 where the choice lives: "Accepted. The choice is per person and applies to every conversation and session: they tick it once and the system remembers." - criteria 2, 14; Assumptions
- Q2 default: "Accepted. The box starts unticked for everyone, including who already exists." - criterion 2; Assumptions
- Q3 who marks: "Accepted, with one precision. Only who has the conversation assigned to them marks (status open, owner = that person), whatever their role: a master or admin who is the owner also marks. Who is only looking at the conversation never marks, nor does a waiting/ownerless one or one with the bot. The box appears only to the owner." - criteria 3, 4, 15, 17; Assumptions
- Q4 what counts as reading: "Accepted. The conversation open on the screen with the tab visible counts as reading, as in WhatsApp Web. The messages that arrive while it is open and visible are marked at once." - criterion 16
- Q5 messages before the assignment: "Accepted. When the owner opens the conversation with the box ticked, the messages received before the assignment are marked too (up to 100 at a time, the newest first)." - criterion 3; Assumptions
- Q6 must never: "I accept the table \"Must never\" and I add a line: the read receipt can never leave the number \"online\" on WhatsApp. `markOnlineOnConnect` stays false and no `sendPresenceUpdate('available')` goes out [...] A FakeSocket test must guarantee that the job calls only `readMessages`." - Must never; criterion 13a
- Q7 go-live: "Accepted. A step 6 enters the README's real-phone test, which Renato runs like the go-live test that already exists. It does not block the merge, because the feature comes off (box unticked for everyone), but it blocks the go-live with a customer." - criterion 19
- Q8 label: "I accept the label \"Mark as read\"." - criterion 14

## Differences from the source

None - no binding source; the screen has no capture

## Sources

- Renato's messages of 2026-12-20 quoted under Problem - binding - the rule (checkbox, assigned conversation, reply does not mark)
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - non-binding context - inbox roles and ownership
