# Remove a WhatsApp number

**Approved:** 2026-12-24 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken: the word is REMOVE, the texts of S3, zero counts left out, the note for every linked number that is not connected, the user guide.
**Break the plan:** 1 critical, 5 high, 5 medium, 1 low (fresh agent). Taken: the trigger of 4, the unlink outside the reconcile pass and with nothing
else running, runs ended in the request, batches by message, the index on deals, contacts' last activity, the lock of ingest, `unknown` for a
send that may have left, the filters. Left out: an index on `messages (wa_number_id)`, a cost on every message for one scan at the end of a
removal; writing in groups as a contact's last activity, since that data is what was asked to go.

**Review:** `review.md` (code: 2 medium, 6 low; screens: 2 must, 5 should), fixed but one low.

## Problem

Renato, 2026-12-24: "How do I remove a number? Not only disconnect". The panel can only pause a number: it stays on the list, counts in
the workspace's limit, and its device stays in WhatsApp's linked devices. The coordinator proposed to remove it keeping its history; he
answered: "remove the history too". What the coordinator then told him, and he can still correct: the number's conversations, messages and
files are deleted for good, after a confirmation that says what will be lost; contacts and deals stay, because they belong to the workspace.

When this ships, an admin removes a number from its card: the device leaves the phone, the number leaves the panel at once, and
everything that was said on it is deleted.

## What was measured, on `main` at 243262f

- Foreign keys to `wa_numbers` cascade: conversations (then messages, bot runs), groups and participants, credentials, names of the
  address book, webhooks and their calls. `stores.default_number_id` and `deals.conversation_id` become null. No key: files in S3,
  `merged_records`, `store_messages.chat_message_id`, jobs in Redis.
- A conversation that goes makes the store hear about its contact (`conversations_track_store`), as after an erasure.
- `logout` of a session that is not open only deletes the credentials: WhatsApp is never told, so the device stays on the phone. A
  paused number is exactly that case.

## Must never

| Must never                                                    | Mechanism                                                                                                    | Criterion |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------- |
| Something of another number, a contact or a deal goes with it | rows are found by `wa_number_id` only; contacts and deals are never deleted here                             | 6         |
| An agent, or somebody of another workspace, removes a number  | the rule asks `assertCanManage`; RLS hides the rest                                                          | 2         |
| A number that cannot be reached stays for ever                | the row goes when WhatsApp was told, or two minutes after the request, whatever the gateway did              | 8         |
| A message arrives or leaves after the removal                 | ingest refuses a number being removed; its waiting sends are dropped; the row goes only when nothing is left | 7         |
| A file stays in storage with nobody who knows it              | keys go to `file_deletions` in the transaction that deletes the messages (AD-113)                            | 6         |
| A click by mistake deletes a history                          | the dialog says what goes and asks for the typed word, as erasing a contact does                             | 3         |

## Shape

1. **Asked** (`packages/db/src/number-removal.ts`, new; api request, one short transaction): `wa_numbers.removing_at` is set, the intent
   becomes `logout`, the number loses its bot and department, its bot runs and webhooks go, its conversations are resolved without a department,
   the store loses it as default, and the log gets one row. Locks: conversations by id, then the number. From here the number is in no list and no route finds it; it has no place in the limit.
2. **WhatsApp is told** (`apps/wa-gateway`): a linked number whose session is not open connects first, for at most 30 seconds, then
   logs out and deletes its credentials. Beside the reconcile pass, so no other number waits, and with no queue, message or name read meanwhile. "Told"
   is `desired_state` no longer `logout`. Also for `pnpm wa logout`.
3. **Emptied** (worker, the `privacy` sweep of every minute, and asked for at once): up to 2,000 messages a transaction and 20 seconds a sweep; each
   fails its waiting messages (so the store hears), keeps the files to delete, and deletes. A sweep that dies goes on in the next.
4. **Gone**: with nothing left, and WhatsApp told or two minutes over, the number's queues and keys leave Redis and its row is deleted.

Data: migration: column `wa_numbers.removing_at` (null), `wa_numbers_to_remove()` (ids only, `SECURITY DEFINER`, any workspace, archived too), an index on
`deals (conversation_id)`, and a trigger that refuses `running` while `removing_at` is set. v0.1.0 ignores the column: during an update, or after going back, its
api may still list the number, but cannot start it.

## Surface

| Route                       | Answer                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /numbers/:id/removal`  | `{label, phone, counts: {conversations, open, messages, files}, uses: {bot, department, webhooks: [{name, flow}], store}}`. 403 to an agent, 404 when invisible or already being removed |
| `POST /numbers/:id/removal` | 202. Body `{label, phone}`, what the dialog named: 409 `number_changed` when another. Realtime: `number`, and `conversation` once emptied                                                |

## Criteria

### S1: the rule and the worker

1. WHEN an admin of the workspace asks what a removal takes THEN it SHALL answer the conversations (and how many are open or waiting), messages
   and files of that number, and what uses it: its bot, its department, the webhooks by name, and the store's messages
2. WHEN an agent asks for the preview or the removal THEN it SHALL be 403; somebody of another workspace 404
3. WHEN the label or phone sent is not the number's of now THEN it SHALL be 409 `number_changed` and nothing changes
4. WHEN a removal is accepted THEN the number SHALL at once leave the lists of numbers, the limit's count, the history progress and every picker, its
   conversations the inbox, and `start`, `stop`, bot, department, webhook, store default and "start conversation" SHALL refuse it as unknown; and the
   database SHALL refuse to make it run, whatever version asks
5. WHEN it is accepted THEN its webhooks SHALL be deleted, a store that used it SHALL have no default number, and the log SHALL have one row,
   `number.removed`, with the label, the phone's last four digits and the counts
6. WHEN the sweep ends THEN no conversation, message, group, run, credential or name of the number SHALL be left, its files SHALL be in `file_deletions`,
   contacts, deals (without the conversation) and everything of the workspace's other numbers SHALL be as they were; a contact SHALL
   count as active since its last message there, so that retention does not take it for its history
7. WHEN a message, a history batch or a group event of it arrives after the request THEN nothing SHALL be stored; a message waiting to be sent SHALL not leave,
   and a store that asked for it SHALL hear that it failed
8. WHILE WhatsApp was not told THE row SHALL wait, at most two minutes from the request; a number never linked, offline or with a gateway that is off goes too
9. WHEN a sweep stops in the middle, or runs twice THEN the next SHALL finish the work without an error
10. WHEN the same phone is connected again THEN it SHALL be a new number, whose messages find the contacts that stayed

### S2: the gateway

11. WHEN a logout is asked of a linked number that is not connected THEN the gateway SHALL connect, log out at WhatsApp and delete the credentials; when it does
    not open within 30 seconds, delete them anyway. While it does this, nothing is sent or received
12. WHEN the number was never linked THEN nothing SHALL be connected

### S3: the screen

13. The card of a number SHALL have the three-dot menu with "Remove number", in red, for who manages it
14. The dialog SHALL say what is deleted for good, what stays (contacts and deals), and what stops working by name; ask for the typed word;
    and, for a number that is not connected, say that the device may have to be removed on the phone
15. WHEN it is confirmed THEN the card SHALL go, with a toast; an open conversation of that number SHALL not stay usable

## Slices

S1 (1 to 10), S2 (11, 12), S3 (13 to 15). One pull request.

## Decisions to approve

1. Hidden at once and emptied behind, instead of a card "Removing..." that nobody can do anything with.
2. The typed word, the same of erasing a contact.
3. Webhooks of the number are deleted with it, named before; whoever wants to keep one moves it to another number first.
4. Admins of the workspace may do it, as they connect and pause numbers.
5. Reports lose the number's bot runs; what the AI cost (`ai_usage`) stays.

## Side effects

| Item               | Applies? | Where                                                    |
| ------------------ | -------- | -------------------------------------------------------- |
| Audit sentence     | yes      | 5, both catalogs                                         |
| Tenant isolation   | yes      | 2; no new table                                          |
| Access             | yes      | 2, 4                                                     |
| Error texts        | yes      | `number_changed`                                         |
| Queue or job       | yes      | the `privacy` sweep, no new queue; 9                     |
| Realtime           | yes      | `number`, `conversation`                                 |
| Migration          | yes      | additive; `pnpm compat:check`                            |
| Screen, copy       | yes      | 13 to 15; visual review                                  |
| WhatsApp behaviour | yes      | 11: real-phone check, told to Renato                     |
| Contact data       | yes      | nothing new stored; files by `file_deletions`            |
| Logs               | yes      | ids and counts                                           |
| Docs, decisions    | yes      | user guide, architecture, privacy, `AGENTS.md`; a new AD |

## Out of scope

Deleting contacts or deals with the number, exporting the history first, undoing.

## As built

- An open conversation that answers 404 says "This conversation is no longer available." in place of the chat (15), also for one that went with its contact.
- The preview's counts leave out event lines; a group that nobody called starts closed, so it is not among the open ones.
- Counts in the dialog have the thousands mark of the panel's language.
- What the number left in Redis is cleaned in the transaction that deletes the row, and once more after it.

**Side effects check:** every row of the table is in the diff; the real phone (11) is step 17 of `docs/self-hosting.md`, open.
**Docs check:** user guide, architecture, privacy, self-hosting, five `AGENTS.md`, AD-148 in `STATE.md` and `docs/decisions.md`.
