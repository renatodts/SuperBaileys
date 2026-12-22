verified_sha: 75497af3c7e50f9964c0df5b95fb5cfe3be7300a
fix_pass_sha: 9ad54892b70f3dd1c93d1cf3bb7203aaae41f0f5

# Review of 74-flow-queue-step

**Verdict: needs a fix pass: one medium problem and four low ones. No customer is lost and no other company's queue is used.** The step, the
AI chat's queue, the hold, the groups, "Testar", the builder and the deletion warning do what the request asks. What fails is
which queue is used when the flow was edited during an AI chat, and three rarer paths that end a run with the wrong queue.

How it was checked: the request, the 14 criteria, the answers and every `## Must never` row read against the code, with every
caller of `endRun` and `applyTurn`; 20 throwaway cases over a fresh database, using the helpers of
`packages/db/test/bot-queue.test.ts`, and one over the builder (all deleted afterwards); three of the author's screenshots looked
at (block on desktop, AI chat and deletion on phone). The full suite and the browser specs were not run again. Webhook-started
runs, HTTP and deal steps, the lock order against `deleteQueue` and the merge of contacts were read, not run.

## Findings

1. **Medium. An AI chat whose queue was edited meanwhile still uses the old one when it ends by AI failure, silence or a loop**
   (criterion 8; Shape 1 and AD-094 (2): "read again from the flow as it is now at each turn"). `withStepQueue` and `aiTurn` read
   it again, but the paths that call `endRun` directly pass `run.state` as stored: `endThroughAttendant` (`ai_error`,
   `ai_budget`), `loop` and the 60-call `limit` in `packages/db/src/bot-ai.ts`; `botOnIdle` and the group's fast-reply `loop` in
   `packages/db/src/bot.ts`. Silence has a 30 minute window, and a run already on the chat when an admin first picks a queue is
   affected too.
   - Probe: the customer writes, the run waits on the AI chat, the flow is saved with another queue, the run ends.
   - Result, for `ai_error` and for `idle` alike: Sales changed to Support ends in **Sales**; none changed to Support ends in
     **no queue**; Sales removed ends in **Sales**, with `queue_hold`. Sales replaced by Support and then deleted, on `ai_error`,
     ends in no queue with "the chosen queue no longer exists". A group's AI chain `loop` also ends in Sales. The handoff word,
     in the same three edits, is right each time. `budget`, `limit` and the fast-reply loop were read only.
   - The test "follows an edit of the flow made meanwhile" covers only the AI's own transfer.

2. **Low. The end for silence loses the chosen queue when the goodbye is still planned** (criterion 7).
   `droppedQueueId` is written only when something expires the message first. `botOnIdle` reads it before `endRun` cancels what is
   planned, and never looks at `pending.next.queueId`. It needs the `bot.say` job to be lost or to fail for good; after a plain
   worker stop the send step is due first and expires the message, which works.
   - Probe: menu to a queue step with "Simulate attendant", the send step never runs, `botOnIdle` runs.
   - Result: `idle`, waiting, `queue_id` null, `queue_hold` false. Expected: Support, as when the message expired first.

3. **Low. After a route to a plain "Transfer to attendant" whose goodbye expired, the AI chat's queue is used** (criterion 8:
   "After a route to another step ... it no longer applies"). `dropPending` (`packages/db/src/bot-pending.ts`) remembers a chosen
   queue but not that the turn had chosen none, so the end for silence falls back to the chat's `state.queueId`.
   - Probe: AI chat with Sales, route to a `handoff` step with text, the message expires, `botOnIdle`.
   - Result: `idle`, waiting in **Sales**. The same route with its message sent would leave the queue alone.

4. **Low. A step that stops being an AI chat under a run leaves its queue behind** (criterion 8). `withStepQueue` returns the state
   untouched when the step is not `ai`, and `answerTurn` in `packages/bot-engine/src/run.ts` clears `queueId` only on an AI step.
   The panel keeps a step's id when its type is changed, so this can be done from the canvas.
   - Probe: run waiting on `ia` with Sales; `ia` is saved as a question that leads to a plain `handoff`; the customer answers.
   - Result: ends `handoff` in **Sales**, which the flow no longer names anywhere.

5. **Low. The AD-094 row of `.specs/STATE.md` is incomplete** (criterion 14). The table has five columns; the row has only the id
   and the decision, with no rationale, status or date.
   - Probe: cells counted per row: AD-092 and AD-093 have all five, AD-094 has two. `docs:check` does not look at this.

## Notes

- A handoff word during a planned AI **reply** uses the queue of when the reply was planned, not the flow's current one: `applyTurn` puts `pending.next.queueId` over what `withStepQueue` just read. Seen in a probe (Sales changed to Support ends in Sales); the window is the few seconds of the simulated typing.
- A handoff word after a goodbye that expired ends in no queue. Criterion 7 says an answer drops it, so this is as written, but a customer who asks for a person then loses the department the flow had chosen.
- Tests: "groups" has only the handoff case. The group's limit (queue, no hold), handoff word (queue, held) and silence that resolves (no queue) were right in probes, but no test holds them, nor condition 1, "a resolved run never enters the queue".
- Builder: a deleted queue is shown to the model as `"queueId":"?"` while the prompt says to repeat the one the step has; repeating it is refused as unknown, so the model needs another try to change that step.
- `listQueues` in `packages/db/src/queues.ts` cites criterion 14 for the flows' names; it is 13.
