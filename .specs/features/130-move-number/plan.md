# Move a WhatsApp number to another workspace

**Status:** draft. Not approved, nothing built. One product question is open (see [The open question](#the-open-question)); the two
sections marked "waits" are written after its answer, then the break-the-plan round and the approval by proxy.

## Problem

Renato, 2026-12-25 (translated): "And an option for the master: change the WhatsApp number's workspace!" Today a number is of the workspace
it was created in for ever. The only way is to remove it, which deletes its history (AD-148), and to link the phone again with a QR code.

When this ships, the super-admin picks another workspace for a number and it goes on working there, on the same link with the phone.

## The open question

What goes with the number. Asked to Renato by the coordinator on 2026-12-25:

- **Along:** its conversations and their contacts go; deals and sales stay in the old workspace.
- **Clean:** only the connection goes; the history stays in the old workspace.

Both keep the link with the phone. Everything outside the two "waits" sections is the same for both.

## What was measured, on `main` at 2c55594

- Tenant keys: `conversations`, `messages`, `wa_groups`, `wa_auth_keys`, `wa_contact_names`, `bot_webhooks`, `bot_webhook_calls` and
  `stores.default_number_id` point at `(wa_numbers.id, agency_id, workspace_id)`. `messages`, `bot_runs` and `deals` point the same way at
  `conversations`; `conversations`, `deals`, `contact_wa_ids`, `contact_tags`, `store_orders`, `store_contacts`, `privacy_requests` at `contacts`.
  A workspace also carries v0.1.0's `agency_id`, so the two columns change together.
- No key, found by id or by text: `merged_records`, `store_messages.chat_message_id`, files in storage, jobs in Redis.
- Credentials are encrypted with `<numberId>:<type>:<keyId>` as associated data (AD-010), without the workspace: a number that keeps its id
  keeps readable credentials; one with a new id needs them encrypted again.
- Files: `media/<workspaceId>/<numberId>/...` is only where a file was written. It is read by the key in the message, under the tenant check of
  the message, so files need no copy. A file still `pending` has its key computed (`filesOf`), so it must be settled before.
- A session has the workspace fixed at its start (`Session.target`), and every event it publishes carries it. Events wait in shared queues
  (`wa-inbound`, `wa-group-inbound`, `wa-message-update`, `wa-group-update`, `wa-history-inbound`, `wa-contact-names`), with retries that wait.
- `stop` keeps the credentials and flushes them before it releases `wa:lock:<numberId>`: a free lock means nothing else writes them. After a
  crash the lock expires in 30 s.
- One transaction with deferred constraints, on a copy of the schema with 3,000 conversations and 210,000 messages, changed the workspace of all in
  17 s with the search index in place. The tenant constraints are not deferrable today; making them so rewrites nothing.

## Must never

| Must never                                                    | Mechanism                                                                                               | Criterion |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------- |
| Two sessions of one phone at a time                           | the change waits for the lock to be free, with the number not allowed to run meanwhile                  | 5, 6      |
| Something of the old workspace is read in the new one         | only what the answer above names changes workspace; the bot, department, webhooks and store are let go  | 4, 9      |
| A message is lost in between                                  | what was received is stored before the change; what comes later waits at WhatsApp for the reconnection  | 6, 7      |
| A number stuck between two workspaces                         | the change is one transaction; until it, any failure or five minutes over puts the number back to work  | 8         |
| Somebody who is not the super-admin moves a number            | the route asks for the super-admin's session on every request                                           | 1         |
| The phone has to be linked again                              | no logout; credentials go with the number                                                               | 7         |

## Shape

1. **Asked** (api, short transaction): only from the super-admin, on the main address. `wa_numbers.moving_to` and `moving_at` are set, whether it was
   running is kept, the intent becomes `stopped`. A trigger refuses `running` while it moves, whatever version asks, as `removing_at` has.
2. **Let go** (gateway): nothing new. The reconcile pass stops the session, keeps the credentials and releases the lock.
3. **Drained** (worker, asked for at once and by the sweep of every minute): waits for the lock to be free and for no job of this number in the shared
   queues. Messages that were waiting to leave are taken out and fail, with the text that they can be sent again.
4. **Changed** (worker, one transaction): locks conversations by id, then the number, then the destination; checks again that the destination is
   active and has room; lets go of the bot, department, webhooks and store default; does the part of the open question; writes the log.
5. **Back** (worker): if the number was running, its intent is `running` again in the same transaction, and the gateway is nudged. Its queues lose
   what named the old workspace (reads, presence, history requests, lookups, photos).

Migration: the two columns, the trigger, `wa_numbers_to_move()` (ids only, `SECURITY DEFINER`). Additive; the number is taken at the merge.

## Surface

| Route                      | Answer                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/numbers/:id/move`  | `{label, phone, from, uses: {bot, department, webhooks, store}, counts, workspaces: [{id, name, room}]}`                                                       |
| `POST /admin/numbers/:id/move` | 202. Body `{label, phone, from, to}`: 409 `number_changed`, 409 `already_moving`, 404 for an archived or unknown destination, 422 `limit_reached`, 400 for the same |

## Criteria

### S1: the rule and the worker

1. WHEN somebody who is not the super-admin asks for either route THEN it SHALL be 403, and 401 without a session
2. WHEN the destination is archived, unknown, the same workspace, or at its limit of numbers THEN the move SHALL be refused and nothing changes
3. WHEN what the dialog named is no longer so THEN it SHALL be 409 `number_changed`
4. WHEN the change is done THEN the number SHALL be in no list, count or picker of the old workspace and in those of the new one, without a bot or a
   department; its webhooks SHALL be deleted and a store that used it SHALL have no default number
5. WHILE it moves THE number SHALL not start, be removed, or be moved again, and the card SHALL say that it is moving
6. WHEN jobs of the number are waiting, or its lock is held THEN the change SHALL wait
7. WHEN a number that was running is moved THEN it SHALL connect again with the same credentials, and what the customers wrote meanwhile SHALL be stored in
   the new workspace only
8. WHEN the drain or the change fails, or five minutes pass THEN the number SHALL be running again in the old workspace as before, with the reason logged
9. WHEN it is done THEN each of the two workspaces SHALL have one row in its log, the old one without details of the new beyond its name, and neither
   workspace SHALL read anything of the other (test with two workspaces, `findRlsGaps` empty)

### S2: the screen

10. In Devices, the three-dot menu of a number SHALL have "Move to another workspace" for the super-admin, only where there are several workspaces (AD-111)
11. The dialog SHALL ask for the workspace, say what goes, what stays and what stops working by name, and show the ones without room as not available
12. WHEN it is confirmed THEN the card SHALL show that it is moving, and a toast SHALL say when it is done and where the number is

## Waits for the answer: along

The number keeps its id, so credentials and queues stay valid. In the transaction of step 4 the constraints are deferred and the workspace changes on
the number, its groups, names, credentials, conversations, messages and runs. To settle in the plan:

- A contact who also has a deal, an order, or a conversation on another number stays, and a copy goes; one that the destination already has (by WhatsApp id or
  alias) receives the conversation. Which data the copy takes: tags, notes and custom fields are defined per workspace.
- Deals that stay lose the link to the conversation. Owners who are not in the destination let go of theirs, which goes back to waiting.
- Somebody erased in the destination does not come back with the history (AD-113), and "Don't send to AI" goes with the contact.

## Waits for the answer: clean

The connection gets a new number row in the destination and its credentials are encrypted again for it, by the owner of the lock. The old row stays with the
history, can be read, and never connects again. To settle in the plan:

- How the old number shows: in filters of the conversation list yes, among the devices no, and it takes no place in the limit.
- The chats of before cannot be answered in the old workspace, and the composer says why.
- WhatsApp does not send its history again on a link that already exists, so the new workspace starts empty.

## Side effects

| Item               | Applies? | Where                                                             |
| ------------------ | -------- | ----------------------------------------------------------------- |
| Audit sentence     | yes      | 9, both catalogs                                                  |
| Tenant isolation   | yes      | 9; composite keys, `agency_id` with `workspace_id`                |
| Access             | yes      | 1                                                                 |
| Error texts        | yes      | `number_changed`, `already_moving`, `limit_reached`               |
| Queue or job       | yes      | the sweep, no new queue; 6, 8                                     |
| Realtime           | yes      | `number` and `conversation` in both workspaces                    |
| Migration          | yes      | additive; `pnpm compat:check`                                     |
| Screen, copy       | yes      | 10 to 12; visual review                                           |
| WhatsApp behaviour | yes      | 7: real-phone check, told to Renato                               |
| Contact data       | yes      | depends on the answer                                             |
| Docs, decisions    | yes      | user guide, architecture, privacy, self-hosting; a new AD         |

## Out of scope

Moving several numbers at once, moving deals and sales, and a move by a workspace admin.
