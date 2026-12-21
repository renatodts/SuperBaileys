# Queues with round-robin in the shared inbox

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Side effects check:** pending
**Docs check:** pending
**Break the plan:** pending

## Problem

Every waiting conversation of a company sits in one list and somebody must notice it and take it.
A company with sales and support has no way to separate them, some attendants get everything and
others nothing. Backlog item `inboxv2` (approved by Renato, 2026-12-21): queues or departments per
company, with round-robin distribution between available attendants; mind the bot rule (it answers
only when no person does) and group conversations.

When this ships, an admin creates queues, says who works in each and which queue a number feeds; new
conversations land in the queue and, where round-robin is on, go to an available person by turns.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| A conversation is given to two people, or taken from the person who has it | each assignment locks the conversation row (`FOR UPDATE SKIP LOCKED`) and re-checks `waiting` with no owner in the same transaction | 12 |
| Round-robin takes a customer the bot is about to answer | only conversations whose last customer message the bot already consumed, or on a number with no bot, or 15 s old; a bot-owned conversation is `open`, never a candidate | 13 |
| Turning it on hands out an old backlog at once | existing conversations get no queue; each person's open conversations are capped by the queue's limit | 9, 14 |
| A conversation goes to someone who cannot see the company, or is away | the pick joins `company_members` or `agency_members`, the availability switch and the online set | 10 |
| A conversation bounces back to who gave it back | `conversations.queue_skip_user_id` | 15 |
| Deleting a queue loses conversations | `ON DELETE SET NULL` of the queue column only | 4 |
| A queue hides conversations from someone who saw them | a queue is a filter, never a permission | 17 |

## External behavior

None - no third party is touched; nothing new reaches WhatsApp.

## Shape

Reuses `setOwner` (bot run ends as `human`, bot held), the history events and the assignee list.
Rules in `packages/db/src/queues.ts` (new) and `inbox.ts`.

1. `ingestInboundTx` (exists) - a conversation that starts waiting takes the number's queue (`wa_numbers.queue_id`).
2. Bot rules (exist) run as today; a run that ends leaves the conversation waiting in its queue.
3. Every 10 s one scheduled job on `inbox-distribute` (door 2, concurrency 1) in `apps/worker` asks `queues_to_distribute()` which companies have work, reads who is online from Redis, and calls `distributeCompany` per company, one transaction per conversation.
4. `distributeCompany` - oldest first, picks the available member whose last assignment is the oldest, sets the owner, writes the event `assign`; realtime `conversation` after the commit.
5. Online: each open event stream (`GET /events`, every page of the panel that listens) refreshes the person in the Redis sorted set `inbox:online` on connect and with each ping (25 s); online = seen in the last 60 s.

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

| Front | What changes |
| --- | --- |
| domain | "waiting" gains a queue; `release` keeps it |
| stored data | additive; existing conversations have no queue |
| readers | inbox list and item, header, transfer dialog, contact history (unchanged) |
| shared code | `ingestInboundTx`, `transferConversation`, `releaseConversation`, `canAct`, webhook conversation insert (`bot-webhooks.ts`), `removeMember` |

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `GET /queues?companyId` | | `[{id, companyId, name, autoAssign, maxOpen, members, numbers}]` | 200, 404 | member |
| `GET /queues/assignees?companyId` | | `[{id, name}]` | 200, 403, 404 | company admin |
| `POST /queues`, `PATCH /queues/:id`, `DELETE` | `companyId, name, autoAssign, maxOpen, memberIds` | the queue, 204 | 201, 200, 400 `invalid_queue`, 403, 404, 409 `name_taken`, `limit_reached`, 422 `invalid_assignee` | company admin, master |
| `PATCH /numbers/:id` | `queueId` or null | | 200, 403, 404, 422 `invalid_queue` | company admin, master |
| `POST /conversations/:id/queue` | `queueId` | the conversation | 200, 403, 404, 409 `already_resolved`, 422 `invalid_queue` | `canAct.queue` |
| `GET /conversations?queue=` | id, `mine` or `none` | | 200 | member |
| `PATCH /me/preferences` | `receiving` | `/me` | 200 | self |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. tables | `queues(id, agency_id, company_id, name, auto_assign, max_open, created_at, updated_at)`; `queue_members(queue_id, user_id, agency_id, company_id, last_assigned_at)`; `wa_numbers.queue_id`; `conversations.queue_id`, `queue_skip_user_id`; `users.receiving boolean default true` | queue as a tag: no members, no order |
| 2. job | queue `inbox-distribute`, one job scheduler every 10 s; `queues_to_distribute()` `SECURITY DEFINER` returning only agency and company ids | a trigger at each place that frees a conversation: more than ten places, one forgotten loses a customer; the sweep recovers by itself |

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
10. Available SHALL mean: member of the queue, still working in the company, "Receive conversations" on, panel open in the last 60 s, and fewer open conversations in the company than the queue's limit (1 to 200, default 20).
11. Among them the one assigned longest ago SHALL get it, never assigned first, ties by id.
    - A, B, C online, 4 conversations -> A, B, C, A; B offline -> A, C, A, C
12. IF a person takes it at the same moment THEN exactly one of them SHALL own it.
13. IF the number has a bot and it has not looked at the last customer message yet THEN it SHALL wait, up to 15 s. A bot set to enter after some minutes enters only if nobody was available.
14. IF nobody is available THEN it SHALL stay waiting and be given out when someone is.
15. WHEN a person gives it back, or moves it, or an admin does THEN the previous owner SHALL not receive it by round-robin until somebody else has it or it is resolved.
16. The timeline SHALL say who received it and from which queue; the owner's list updates at once.
17. A queue SHALL not change who sees or takes a conversation.
18. WHEN someone belongs to a queue with round-robin THEN the inbox SHALL show a "Receive conversations" switch; off keeps what they have.
19. Archived companies and blocked agencies SHALL not be distributed.

## Out of scope

| Excluded | Why |
| --- | --- |
| a flow step or AI route that picks a queue | flow JSON is being changed by the "create deal" step now; backlog idea |
| taking back a conversation nobody answered, schedules per queue, reports | not asked; backlog ideas |
| browser notifications | not asked |

## Side effects

| Item | Applies? | Where |
| --- | --- | --- |
| Audit sentence | yes | 2 |
| Tenant isolation | yes | door 1; composite keys |
| Access | yes | S1 surface, 10, 19 |
| Error texts | yes | `invalid_queue` |
| Queue or job | yes | door 2, `docs/architecture.md#queues` |
| Realtime | yes | 16; kind `conversation` |
| Migration | yes | additive |
| Screen or control | yes | Team tab, Numbers card, inbox, both sizes, e2e |
| Decisions | yes | one AD |

**Open questions:** for the product owner - Q1 available = switch on and panel open (recommended); Q2 groups never distributed (recommended); Q3 a reopened conversation returns to the number's queue and not its last one (recommended); Q4 with a bot that enters after N minutes, an available person comes first (recommended); Q5 limit of open conversations, default 20 (recommended); Q6 a queue is a filter, not a permission (recommended).
