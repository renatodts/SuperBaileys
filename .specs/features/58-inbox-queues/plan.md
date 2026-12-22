# Queues with round-robin in the shared inbox

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 20, 2 by 23, 3 by Out of scope, 4 by building after 57; Q6 decided by Renato (filter only) - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** the online set is one per agency (`inbox:online:<agencyId>`), so using the panel in one agency does not count in another; `GET /queues` without a company answers every visible one, with `mine` and `full` for the switch (criteria 18, 23); a conversation the business reopens through a webhook also takes the number's queue; answering counts as opening (criterion 20)
**Review:** done - fresh sub-agent, 2026-12-21, on 55ee3f6: 1 high, 3 medium, see `review.md`
**Fix pass:** done - (1) one sweep per agency, so one turn and one unopened count across companies; (2) a phone answer keeps the bot held after a take-back; (3) `queue_hold` keeps the bot held when a transferred conversation is given back; (4) members compared by id. Notes also fixed: a removed person's unopened conversation gets its earlier hold back, switching the bot on wins over an earlier hold, the inbox filter resets with the last queue, no "create queue" link when the queues failed to load. Other notes left as they are
**Side effects check:** done - audit sentences for queue.* and number.queue; RLS and composite keys on both tables, covered by the rls check; error texts; `inbox-distribute` in architecture; realtime `conversation` after each commit; migration 0047 additive; screens at both sizes in `e2e/tests/queues.spec.ts`
**Docs check:** done - user guide (queues, automatic distribution), architecture, AD-076, STATE, AGENTS of db, api, worker, shared and e2e
**Break the plan:** round 1, fresh sub-agent, 2026-12-21 - 1 critical, 4 high, all fixed: an open tab counted as a person (10, 20), a planned bot goodbye was cancelled (13), chats answered on the phone were handed out (21), the first person in got the whole backlog (22), a late message beat the bot (13)

## Problem

Every waiting conversation of a company sits in one list and somebody must notice it and take it.
A company with sales and support has no way to separate them, some attendants get everything and
others nothing. Backlog item `inboxv2` (approved by Renato, 2026-12-21): queues or departments per
company, with round-robin distribution between available attendants; mind the bot rule (it answers
only when no person does) and group conversations.

When this ships, an admin creates queues, says who works in each and which queue a number feeds; new
conversations land in the queue and, where round-robin is on, go to an available person by turns.

## Must never

| Must never                                                                 | Mechanism                                                                                                                                                                                                                                            | Criterion |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A conversation is given to two people, or taken from the person who has it | each assignment locks the conversation row (`FOR UPDATE SKIP LOCKED`) and re-checks `waiting` with no owner in the same transaction                                                                                                                  | 12        |
| Round-robin takes a customer the bot is about to answer                    | only conversations whose last customer message the bot already consumed, or on a number with no bot, or stored 15 s ago (`conversations.updated_at`, not the time WhatsApp gives the message); a bot-owned conversation is `open`, never a candidate | 13        |
| The bot's last text ("I will call someone") is cancelled by the assignment | a conversation with a planned bot message is not a candidate until it leaves                                                                                                                                                                         | 13        |
| A customer is locked to someone who is not there, with the bot held        | online comes from the person using a visible page, not from an open socket; a conversation given by round-robin and not opened in 5 min goes back to the queue, with the bot held only if it was before                                              | 10, 20    |
| A chat answered on the business phone is handed out                        | the last customer-visible message must not come from the phone                                                                                                                                                                                       | 21        |
| The first person in gets the whole night's backlog                         | one conversation per person per sweep, none while they hold 3 they have not opened                                                                                                                                                                   | 22        |
| Turning it on hands out an old backlog at once                             | existing conversations get no queue; each person's open conversations are capped by the queue's limit                                                                                                                                                | 9, 14     |
| A conversation goes to someone who cannot see the company, or is away      | the pick joins `company_members` or `agency_members`, the availability switch and the online set                                                                                                                                                     | 10        |
| A conversation bounces back to who gave it back                            | `conversations.queue_skip_user_id`                                                                                                                                                                                                                   | 15        |
| Deleting a queue loses conversations                                       | `ON DELETE SET NULL` of the queue column only                                                                                                                                                                                                        | 4         |
| A queue hides conversations from someone who saw them                      | a queue is a filter, never a permission                                                                                                                                                                                                              | 17        |

## External behavior

None - no third party is touched; nothing new reaches WhatsApp.

## Shape

Reuses `setOwner` (bot run ends as `human`, bot held), the history events and the assignee list.
Rules in `packages/db/src/queues.ts` (new) and `inbox.ts`.

1. `ingestInboundTx` (exists) - a conversation that starts waiting takes the number's queue (`wa_numbers.queue_id`).
2. Bot rules (exist) run as today; a run that ends leaves the conversation waiting in its queue.
3. Every 10 s one scheduled job on `inbox-distribute` (door 2, concurrency 1) in `apps/worker` asks `queues_to_distribute()` which companies have work, reads who is online from Redis, and calls `distributeCompany` per company, one transaction per conversation.
4. `distributeCompany` - oldest first, picks the available member whose last assignment is the oldest, sets the owner, writes the event `assign`; realtime `conversation` after the commit.
5. Online: the panel sends `POST /me/presence` every 25 s only while the tab is visible and the person used it (pointer, key, scroll, touch) in the last 5 min; the api refreshes them in the Redis sorted set `inbox:online`; online = seen in the last 60 s.
6. `distributeCompany` stamps `conversations.auto_assigned_at`. The owner opening it (the viewing heartbeat of 57) or any owner change clears it. The same sweep first returns to the queue what kept the stamp for 5 min: waiting, no owner, `bot_hold` as it was before the assignment (`auto_assigned_hold`), `queue_skip_user_id` = that person, event `unattended`.

`bot_hold` after a transfer to a queue is written after `setOwner`, which would clear it.

```mermaid
flowchart TD
  I[1. customer message] --> B{2. bot rules}
  B -->|bot serves| O[owned by the bot]
  B -->|no bot, or it ended| Q[waiting in its queue]
  Q -->|manual| P[a person takes it]
  Q -->|3. every 10 s, round-robin on| D{4. someone available?}
  D -->|yes| P
  D -->|no| Q
```

**Changes underneath**

| Front       | What changes                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "waiting" gains a queue; `release` keeps it                                                                                                 |
| stored data | additive; existing conversations have no queue                                                                                              |
| readers     | inbox list and item, header, transfer dialog, contact history (unchanged)                                                                   |
| shared code | `ingestInboundTx`, `transferConversation`, `releaseConversation`, `canAct`, webhook conversation insert (`bot-webhooks.ts`), `removeMember` |

## Surface

| Route                                         | In                                                | Out                                                              | Status                                                                                             | Who                   |
| --------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------- |
| `GET /queues?companyId`                       |                                                   | `[{id, companyId, name, autoAssign, maxOpen, members, numbers}]` | 200, 404                                                                                           | member                |
| `GET /queues/assignees?companyId`             |                                                   | `[{id, name}]`                                                   | 200, 403, 404                                                                                      | company admin         |
| `POST /queues`, `PATCH /queues/:id`, `DELETE` | `companyId, name, autoAssign, maxOpen, memberIds` | the queue, 204                                                   | 201, 200, 400 `invalid_queue`, 403, 404, 409 `name_taken`, `limit_reached`, 422 `invalid_assignee` | company admin, master |
| `PATCH /numbers/:id`                          | `queueId` or null                                 |                                                                  | 200, 403, 404, 422 `invalid_queue`                                                                 | company admin, master |
| `POST /conversations/:id/queue`               | `queueId`                                         | the conversation                                                 | 200, 403, 404, 409 `already_resolved`, 422 `invalid_queue`                                         | `canAct.queue`        |
| `GET /conversations?queue=`                   | id, `mine` or `none`                              |                                                                  | 200                                                                                                | member                |
| `POST /me/presence`                           |                                                   |                                                                  | 204                                                                                                | self                  |
| `PATCH /me/preferences`                       | `receiving`                                       | `/me`                                                            | 200                                                                                                | self                  |

## Landing

| One-way door | Literal shape                                                                                                                                                                                                                                                                                                                  | Alternative rejected                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1. tables    | `queues(id, agency_id, company_id, name, auto_assign, max_open, created_at, updated_at)`; `queue_members(queue_id, user_id, agency_id, company_id, last_assigned_at)`; `wa_numbers.queue_id`; `conversations.queue_id`, `queue_skip_user_id`, `auto_assigned_at`, `auto_assigned_hold`; `users.receiving boolean default true` | queue as a tag: no members, no order                                                                                                  |
| 2. job       | queue `inbox-distribute`, one job scheduler every 10 s; `queues_to_distribute()` `SECURITY DEFINER` returning only agency and company ids                                                                                                                                                                                      | a trigger at each place that frees a conversation: more than ten places, one forgotten loses a customer; the sweep recovers by itself |

## Criteria

### S1: Queues, numbers and the inbox

1. An admin SHALL create, rename and delete queues of the company in Team, tab "Queues", 1 to 60 characters, unique ignoring case, 50 at most, with members picked from who can work in the company.
2. Each change SHALL write one audit row `queue.created`, `.updated`, `.deleted`, or `number.queue`, with names.
3. An admin SHALL pick a number's queue, or none, on its Numbers card. A new conversation, and a resolved one that a customer reopens, SHALL enter the number's queue; one already waiting without a queue takes it too; one waiting in a queue or owned by a person keeps its own.
4. WHEN a queue is deleted THEN its conversations SHALL stay as they are with no queue.
5. WHEN someone uses "Transfer" THEN they SHALL be able to pick a queue: the conversation goes to waiting there, with no owner, an event line, and the bot held until a person resolves it. It is offered on waiting and bot conversations too, and to the owner or an admin on owned ones.
6. "Give back" SHALL keep the conversation in its queue.
7. The list SHALL filter by one queue, "My queues" or "No queue", combined with the view and the company, and show each conversation's queue; the control appears only when a visible company has queues.
8. Group conversations SHALL enter queues and filters like the others and never be distributed.

### S2: Round-robin

9. WHERE round-robin is on in a queue (off by default) THEN within 10 s of being free a one-to-one conversation waiting there SHALL be given to an available member, oldest last message first.
10. Available SHALL mean: member of the queue, still working in the company, "Receive conversations" on, panel in use in the last 60 s as in Shape 5, and fewer open conversations in the company than the queue's limit (1 to 200, default 20).
11. Among them the one assigned longest ago SHALL get it, never assigned first, ties by id.
    - A, B, C online, 4 conversations -> A, B, C, then A in the next sweep; B offline -> A, C, A, C
12. IF a person takes it at the same moment THEN exactly one of them SHALL own it.
13. IF the number has a bot and it has not looked at the last customer message yet THEN it SHALL wait, up to 15 s from being stored; and it SHALL wait for a planned bot message to leave. A bot set to enter after some minutes enters only if nobody was available.
14. IF nobody is available THEN it SHALL stay waiting and be given out when someone is.
15. WHEN a person gives it back, or moves it, or an admin does THEN the previous owner SHALL not receive it by round-robin until somebody else has it or it is resolved.
16. The timeline SHALL say who received it and from which queue; the owner's list updates at once.
17. A queue SHALL not change who sees or takes a conversation.
18. WHEN someone belongs to a queue with round-robin THEN the inbox SHALL show a "Receive conversations" switch; off keeps what they have.
19. Archived companies and blocked agencies SHALL not be distributed.
20. IF the person round-robin chose has not opened the conversation in 5 min THEN it SHALL return to its queue, free for anyone and for the next available member but not that one, with a line in the timeline; the bot is held only if it was held before the assignment or somebody answered on the business phone meanwhile.
21. IF the last customer-visible message came from the business phone THEN it SHALL not be distributed until the customer writes again.
22. One sweep SHALL give at most one conversation per person, and none to who holds 3 given by round-robin and not opened yet, both counted over every company of the agency.
23. WHEN a person is at the open limit of a round-robin queue of theirs THEN the inbox SHALL say, beside "Receive conversations", that new ones stop until they resolve some.

## Out of scope

| Excluded                                                                                      | Why                                                                                                   |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| a flow step or AI route that picks a queue                                                    | flow JSON is being changed by the "create deal" step now; backlog idea, as is a bot linked to a queue |
| taking back a conversation the person opened and did not answer, schedules per queue, reports | not asked; backlog ideas                                                                              |
| browser notifications                                                                         | not asked                                                                                             |

## Side effects

| Item              | Applies? | Where                                          |
| ----------------- | -------- | ---------------------------------------------- |
| Audit sentence    | yes      | 2                                              |
| Tenant isolation  | yes      | door 1; composite keys                         |
| Access            | yes      | S1 surface, 10, 19                             |
| Error texts       | yes      | `invalid_queue`                                |
| Queue or job      | yes      | door 2, `docs/architecture.md#queues`          |
| Realtime          | yes      | 16; kind `conversation`                        |
| Migration         | yes      | additive                                       |
| Screen or control | yes      | Team tab, Numbers card, inbox, both sizes, e2e |
| Decisions         | yes      | one AD                                         |

## Assumptions

- Teams resolve conversations often enough for a limit of 20 open ones; criterion 23 tells who does not.

## Answers

By the product-owner proxy, 2026-12-21:

- Q1 available: switch on and panel in use; an open tab is not a person.
- Q2 groups: never distributed; queues and filters still cover them.
- Q3 a reopened conversation goes to the number's queue.
- Q4 an available person comes before a bot that enters after some minutes.
- Q5 limit 20, editable per queue.
- Q6 filter or permission: Renato chose on 2026-12-21, on the decision card: a queue is only a filter; everyone keeps the access they have.
