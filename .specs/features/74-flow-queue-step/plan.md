# Transfer to a queue from a flow or from the AI

**Approved**: Approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner proxy, 2026-12-22), with the four conditions under "Answers"
**Break the plan:** one round, 0 critical, 2 high, 5 medium, 3 low; all settled in the criteria below. High: a group has its own hold rule (9); a handoff word during a planned transfer lost the queue (7). Medium: a goodbye that expired (7); silence only when the conversation is left waiting (8); an empty queue id (3); the builder's keys, aliases and preview (12); an AI chat whose queue was edited meanwhile (8)
**Review:** [review.md](review.md), 1 medium and 4 low
**Fix pass:** every finding fixed. A run ended outside a turn reads the queue from the flow as it is now (`stateNow`), for every reason of criterion 8; a step that is no longer an AI chat has no queue; silence uses what the unsent goodbye had chosen, also "no queue"; the AD-094 row is complete. From the notes: a handoff word during a planned AI reply reads the current flow, and the group's limit and resolved silence have tests. Kept: a handoff word after an expired goodbye uses no queue (criterion 7), and the builder's `?` for deleted items, which is the same for tags and agents

## Problem

Queues exist (58-inbox-queues) but only a number or a person puts a conversation in one. A flow that
already asked "sales or support?" ends in one common handoff, and somebody must move each customer by
hand; the AI chat has the same single exit. Backlog item `fila-por-fluxo` (queued by Renato through
Ingest, 2026-12-22): a flow step, and the transfer of an AI chat step, put the conversation in a queue
of the company; round-robin, already there, hands it out.

When this ships, an admin drops a "Transfer to queue" block at the end of a branch, or picks the queue
an AI chat hands over to, and the customer waits in the right department.

## Must never

| Must never                                                     | Mechanism                                                                                                                      | Criterion |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A customer is lost because the queue is gone, empty or offline | the run ends as a handoff whatever happens to the queue; with nobody available the conversation waits there (58 criterion 14)  | 5, 6      |
| The conversation moves before the goodbye text leaves          | the queue travels in the run's next state, so AD-072's pending turn holds it and `giveNext` already waits for planned messages | 7         |
| The bot pulls the customer back out of the queue               | one-to-one: `bot_hold` and `queue_hold` set together, as when a person transfers (58 criterion 5); groups keep their own rule  | 4, 9      |
| A person's conversation is moved by the bot                    | ending as `human`, `agent_off`, `conversation_off` or `flow_changed` never touches the queue                                   | 8         |
| A flow puts a conversation in another company's queue          | queue checked against the company on save and read with the run's company at run time                                          | 3, 5      |

## Shape

Reuse: `endRun` (the one place a run leaves a conversation waiting), the queue columns and the
round-robin of AD-076 (unchanged), AD-072's pending turn, the canvas and builder patterns of the deal
step (57).

1. `packages/bot-engine/src/flow.ts`, `run.ts`: step `queue`; `queueId` on the `ai` step;
   `RunState.queueId` = where the conversation waits if the run ends now. The `queue` step sets it and
   ends the run as `handoff`; entering an `ai` step sets or clears it; leaving the `ai` step by a route
   or "no decision" arrow clears it, so a bridge starts clean. Each turn reads the AI step's queue
   again from the flow as it is now.
2. `packages/db/src/bot.ts` `endRun`: when it leaves the conversation waiting and the reason is not one
   of criterion 8, reads the queue of `state.queueId` (row lock, own company) and writes `queue_id`,
   `queue_hold`, no `queue_skip_user_id`; the `bot_end` event says the queue.
3. `flowRefProblems`: `missing_queue`; `listQueues` of one company tells the flows that use each queue. No route, table, migration, job or env var.
4. Testar: `simState` accepts `queueId`; the end line names the queue.
5. Web: palette, block, panel, AI step select, timeline line; builder: queue aliases, rules, preview.

| One-way door | Literal shape                                                                                                                                                        | Alternative rejected                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1. Steps     | `{type:'queue', queueId, text?}` with no output; `ai` step gains optional `queueId`; flow version stays 2 (additive, as `http` and `deal`; old flows read unchanged) | optional queue on `handoff`: the item asks for its own block, and "attendant" and "queue" read differently |
| 2. History   | `bot_end` gains `queueName?` or `queueGone?: true`; the end reason stays `handoff`                                                                                   | a new end reason: every report, filter and stored run would need it for the same outcome                   |

Deploy window: a flow saved with the new step before the worker is replaced is unreadable to the old
worker for those seconds, as accepted for `http` and `deal` (57 H4).

## Criteria

### S1: the step and the AI's queue (P1)

1. The canvas palette and "add step" SHALL offer "Transfer to queue", a block with no output that shows
   the queue's name; its panel SHALL have the queue (of this company) and an optional message; with no
   queue in the company it SHALL link to where queues are created.
2. The AI chat step SHALL have an optional "Queue for the attendant"; empty means today's behavior. A
   route SHALL be able to go to a "Transfer to queue" block like to any other.
3. A save SHALL refuse a queue that is not chosen or not the company's (`missing_queue`), in both
   places, and a message over 4096 characters.
4. WHEN a run reaches the step in a one-to-one conversation THEN the message SHALL be sent, the run SHALL end as `handoff` (reports:
   transferred) with the usual summary note, and the conversation SHALL be waiting in that queue, no
   owner, bot held until a person resolves it or switches the bot on, also after a "Return to queue";
   the round-robin's memory of an earlier owner SHALL be cleared. Round-robin then applies as is.
5. IF the queue no longer exists at that moment THEN the conversation SHALL still be handed off, in the
   queue it already had, and the history line SHALL say the queue no longer exists.
6. WHILE nobody of the queue is available, or it has no round-robin or members, the conversation SHALL
   wait in it and nothing extra is told to the customer; the panel's hint and the user guide say so.
7. With "Simulate attendant" the move SHALL happen when the turn's last message is sent, never when it
   is cancelled by a person. A handoff word that arrives meanwhile SHALL keep the queue the flow had
   chosen. IF that message expired unsent THEN the end for silence SHALL still use the queue, and an
   answer of the customer SHALL drop it. The message limit and the group's hourly limit SHALL not lose
   the queue; a turn forced out at once moves the conversation at once.
8. WHEN the run ends while on an AI chat step with a queue THEN the queue SHALL be used for: the AI's
   transfer, no decision with no arrow, a customer's handoff word, AI failure or budget, message limit,
   loop and customer silence that leaves the conversation waiting; never when a person took it, the bot was switched off here or everywhere,
   or the flow changed. After a route to another step or to another flow it no longer applies.
9. In a group the step SHALL put the conversation in the queue, which round-robin never gives (58
   criterion 8), and the bot SHALL be held by the group's own rule (25 criterion 20): after a handoff,
   a handoff word or a loop, not after a limit or silence. A resolved run never enters a queue.
10. The history line SHALL name the queue; other people's inbox lists SHALL refresh as for any handoff.

### S2: Testar, builder, docs (P1)

11. "Testar" SHALL change nothing and say to which queue the conversation would go, lighting the block.
12. The builder SHALL list the queues by alias, propose the step and the AI step's queue, refuse unknown
    ones, and show the queue by name in the preview.
13. The question before deleting a queue SHALL name the flows that send customers to it, and SHALL not
    refuse the deletion.
14. The user guide, architecture, decisions, STATE and `AGENTS.md` files SHALL describe it.

## Out of scope

| Excluded                                     | Why                              |
| -------------------------------------------- | -------------------------------- |
| a bot linked to a queue, limits on transfers | next backlog item `bot-por-fila` |
| priority, schedules or per-queue messages    | not asked                        |
| changes to queues or round-robin             | done in 58; the item says reuse  |

## Side effects

| Item                                             | Applies? | Where                                         |
| ------------------------------------------------ | -------- | --------------------------------------------- |
| Tenant isolation                                 | yes      | 3, 5                                          |
| Error texts                                      | yes      | `missing_queue` in the panel and the builder  |
| Realtime                                         | existing | 10; the handoff's own event                   |
| Screen, copy                                     | yes      | 1, 2, 10, 11; both languages, both sizes, e2e |
| Docs, decisions                                  | yes      | 14, AD-094                                    |
| Migration, queue, env, audit, WhatsApp behaviour | no       | nothing new                                   |

**Side effects check:** every row walked against the diff: tenant isolation (save and run time read the queue inside the company), access (no route added; the queue list keeps its rules), error texts, realtime (the handoff's own event), screens in both languages and sizes, erasure and merges (a run's state holds only the queue's id), old stored flows and running runs (fields are optional). No gap left
**Docs check:** user guide (queues, bots), architecture (inbox queues), decisions, STATE, AGENTS of bot-engine and db; no env var, table, job or route to list

## Answers (product-owner proxy, 2026-12-22)

- Q1: the bot stays held after "Return to queue", as after a person's transfer. The vision says the bot
  may come back once a conversation is returned; 58 already made the exception for queues. Not for
  groups, which keep their rule (condition 1).
- Q2: the AI step's own queue is included.
- Q3: the customer waits silently.
- Q4: deleting a used queue warns and does not refuse.

Conditions: (1) groups keep their hold rule and a resolved run never enters the queue; (2) a bridge to
another flow drops the AI step's queue, with a test; (3) the deletion names the flows; (4) the panel and
the user guide say that the customer waits without a notice.
