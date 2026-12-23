# WhatsApp groups in the inbox

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE. Conditions: 1. `mentionAll` is set only by picking \"All\" in the `@` list; a hand-typed \"@todos\" sends plain text; `mentionAll` or `mentions` on a 1:1 conversation -> 400 `invalid_mentions`. 2. Internal notes can still be written in a group with `left_at` set or announce on and `self_admin` false; only WhatsApp sends get 422 `not_in_group` / `admins_only`, including the repeat path of `postMessage`. 3. Group ingest never inserts or updates `contacts` rows. 4. A `fromMe` group message on a resolved group leaves it resolved. 5. Chatter on a resolved group does not change the waiting-queue count, badge or notification. 6. A \"Download\" fetch that fails ends `failed` with a retry, never stuck on `pending`; `on_demand` media is never touched by `wa.media.expire`. 7. Add Must-never rows (a)-(f). 8. Add a Backlog item for group management after `groupbots`. 9. Fill Assumptions and record AD-043." - conditions carried by criteria 7, 17, 18, 20, 29, 34-37 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Settled after merge:** 2026-12-21 Renato: group images and stickers download at once, as in a one-to-one chat; criterion 29 and the on-demand Must-never row now cover documents, audio and video only (AD-043, commit 0709155)
**Side effects check:** all 18 rows walked against `88c785e..HEAD` - applied: tenant isolation (composite FKs, forced RLS and policies on `wa_groups`, `wa_group_participants`; cross-company 404 tests in db and api), access (group panel and media fetch go through `withTenant`), error texts (`invalid_mentions`, `not_in_group`, `admins_only`, `group_conversation`, `not_on_demand`), queues (`wa-group-inbound`, `wa-group-update` in shared, worker, architecture), realtime (conversation events after group updates), migration (0022 additive, 0023 RLS and CHECK), screen and copy (list badge, Groups view, header, panel, mention list, blocked notice, download button; checked at 1280x800 and 390x844 and in e2e), WhatsApp behaviour (README real-phone step 8), contact data (Backlog `lgpd` note), logs (group lines log ids and counts only), storage (group media on demand), deploy, docs, decisions (AD-043); no env var, dependency, audit action or paid service - gap found and fixed: the operator CLI `pnpm wa send` now accepts a group JID (its invalid-recipient test uses `status@broadcast`), and the mention list no longer repeats a phone shown as the name
**Docs check:** re-read `docs/architecture.md` (inbound notes, queues table, data model), `apps/wa-gateway/AGENTS.md`, `packages/db/AGENTS.md`, `apps/worker/AGENTS.md`, `packages/shared/AGENTS.md`, `e2e/AGENTS.md`, `docs/decisions.md`, `.specs/STATE.md` (AD-043, progress), README (features table, shared inbox, go-live step 8) - all updated; `apps/api/AGENTS.md` and `apps/web/AGENTS.md` still true; `pnpm docs:check` green
**Review:** done at 42585d4 - 3 findings (F1 names from another company, F2 mention inside a longer word, F3 same-name mentions), all fixed in the fix pass; 16 notes
**Fix pass:** done - F1 `nameBook` reads CRM contacts of the group company only (db test with a user in two companies); F2 and F3 `encodeMentions` matches picked tokens as whole words and uses same-name picks in order (web tests); notes left open in `review.md`
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 left/admin state went stale (`groups.upsert` is only for new groups; re-add, promote and demote of the number were not applied; groups missing from the open fetch never marked left; retries undid newer state): criteria 31-33, External behavior row corrected; H2 group chatter shared the single inbound lane with 1:1 customers: own queue `wa-group-inbound` (criterion 28, door 3); H3 every group file downloaded and kept: group media on demand, `participant` on the fetch job (criterion 29); H4 mentions lost on captions and re-queued repeats: criterion 30

## Problem

A business number that belongs to WhatsApp groups (a supplier group, a customer community, a team
group) loses every group message: the gateway drops them on arrival
(`apps/wa-gateway/src/normalize.ts` `isDirectChat` refuses `@g.us`), so nobody in the panel sees
what was said, who said it or that the business was mentioned, and the only way to answer is the
phone. Evidence: Renato's backlog item "WhatsApp groups: conversations, mentions and bots" (dashboard
Backlog `535nu5nsfygctbjlkkda`, 2026-12-20): groups with mentions and group features, store the
messages, mention everyone, answer mentions; its ingest note splits it into (a) groups in the inbox
and (b) bots in groups, and says CRM contacts are per person, so a group needs a model of its own
(group conversation plus participants). This plan is part (a); part (b) is the Backlog item
`groupbots`, queued right after it.

When this ships, a group the number belongs to shows up in the inbox as a conversation with the
group's name and a group badge. Each message shows who wrote it. The chat side panel shows the
group's name, description and participants (admins marked, CRM contacts linked). An attendant
takes the group like any conversation and replies, quotes a participant's message, mentions one
participant with `@` or everyone with `@todos`. Mentions of the business, a reply to a business
message or `@todos` bring a resolved group back to the waiting queue; ordinary group chatter does
not. Bots never answer in groups.

## Must never

| Must never                                                                                        | Mechanism                                                                                                                                | Criterion |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A bot or AI agent answers in a group (part b is not built; a bot reply in a group is public spam) | `botOnInbound` and the bot routes refuse a conversation with `group_id`; worker test                                                     | 14, 15    |
| A group or a group member becomes a CRM contact on its own (floods the CRM, LGPD scope grows)     | group ingest never calls `findOrCreateContact`; participants live in `wa_group_participants`; test counts contacts                       | 4         |
| A group message lands in a one-to-one conversation (or a 1:1 message in a group)                  | conversation key is `(number, group)` or `(number, contact)`, CHECK exactly one; test                                                    | 3         |
| Group chatter floods the waiting queue                                                            | reopen rule in `ingestInbound` (mention, reply to the business, `@todos` only); test                                                     | 7, 8      |
| One company sees another company's group                                                          | new tables with forced RLS and composite tenant FKs (AD-003); `findRlsGaps` test; api test with two companies                            | 1, 24     |
| The gateway hammers WhatsApp with metadata queries (ban risk)                                     | one `groupFetchAllParticipating` per session open, then events; at most one `groupMetadata` per unknown group per hour; cached for sends | 10, 11    |
| Group chatter delays 1:1 customers and bots (one inbound lane, concurrency 1)                     | group inbound events go to their own queue `wa-group-inbound` with its own consumer; 1:1 stays on `wa-inbound`; worker test              | 28        |
| Group media fills the server's storage (every photo of every group downloaded and kept)           | group media is not fetched on arrival: status `on_demand`, fetched only when an attendant asks; db test                                  | 29        |
| A mention is lost on a caption or a re-queued repeat                                              | `mentions` stored on the message and read back by every send path (`postMessage` repeat, media route); test                              | 30        |
| An internal note is sent to a group                                                               | notes never queue a send (existing `postMessage` note branch), re-tested on a group                                                      | 36        |
| `@todos` goes out without the attendant picking "Everyone"                                        | `mentionAll` only from the picker (web rule `encodeMentions`, tested); refused on 1:1                                                    | 17, 18    |
| Group data writes to CRM contacts                                                                 | group ingest never touches `contacts`; test with a differing `pushName`                                                                  | 4, 35     |
| A send to a group the number left or where only admins may send, also on a repeat                 | `postMessage` checks `left_at` / announce + `self_admin` before queuing, on the first and the repeat path; notes still allowed           | 20, 34    |
| Resolved-group chatter raises the waiting count, badge or notification                            | reopen rule; waiting counts read status only                                                                                             | 8, 37     |
| A `fromMe` group message reopens a group                                                          | reopen rule ignores `fromMe`                                                                                                             | 7, 8      |
| A mention or message text is logged                                                               | log lines carry ids and counts only (AD-006)                                                                                             | 26        |
| A send to a group goes out with a quote attributed to the wrong person                            | quoted key carries the sender's `participant`; gateway test                                                                              | 18        |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                      | Verified by | Evidence                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A group message arrives on `messages.upsert` with `key.remoteJid` `<id>@g.us`, the author in `key.participant` (LID or PN) and the other form in `key.participantAlt`                                                                                                   | doc         | baileys 7.2.4 `lib/Types/Message.d.ts` `WAMessageKey` (`participant`, `participantAlt`); read 2026-12-21 in `node_modules`                                     |
| Join, leave, remove, promote, demote and subject changes arrive as stub messages with no content (already dropped by `toInbound`) and Baileys emits `group-participants.update` / `groups.update` for them                                                              | doc         | `lib/Utils/process-message.js` lines 620-700 (`emitParticipantsUpdate`, `GROUP_CHANGE_SUBJECT`)                                                                |
| `groupFetchAllParticipating()` returns only the groups the number is still in, with participants; `groups.upsert` fires only when a group is created; the number being added to an existing group arrives as `group-participants.update` `add` with the number's own id | doc         | `lib/Socket/groups.js` lines 26-62; `lib/Socket/messages-recv.js` lines 1205-1268; `lib/Utils/process-message.js` lines 668-675 (break round 1, H1)            |
| Asking the phone to re-upload expired media of a group message needs the sender's `participant` in the request key                                                                                                                                                      | doc         | `lib/Utils/messages-media.js` lines 1081-1115 (break round 1, H3)                                                                                              |
| A send to a group without `cachedGroupMetadata` calls `groupMetadata` on every send                                                                                                                                                                                     | doc         | `lib/Socket/messages-send.js` lines 936-948                                                                                                                    |
| `sendMessage(jid, { text, mentions })` puts `mentions` into `contextInfo.mentionedJid`; WhatsApp clients render `@<user part>` in the text as the mentioned person and notify them                                                                                      | doc         | `lib/Utils/messages.js` lines 624-642 (Baileys); rendering and notification on a real phone is the README go-live check step this feature adds (Renato)        |
| Mention everyone: sending `mentions` with every participant's id notifies each of them; Baileys' `mentionAll` (`nonJidMentions: 1`) is a newer flag whose rendering is not documented                                                                                   | doc         | `lib/Utils/messages.js` line 633; we send the explicit list (criterion 17); real-phone check step                                                              |
| A quote in a group needs `key.participant` of the quoted message's author, else WhatsApp attributes it to the group                                                                                                                                                     | doc         | `proto.IContextInfo.participant` is what Baileys fills from `quoted.key.participant` (`lib/Utils/messages.js` `generateWAMessageFromContent`); real-phone step |
| Read receipts in a group need the author in the key (`readMessages([{ remoteJid, id, participant }])`)                                                                                                                                                                  | doc         | `lib/Socket/messages-send.js` `readMessages` groups keys by `participant` (line 299)                                                                           |
| WhatsApp can't be reached from the sandbox; gateway behavior is tested with the FakeSocket harness                                                                                                                                                                      | test        | `apps/wa-gateway/test/harness.ts`; AD-012 real-phone check before go-live                                                                                      |

## Shape

Reuses the inbox end to end (conversations, messages, ownership, realtime, media, read receipts,
quotes, the send queue); a group is a second kind of conversation counterpart beside the contact.
Every rule that changes an outcome (which conversation a message joins, reopening, who wrote it,
mentions encoding, participant changes, bot refusal) runs in `packages/db/src` (`inbox.ts`, new
`groups.ts`), `packages/shared` and `apps/wa-gateway/src/normalize.ts`, all covered by tests.

1. WhatsApp group message -> `apps/wa-gateway` `normalize.ts` (exists) - accepts `@g.us`, adds
   `sender` (`participant`, `participantAlt`, `pushName`), `mentions`, `mentionsMe`,
   `repliesToMe`, `quotedParticipant`; publishes `wa.message.inbound` on `wa-inbound` (exists,
   contract extended, door 2)
2. Group metadata -> `apps/wa-gateway` `session.ts` (exists) - on open `groupFetchAllParticipating`,
   on `groups.upsert` / `groups.update` / `group-participants.update`, and on a message from a group
   it has not seen: publishes `wa.group.update` on the new queue `wa-group-update` (door 3); keeps
   an in-memory cache it also hands Baileys as `cachedGroupMetadata`
3. `apps/worker` `wa.ts` (exists) - `wa-group-update` -> `applyGroupUpdate` in
   `packages/db/src/groups.ts` (new): upserts `wa_groups`, replaces or patches
   `wa_group_participants` (door 1)
4. `apps/worker` `wa.ts` (exists) - `wa-inbound` -> `ingestInbound` (exists): for a group, finds or
   creates the `wa_groups` row (subject unknown until step 3) and the conversation keyed by
   `(number, group)`, stores the message with `payload.sender`, `payload.mentions`; applies the
   reopen rule; skips the bot for group conversations
5. `apps/api` routes (exist) -> `listConversations`, `getConversation`, `listMessages`,
   `postMessage` (exist): group title and badge, sender names resolved from participants and CRM
   contacts, `GET /conversations/:id/group` (new) for the panel, `POST .../messages` takes
   `mentions` (door 4)
6. `postMessage` -> `enqueueSend` (exists) -> gateway `processSend` (exists): `to` is the group
   JID, `mentions`, `quoted.participant`; read receipts carry `participant`
7. out: `apps/web` `inbox.tsx` (exists) shows the group, sender names, mention chips, the group
   panel and the `@` picker

```mermaid
flowchart LR
    WA[WhatsApp] -->|1 group message| GW[wa-gateway normalize]
    WA -->|2 metadata, participant events| GS[wa-gateway session]
    GW -->|wa-inbound| W[worker]
    GS -->|3 wa-group-update| W
    W -->|3 applyGroupUpdate| DB[(wa_groups, wa_group_participants)]
    W -->|4 ingestInbound| DB2[(conversations, messages)]
    API[api] -->|5 list, timeline, group panel| WEB[web inbox]
    WEB -->|6 reply with mentions| API
    API -->|6 enqueueSend| GW2[wa-gateway processSend]
    GW2 --> WA
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a conversation's counterpart was always a contact; now it is a contact or a group (`conversations.contact_id` nullable, `group_id` new). Who branches on `contactId` today: `inbox.ts` (list, get, post, read receipts), `bot.ts`, `bot-agents.ts`, `bot-ai.ts`, `ai-crm.ts`, `deals.ts` (deal of a conversation), `contacts.ts` (history), web `inbox.tsx`, `contacts/panel.tsx`, `sales/chat-deals.tsx`, `bots/switch.tsx`                                                                                                                               |
| stored data | nothing to migrate: every existing conversation has a contact; new nullable column and CHECK hold for them                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| readers     | inbox list and chat (criteria 5, 6, 19-23); contact history (`contacts.ts` lists conversations by `contact_id`: groups never match, unchanged); deals in chat and contact panel (hidden for groups, criterion 22); bot list of active runs (`bot.ts` filter by contact, groups never have runs); AI CRM tools (never run in groups, criterion 14); realtime event `conversation` (unchanged ids)                                                                                                                                                           |
| shared code | `isDirectChat` (normalize, read receipts) - callers `normalize.ts` `toInbound`, `toUpdates`, `toReaction`: replaced by `isSupportedChat` that also accepts groups; `waRecipientSchema` / `toRecipientJid` - callers `inbox.ts` (via api), `bot.ts` sends, gateway `processSend`: accept `<digits>-<digits>@g.us` and `<digits>@g.us`; `waReadSchema.keys` - callers `collectReadReceipts`, gateway `processRead`: optional `participant`; `ConversationItem.contact` - callers web `inbox.tsx`, `chrome.tsx`, e2e: becomes nullable with `group` beside it |

```mermaid
erDiagram
    wa_numbers ||--o{ wa_groups : "is in"
    wa_groups ||--o{ wa_group_participants : "has"
    wa_groups ||--o| conversations : "talks in"
    contacts ||--o{ conversations : "talks in"
    conversations ||--o{ messages : "holds"
```

New: `wa_groups` (per number and group JID), `wa_group_participants` (per group and participant
id), `conversations.group_id`. One-way constraints: `wa_groups (wa_number_id, jid)` unique,
`wa_group_participants (group_id, jid)` unique, `conversations` CHECK exactly one of `contact_id` /
`group_id`, unique `(wa_number_id, group_id)` (door 1).

States: a group conversation moves through the existing `waiting` / `open` / `resolved` with one
difference in the inbound transition:

```mermaid
stateDiagram-v2
    [*] --> waiting : first group message that mentions the business, says @todos or replies to it
    [*] --> resolved : first group message without any of those
    resolved --> waiting : group message that mentions the business, @todos or replies to it
    resolved --> resolved : any other group message (unread count grows)
    waiting --> open : attendant takes or replies
    open --> resolved : attendant resolves
```

A participant moves `member` <-> `admin` (promote/demote) and is removed on leave/remove; the
business number leaving the group (removed, left) marks the group `left_at`, and the chat shows
that the number is no longer in the group and disables the composer.

## Surface

| Route                                        | In                                                                                       | Out                                                                                                        | Status                                                                         | Who                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------- |
| `GET /conversations` (changed)               | as today, `view` also `groups`                                                           | items with `contact` (nullable) and `group: { id, subject, size }` or null                                 | 200, 400 `invalid_request`, 401                                                | as today                                    |
| `GET /conversations/:id` (changed)           | -                                                                                        | as above, plus `group.leftAt`, `group.announce`, `group.selfAdmin`                                         | 200, 401, 404                                                                  | as today                                    |
| `GET /conversations/:id/group` (new)         | -                                                                                        | `{ subject, description, size, announce, leftAt, participants: [{ jid, name, phone, admin, contactId }] }` | 200, 401, 404 (invisible or not a group)                                       | members of the conversation's company (RLS) |
| `POST /conversations/:id/messages` (changed) | as today plus `mentions?: string[]` (participant JIDs, max 1024), `mentionAll?: boolean` | as today                                                                                                   | 201, 400 `invalid_mentions`, 401, 404, 409, 422 `not_in_group` / `admins_only` | as today                                    |
| `POST /messages/:id/media/fetch` (new)       | -                                                                                        | `{ status: 'pending' }`                                                                                    | 200, 401, 404, 409 `not_on_demand`                                             | members who can see the conversation (RLS)  |
| media send route (changed)                   | as today plus `mentions?`, `mentionAll?`                                                 | as today                                                                                                   | 201, 400 `invalid_mentions`, 401, 404, 409                                     | as today                                    |

## Landing

| One-way door                                     | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Alternative rejected                                                                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Group tables and the conversation counterpart | `wa_groups(id, agency_id, company_id, wa_number_id, jid, subject, description, announce, restrict_info, self_admin, size, left_at, self_state_at, metadata_at, created_at, updated_at)` unique `(wa_number_id, jid)`; `wa_group_participants(id, agency_id, company_id, group_id, jid, alt_jid, name, admin 'member'\|'admin'\|'superadmin', created_at, updated_at)` unique `(group_id, jid)`; `conversations.group_id` uuid null, composite FK to `wa_groups`, CHECK `num_nonnulls(contact_id, group_id) = 1`, unique `(wa_number_id, group_id)`; forced RLS like every tenant table | a group as a `contacts` row with a kind flag: the CRM list, import, tags, custom fields, deals and LGPD would all have to filter it out, and a group is not a person (ingest note) |
| 2. Inbound contract                              | `wa.message.inbound` gains optional `sender { jid, altJid?, pushName? }`, `mentions: string[]`, `mentionsMe`, `repliesToMe`, `quotedParticipant`; `chatJid` may be a group JID                                                                                                                                                                                                                                                                                                                                                                                                         | a separate `wa.group.message` event: duplicates the media, quote and forwarded handling of `wa.message.inbound`                                                                    |
| 3. Group metadata contract and queues            | queue `wa-group-inbound` (group `wa.message.inbound`); queue `wa-group-update`, job `wa.group.update` `{ ...tenant, groupJid, kind: 'snapshot'\|'patch'\|'participants'\|'all', groupJids?, self?: 'added'\|'removed'\|'promoted'\|'demoted', subject?, description?, announce?, restrict?, size?, selfAdmin?, left?, participants?: [{ jid, altJid?, admin? }], action?: 'add'\|'remove'\|'promote'\|'demote' }`, `WA_EVENT_JOB_OPTIONS`                                                                                                                                              | storing metadata in the gateway: the gateway stores nothing about messages (AD-011)                                                                                                |
| 4. Send contract                                 | `wa.message.send` gains `mentions?: string[]` (max 1024) and `quoted.participant?`; `to` may be a group JID                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | the gateway resolving `@todos` itself: the worker/api owns the participant list                                                                                                    |

- Nothing else in this change is hard to reverse

## Criteria

### S1: a group message reaches the inbox and the attendant replies (P1)

A message in a group appears as a group conversation with the author of each message; the
attendant replies in text.

**Acceptance Criteria**

1. The migration SHALL add `wa_groups`, `wa_group_participants` and `conversations.group_id` with
   forced RLS, composite tenant FKs, the uniques and the CHECK of door 1; `findRlsGaps` SHALL report
   none.
2. WHEN the gateway gets a group message (`key.remoteJid` ends in `@g.us`) THEN `toInbound` SHALL
   return an inbound event with `chatJid` the group JID and `sender.jid` =
   `key.participant`, `sender.altJid` = `key.participantAlt`, `sender.pushName` = `pushName`;
   IF `key.participant` is missing on a group message that is not `fromMe` THEN it SHALL return null.
   Status broadcasts, broadcast lists and newsletters SHALL stay dropped.
   - group text from `123@lid` with alt `5511...@s.whatsapp.net` -> event with both; `status@broadcast` -> null; `1203...@newsletter` -> null
3. WHEN `ingestInbound` stores a group message THEN it SHALL join the conversation keyed by
   `(number, group)` and never a contact's conversation; a second message of the same group SHALL
   join the same conversation; a 1:1 message from the same person SHALL join their own 1:1
   conversation.
4. WHEN a group message is stored THEN no row SHALL be added to `contacts`; the sender SHALL be
   upserted in `wa_group_participants` (by `jid`, `altJid` filled when known, `name` from
   `pushName` when not `fromMe`) and stored on the message as `payload.sender { jid, altJid?, name? }`.
5. The inbox list SHALL show a group conversation with the group's subject (or "Group" while it is
   unknown) and a group badge; the last message preview SHALL start with the sender's name and a
   colon (`Ana: bom dia`), and with nothing for a message from the business.
6. The timeline SHALL show above each incoming group bubble the sender's name, resolved in this
   order: the CRM contact whose `jid` or `lid` equals the sender's `jid` or `altJid`, the
   participant's `name`, the phone digits formatted `+55 11 ...` when the JID is a phone JID, else
   "Participant". Consecutive bubbles of one sender SHALL show the name once.
7. WHEN a group message arrives and the group conversation is new THEN it SHALL start `waiting` IF
   the message mentions the business (`mentionsMe`), mentions everyone (`mentionAll`) or replies
   to a business message (`repliesToMe`), ELSE `resolved`; `fromMe` messages create it `resolved`
   (as 1:1 today).
8. WHEN a group message arrives on a `resolved` group conversation THEN it SHALL reopen it to
   `waiting` (owner cleared, as 1:1) only IF `mentionsMe`, `mentionAll` or `repliesToMe`; ELSE the
   status and owner stay and only `unread_count`, `last_message_at` and the preview change. A
   `waiting` or `open` group conversation is never changed by an inbound message's status.
   - resolved + "good morning" -> resolved, unread 1; resolved + "@5511999 can you look?" (business) -> waiting; open + anything -> open
9. WHEN an attendant replies in a group conversation THEN `postMessage` SHALL queue a send with
   `to` = the group JID; `waRecipientSchema` SHALL accept `<digits>@g.us` and
   `<digits>-<digits>@g.us` and the gateway SHALL send to it. The ownership rules of 03-inbox
   (take, transfer, resolve, not_owner) SHALL apply unchanged.

### S2: group metadata and participants (P1)

The group's name, description and participants stay current, and the panel shows them.

**Acceptance Criteria**

10. WHEN a number's session opens THEN the gateway SHALL call `groupFetchAllParticipating` once,
    store the result in its in-memory cache, and publish one `wa.group.update` `snapshot` per
    group; IF the call fails THEN it SHALL log the error code and retry at the next open only.
    WHEN `groups.upsert` fires THEN it SHALL publish a `snapshot`; WHEN `groups.update` fires THEN a
    `patch` with the changed fields; WHEN `group-participants.update` fires THEN a `participants`
    event with the action and ids. The cache SHALL be updated by the same events and given to
    Baileys as `cachedGroupMetadata`.
11. WHEN a group message arrives from a group not in the cache THEN the gateway SHALL call
    `groupMetadata` for it at most once per group per hour (in-memory), cache it and publish a
    `snapshot`; the inbound event SHALL be published without waiting for it.
12. WHEN the worker applies a `snapshot` THEN `applyGroupUpdate` SHALL upsert the group (subject,
    description, announce, restrict, size, self admin, `metadata_at`), replace its participant set
    (insert new, update admin and `alt_jid`, delete absent) keeping each kept participant's `name`;
    a `patch` SHALL change only the fields present; `participants` `add` inserts, `remove`
    deletes, `promote` sets `admin`, `demote` sets `member`. IF the event removes the business
    number itself (its JID or LID, sent as `left: true` by the gateway) THEN `left_at` SHALL be set;
    a later `snapshot` SHALL clear it. An event older than `metadata_at` (`at` earlier) for a
    `snapshot` SHALL be ignored. Applying the same job twice SHALL leave the same rows.
13. WHEN a member calls `GET /conversations/:id/group` THEN it SHALL return the group's subject, description, size,
    announce, `leftAt` and participants sorted admins first then by name, each with the CRM
    `contactId` when a contact of the company matches the participant's `jid` or `altJid`; 404 for
    a 1:1 conversation or one the caller cannot see.
14. WHEN an attendant opens a group conversation THEN the side panel SHALL show the group's name,
    description, number of participants and the participant list (admins marked "admin", CRM
    contacts as a link to `/contacts/<id>`), in place of the contact panel, with loading and error
    states; the header SHALL show the subject, the participant count and the group badge instead of
    the phone and the contact link.
15. WHILE `left_at` is set THEN the chat SHALL show "This number is no longer in the group" and the
    composer SHALL be disabled; `postMessage` SHALL answer 422 `not_in_group`. WHILE `announce`
    is on and `self_admin` is false THEN the composer SHALL show "Only admins can send messages in this group" and stay disabled; `postMessage` SHALL answer 422 `admins_only`.

### S3: mentions, quotes and read receipts in groups (P1)

**Acceptance Criteria**

16. WHEN a group message carries `contextInfo.mentionedJid` THEN the gateway SHALL put them in
    `mentions`, set `mentionsMe` IF any of them equals the business's own JID or LID (device
    suffix ignored), set `mentionAll` IF `nonJidMentions` > 0 or the mentions cover every cached
    participant but the sender, and set `repliesToMe` IF `contextInfo.participant` is the business's
    own JID or LID; `quotedParticipant` = `contextInfo.participant`. The timeline SHALL render each
    `@<digits>` of the text whose JID is in `mentions` as a mention chip with the resolved name
    (criterion 6 order), and a message that mentions the business SHALL be highlighted.

    Refined by 44-mention-preview: the chat list preview names each mention with the same rule.
17. WHEN an attendant types `@` in the composer of a group conversation THEN a list SHALL show
    "Everyone" first and then the participants (filtered by what follows `@`, by name or digits); Up,
    Down, Enter or Tab and Escape SHALL work, and clicking an item works too. Picking a participant
    SHALL insert `@<name>`; picking "Everyone" inserts `@todos`. On send the client SHALL replace each
    picked `@<name>` with `@<user part of the JID>` and send `mentions` = the picked JIDs; `@todos`
    SHALL send `mentionAll: true`, and `postMessage` SHALL expand it to every participant's JID
    (max 1024) in the send. The stored message keeps `payload.mentions`.
    - picked Ana (`123@lid`) and typed "@Ana confere?" -> text "@123 confere?", mentions [`123@lid`]; typed "@Ana" without picking -> plain text, no mention
18. IF `postMessage` gets bad `mentions` THEN it SHALL answer 400 `invalid_mentions`: a JID that is
    not a participant of the group, more than 1024, or any `mentions` on a 1:1 conversation. WHEN the
    attendant quotes a group message THEN the send SHALL carry `quoted.participant` = the quoted
    message's sender JID, and the gateway SHALL put it in the quoted key.
19. WHEN a group's read receipts are sent (AD-027 rule unchanged) THEN each key SHALL carry `participant` = each message's sender JID; `waReadSchema`
    SHALL accept a group `chatJid` only with a `participant`.
20. WHEN a reaction, edit or deletion happens in a group THEN it SHALL reach the stored message as in 1:1
    (`toUpdates`, `toReaction` accept group JIDs); a reaction's reactor in a group is
    `reaction.key.participant`.

### Across slices (added by break round 1)

28. Group inbound events SHALL be published on their own queue `wa-group-inbound` (same
    `wa.message.inbound` contract, `WA_EVENT_JOB_OPTIONS`) and consumed by their own worker with
    concurrency 1; a test SHALL show a queued 1:1 message is processed while 50 group jobs wait.
29. WHEN a group message carries a fetchable file THEN it SHALL be stored with media status
    `on_demand` (shown as "Download" with the file's kind, name and size) and no fetch queued; WHEN an
    attendant who can see the conversation uses "Download" THEN `POST /messages/:id/media/fetch`
    SHALL set it `pending` and queue the fetch (200; 404 invisible; 409 `not_on_demand` when not
    `on_demand`), and the timeline shows the file once stored. The `wa.media.fetch` job SHALL carry
    the sender's `participant` so a re-upload request works in groups.
30. Every send path SHALL carry mentions: the media route (caption) takes `mentions` /
    `mentionAll` like the text route, and the repeat path of `postMessage` SHALL rebuild the send
    with the stored `payload.mentions`; a test re-posts a mention and gets the same `mentions`.
31. WHEN the gateway gets `group-participants.update` whose participants include the number's own
    JID or LID THEN it SHALL publish the self change in the event (`self: 'added' | 'removed' |
    'promoted' | 'demoted'`), drop (removed) or refetch (added, at most once per group per hour)
    the cache entry; the worker SHALL set or clear `left_at` and set `self_admin` from it.
32. WHEN the session-open fetch succeeds THEN the gateway SHALL also publish one `wa.group.update`
    `all` event listing every group JID it returned; the worker SHALL set `left_at` on every stored
    group of that number not in the list and clear it on the ones in it.
33. Self-state changes (`left_at`, `self_admin`) SHALL apply only when the event's `at` is not
    older than the group's `self_state_at`, which they then set; a retried older job SHALL leave
    the newer state.

### Product-owner conditions

34. WHILE `left_at` is set, or announce is on and `self_admin` is false, THEN internal notes SHALL
    still be stored, and only replies SHALL get 422 `not_in_group` / `admins_only`, on the first
    post and on the repeat path of `postMessage`; the composer keeps the note mode available.
35. IF a group participant's `pushName` differs from the name of the CRM contact that matches them
    THEN the contact row SHALL stay unchanged (no insert or update of `contacts` by group ingest).
36. WHEN an attendant writes an internal note in a group THEN no send SHALL be queued.
37. WHEN chatter arrives on a resolved group THEN the waiting view count and the browser
    notification for new waiting conversations SHALL not change; only the group's unread count
    grows.
38. IF an on-demand fetch fails or the file expired on WhatsApp THEN the media status SHALL end
    `failed` and the bubble SHALL show "The download failed" with "Try again", which
    queues the fetch again; `on_demand` media SHALL never be failed by the media expiry job.

### Across slices

14. WHEN `botOnInbound` runs for a group conversation THEN it SHALL return no outcome, start no
    run and queue nothing; the "Bot in this conversation" switch SHALL be hidden for groups and
    `PATCH /conversations/:id/bot` SHALL answer 422 `group_conversation`.
15. The AI agent and flow test routes are not reachable from a group (no bot runs exist there);
    a test SHALL show a group message with a number whose flow agent is linked starts no run.

Inbox view, realtime and isolation:

22. For a group conversation the chat SHALL hide the contact link, the deals button and the bot
    switch; the inbox view filter SHALL offer "Groups" (view `groups`: every group conversation of
    any status, newest first, same paging as the other views).
23. The realtime `conversation` event (AD-016) SHALL fire for group conversations as for 1:1 and
    a `wa.group.update` that changes a group SHALL publish `conversation` for its conversation, so
    an open panel refetches.
24. An api test with two companies SHALL show company B gets 404 on company A's group
    conversation and its `/group`.

Logs and the real-phone check:

26. Gateway and worker log lines for groups SHALL carry ids and counts only, never subjects,
    descriptions, names, texts or full phone numbers.
27. The README go-live check SHALL gain a group step: receive a group message with sender name,
    reply, mention one participant, `@todos`, quote a participant, confirm the phone shows the
    mention and quote correctly (Renato).

## Side effects

| Item               | Applies? | Where                                                                                                      |
| ------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| Tenant isolation   | yes      | criterion 1, 24                                                                                            |
| Access             | yes      | criteria 13, 24                                                                                            |
| Error texts        | yes      | `invalid_mentions`, `not_in_group`, `admins_only`, `group_conversation` in the inbox error texts           |
| Queue or job       | yes      | `wa-group-inbound`, `wa-group-update` (door 3), listed in `docs/architecture.md#queues`; worker retry test |
| Realtime           | yes      | criterion 23                                                                                               |
| Env var            | no       | -                                                                                                          |
| Migration          | yes      | additive; nullable column; CHECK holds for every existing row                                              |
| Screen or control  | yes      | criteria 5, 6, 16, 17, 19, 20, 22; 1280x800 and 390x844; e2e                                               |
| Copy               | yes      | new Portuguese lines                                                                                       |
| Dependency         | no       | -                                                                                                          |
| WhatsApp behaviour | yes      | criterion 27, told to Renato                                                                               |
| Contact data       | yes      | participants and group messages added to the Backlog `lgpd` item                                           |
| Logs               | yes      | criterion 26                                                                                               |
| Storage            | yes      | group media on demand (criterion 29)                                                                       |
| Paid service       | no       | -                                                                                                          |
| Deploy             | yes      | CI deploy job after push                                                                                   |
| Docs               | yes      | architecture (data model, queues, inbound), gateway/db/worker AGENTS.md, README                            |
| Decisions          | yes      | AD-043 groups model and contracts                                                                          |

## Out of scope

| Excluded                                                                                                                 | Why                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Bots and AI agents in groups                                                                                             | part (b), Backlog item `groupbots`                                                       |
| Creating groups, adding or removing participants, changing subject, description or settings, invite links, join requests | managing groups is a separate capability; the request asks to receive, reply and mention |
| Group profile pictures                                                                                                   | no avatars exist for contacts either                                                     |
| Polls, events, communities management, status posts of groups                                                            | not requested; drop as today (`other` kind for unsupported content)                      |
| Old group history (history sync)                                                                                         | next Backlog item "gradual history sync" covers groups                                   |
| Turning a participant into a CRM contact from the group panel                                                            | new capability; the panel links existing contacts only                                   |

## Assumptions

| Assumption                                        | Chosen default                                                                                                                             | Rationale                                                                | Confirmed? |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ---------- |
| Group members and CRM                             | never auto-created as contacts; participants table; panel links matching contacts                                                          | CRM is per person; groups would flood it                                 | y          |
| Which group messages enter the waiting queue      | only mentions of the business, `@todos` and replies to the business; other messages keep a resolved group resolved; `fromMe` never reopens | groups are noisy                                                         | y          |
| A "Groups" view in the inbox                      | yes, all group conversations of any status                                                                                                 | resolved groups must be findable                                         | y          |
| Mention everyone                                  | only by picking "Everyone" -> `@todos` text, every participant JID in `mentions`; typed "@todos" is plain text                             | works on every WhatsApp client; notifying 1024 people must be deliberate | y          |
| Read receipts in groups                           | same rule as 1:1 (AD-027), with participant                                                                                                | consistency                                                              | y          |
| Announce-only group where the number is not admin | replies disabled with a notice, internal notes allowed                                                                                     | WhatsApp refuses the send anyway                                         | y          |
| Group media                                       | on demand ("Download"), no auto-download                                                                                                   | storage growth                                                           | y          |

**Open questions:** none - all resolved or logged above.

## Answers

Answered by the product-owner proxy for Renato (AD-001), 2026-12-21:

- Q1 Members and CRM: "ACCEPT. Groups never auto-create CRM contacts ... Addition: a group `pushName` must never overwrite an existing CRM contact's name or any other contact field." - criteria 4, 35
- Q2 Waiting-queue rule: "ACCEPT ... Addition: a `fromMe` message sent from the phone in a group never reopens the group." - criteria 7, 8, 37
- Q3 Groups view: "ACCEPT. It lists every group conversation of any status, newest first." - criterion 22
- Q4 Mention everyone: "ACCEPT, with a tightening ... `mentionAll` is set only when \"All\" is picked from the list; typing \"@todos\" by hand stays plain text" - criteria 17, 18
- Q5 Read receipts: "ACCEPT. Same rule as 1:1 (AD-027) ... with `participant` in each key." - criterion 21
- Q6 Admins-only group: "ACCEPT, with a change ... Internal notes must stay available. The same applies to \"This number is no longer in the group\"." - criteria 20, 34
- Q7 Group media: "ACCEPT on-demand, no auto-download in this version ... a failed or expired \"Download\" must show a clear failed state" - criteria 29, 38
- Q8 Must never: "Add these rows: (a) internal note never sent to a group; (b) `@todos` only when picked; (c) group data never writes to `contacts`; (d) no send to a left or admins-only group, including the repeat path; (e) resolved-group chatter never raises the waiting count; (f) a `fromMe` group message never reopens a group." - Must never rows, criteria 34-37
- Q9 Out of scope: "AGREE ... group management ... should get its own Backlog item after `groupbots`" - Out of scope; Backlog idea `groupadmin`

## Differences from the source

None - no binding capture

## Sources

- Backlog item `535nu5nsfygctbjlkkda` "WhatsApp groups: conversations, mentions and bots" (Renato, 2026-12-20) and its ingest note - binding scope, part (a)
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - non-binding context
- Baileys 7.2.4 type definitions and source in `node_modules/baileys/lib` - read 2026-12-21
