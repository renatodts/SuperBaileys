# Bot "re-evaluated": a customer message rethinks a planned AI reply, actions wait for the send

**Approved**: 2026-12-21 - product-owner proxy: "VERDICT: APPROVE with conditions. 1. A `now` MCP write cannot be undone: help text says so, and the re-run AI context lists the `now` MCP calls already made (db test). 2. A handoff keyword or an attendant message while a reply is pending fails the unqueued messages and drops `pending` in the same transaction (criterion + db test). 3. Name the internal note and the handoff explicitly as deferred actions. 4. Flow steps are not re-evaluated, but their actions still wait for the send. 5. Answer Renato on images and audio directly." Q1-Q4 answered (see Answers). (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** fresh reviewer sub-agent on the branch diff; verdict: changes requested, 12 findings (3 high: a retried send step lost the commit's owed jobs; a dropped turn let its sibling messages leave; a dropped ending turn left the run active; 4 medium: the retry skipped the guard, a SQL error in a deferred write aborted the send step, struck replies counted toward the limit, `awaitAi` after a route away; 5 low)
**Fix pass:** done - high 1: the retried send step asks again for the owed idle/AI/HTTP jobs and the `bot.mcp` kept as `state.mcpOwed`; high 2: dropping a turn fails its other planned messages with the same reason; high 3: a planned turn always schedules idle; medium: the retry runs the guard's owner and person checks, deferred writes catch any error inside their savepoint, re-evaluation gives the count back, `awaitAi` only when the turn stays on its AI step; low: the failed-write label dropped from criterion 11 (the note says it), `invalid_run_mode` stays 400, `bot.mcp` without MCP options fails the job, new-pick default tested. Not fixed: a deferred MCP write whose `applyAiTurn` delivery fails with nothing planned is not re-emitted by `resumeRun` (rare; the ledger keeps it from repeating)
**Break the plan:** round 1 - critical: 3 - high: 5 - C1 a deferred turn kept `run.turn`, so a retried inbound re-queued the same AI turn and the re-evaluation's job id collided: the turn number, `messagesSent`, `aiQueued` and idle change at plan time, only the actions wait (Shape "Pending commit"); C2 a second `applyTurn` overwrote the one `pending` slot: `applyTurn` never plans over a pending turn, an AI-step inbound that cannot re-evaluate sets `pending.awaitAi` (criteria 7, 7a); C3 dry-runs rolled back one by one could not see each other (`criar_negocio` then `mover_negocio`, note and deal caps): each dry run replays the turn's earlier deferred CRM calls in one savepoint (criterion 10); H1 deferred MCP calls stopped by the run-turn check: own ledger keyed by `turnId`, checks company and contact only (criterion 11); H2 a customer message between `enqueueSend` and `markSayQueued` struck a message already gone: the send step claims `queued` and applies the commit under the lock, then queues (criterion 2); H3 partial re-evaluation after a handoff text left: re-evaluate only when none of the turn's messages is queued (criterion 5); H4 a handoff keyword became pending: `customer_asked` commits at once (criterion 3a); H5 `endRun` reasons that left planned messages and pending: `endRun` always cancels planned messages and drops pending (criterion 3); M1 group context; M2 commit merges `aiActions`, pending stores the call fields CRM needs; M3 cap in `run.state`; M4 the `bot.say` step delivers the commit outcome; M5 one `dropPending` for every failing path; M6 a commit-time CRM failure adds an internal note; M7 retried inbound on a flow turn keeps the pending commit (db test)
**Side effects check:** all rows of `docs/side-effects.md` walked against the diff - applied: audit (MCP pick `run_mode` rides the existing `ai_agent.update`), access (no new route; `mcpTools[].runMode` under the existing checks), error texts (`invalid_run_mode` in apps/web lib/ai.ts), queue or job (`bot.mcp` on `bot-ai`, schema and `enqueueBotMcp` in packages/shared, named in docs/architecture.md hop 4), realtime (conversation `message` after a commit and a re-evaluation; ids only), migration (0045: additive column, existing rows `now`, default `after_send`, CHECK), screen or control (struck bubble, run-mode select; e2e in bot-typing.spec.ts), copy (Portuguese, PO Q4), WhatsApp behaviour (re-evaluated replies never leave; self-hosting step 11 extended), logs (no new log line carries text or arguments), contact data (MCP arguments live in `bot_runs.state.pending` and the `bot.mcp` job until the send, like run variables), decisions (AD-072); no env var, dependency or paid service
**Docs check:** re-read docs/user-guide.md (bots), docs/self-hosting.md step 11, docs/architecture.md (bot turn, queues), packages/db, apps/worker and packages/shared AGENTS.md, docs/decisions.md - updated all of them with AD-072; apps/web AGENTS.md still true

## Problem

With "Simulate an attendant" (43-bot-typing, AD-059) a turn's texts are stored planned and leave
seconds later through `bot.say` jobs, but everything else of the turn is applied at once in
`applyTurn` / `applyAiTurn` (packages/db/src/bot.ts, bot-ai.ts): the run moves to the next step,
flow effects (tags, fields) are written, a route or handoff ends the run, and the AI step's CRM
tools (`salvar_campo`, tags, deal, `nota_interna`, packages/db/src/ai-crm.ts) and MCP
writes ran during the model loop (apps/worker/src/bot-ai.ts). Renato saw it in production on
2026-12-21: the AI chose a route, wrote the "Bot summary" note and handed off to a person while
its last reply was still waiting; the customer then wrote again ("like asking a robot, you know" (translated))
and the bot could not take it into account.

Renato asked (thread, 2026-12-21 21:48-21:51 UTC):

1. A customer message that arrives while the bot's reply is still waiting strikes that reply,
   shows it as "Reconsidered", and the bot thinks again with the new information.
2. "The bot's actions may only be taken after the message is sent, after the timer, since the timer can cancel pending actions" (translated): a turn's actions take effect only once its messages are sent; a
   cancelled reply cancels its pending actions.
3. MCP actions: an option per tool, an execution mode ("at once" or "after the send").

## Must never

| Must never                                                                                                                                                                                  | Mechanism                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A planned turn's action (step change, route, handoff, run end, flow effect, CRM write, internal note, deferred MCP write) takes effect before the turn's last message is queued to WhatsApp | `applyTurn` with a plan stores the turn's commit as `bot_runs.state.pending` and applies nothing else; the send step of the turn's last message applies it in the same transaction as `markSayQueued` (db test) |
| A cancelled, re-evaluated or expired reply leaves its actions applied later                                                                                                                 | every path that fails a planned message of the turn (`cancelSays`, re-evaluation, `bot_expired`) drops `state.pending` in the same transaction (db test per path)                                               |
| A pending commit is applied twice (retried send job, retried inbound)                                                                                                                       | the commit is keyed by `pending.turnId`; applying clears it under the conversation lock; a second call finds none (db test)                                                                                     |
| A re-evaluated message reaches the customer                                                                                                                                                 | re-evaluation fails the turn's still-`pending` planned messages (status `failed`, `bot_reevaluated`) under the conversation lock; the send step acts only on `pending` rows (existing guard)                    |
| The AI reads its own struck reply as said                                                                                                                                                   | `contextOf` skips bot messages failed `bot_cancelled`, `bot_reevaluated` or `bot_expired` (closes the 43 review note "AI context reads failed planned messages") (db test)                                      |
| A deferred CRM write is lost silently                                                                                                                                                       | a deferred call that fails at commit is listed in the `bot_tools` history event as failed (code only) (db test)                                                                                                 |
| An existing agent changes behaviour                                                                                                                                                         | with "Simulate an attendant" off nothing is planned, so `applyTurn` commits at once exactly as today; MCP tools default to "at once" (existing rows keep today's behaviour) (db test)                           |
| A re-evaluation loop burns the AI budget                                                                                                                                                    | at most 3 re-evaluations per run turn chain; the 4th customer message while planned waits as today (43 criterion 6b) (db test)                                                                                  |
| Logs carry message text or tool arguments                                                                                                                                                   | new log lines carry ids and codes only (AD-006)                                                                                                                                                                 |

## Shape

**Pending commit.** `RunState.pending?: { turnId, turn, aiStep, awaitAi?, next: RunState, end?, effects, events, crm: CrmCall[], mcp: McpCall[], call?: {offered, crm, flowName, aiAgentName, contactId} }`.
`applyTurn` with a plan (simulation on and texts) does at plan time what keeps the bookkeeping
honest: store the planned texts (`payload.botSay.last: true` on the turn's last one), bump
`run.turn`, add `messagesSent`, clear `aiQueued`, schedule `bot.idle` from the last `dueAt`. What
waits in `pending`: the next step state (`next`), flow effects (tags, fields), history events
(route, end), the run end (handoff, route to a person, limit, loop), the AI step's CRM writes
(including `nota_interna`, the "Bot summary" note) and `after_send` MCP writes. Without a plan
`applyTurn` applies everything at once (today). `applyTurn` never plans over an existing
`pending` (it commits nothing and returns none, logged code `pending_busy`).

**Commit point.** The `bot.say` send step of the turn's last message, inside `botSayStep`'s locked
transaction: claim `queued`, apply `pending` when the run is active and `run.turn === pending.turn`
(merge `aiActions`, apply effects, events, CRM writes each in a savepoint, end run or move to
`next`, schedule the AI turn when `awaitAi`), return the send plus the commit's `BotOutcome`; the
worker queues the send (idempotent `clientMessageId`) and then delivers the outcome
(`deliverBot`: idle/AI schedule, contact realtime, the `bot.mcp` job). A retry that finds
`queued` re-returns the send only. A CRM write that fails at commit is listed failed in
`bot_tools` and adds an internal note "Bot action not applied: <tool>" (code only).

**Dropping.** `dropPending(tx, conversationId)` runs wherever planned messages fail: `cancelSays`
(person took, moved or answered; bot or agent off), `bot_expired`, re-evaluation, and every
`endRun` (which now always cancels planned messages too).

**Re-evaluation.** In `botOnInbound` / `groupOnInbound`, a customer message while `pending.aiStep`
and none of the turn's messages queued and `state.reevaluations < 3`: fail the turn's messages
`bot_reevaluated`, drop `pending`, bump `run.turn`, set `aiQueued = turn` and
`reevaluations + 1`, schedule the AI turn after `AI_DEBOUNCE_MS`. Otherwise on an AI step the
message sets `pending.awaitAi = true` (the commit schedules the AI turn). `reevaluations` resets
at each commit; the cap logs code `reevaluate_cap`. A handoff keyword (`customer_asked`) cancels
the planned messages, drops `pending` and commits its own turn at once (only its text is
planned). Flow (non-AI) steps keep 43 criterion 6a.

**AI tools during the loop.** `call.simulate` tells the worker the turn will be planned. CRM
writes go through `crmToolIn(tx, ...)` (the body of `runCrmTool` on a given transaction): a dry
run replays the turn's earlier deferred CRM calls and then this one inside one savepoint rolled
back, so validation, caps and the model's answer are as if applied; the call is added to the
turn's deferred list. Read tools (knowledge, pages, search) run at once. MCP: read-only tools run
at once; a write tool with `run_mode = 'now'` runs at once (its ledger entry is listed to the
model on a re-run: "Already run in this conversation: <server>: <tool>"); `after_send` is answered
"scheduled: it will run when the answer is sent" and runs in the `bot.mcp` job with its
own ledger keyed by `turnId` (checks company and contact, not the run).

**Context.** `contextOf` and `groupContextRows` skip bot messages failed `bot_cancelled`,
`bot_reevaluated` or `bot_expired`.

**Data.** Migration: `ai_agent_mcp_tools.run_mode text not null default 'now'` (backfills existing
rows) then `alter ... set default 'after_send'`, CHECK (`now`, `after_send`). Pending and the cap
live in `bot_runs.state`; `last` in `messages.payload.botSay`.

**Screens.** Inbox bubble of a `bot_reevaluated` message: text struck through, line "Reconsidered · the customer wrote before it was sent". AI agent page, MCP write tool: select "Run: At once / After the send", help "After the send: it only happens if the answer is sent. At once: it happens even if the answer is evaluated again. Applies with Simulate an attendant on."

## Side effects

Audit (agent MCP tool `run_mode` change in the existing `ai_agent.update` sentence), error texts
(`invalid_run_mode`), queue or job (`bot.mcp` payload in packages/shared, architecture queue row),
realtime (conversation `message` after re-evaluation and after a commit; ids only), migration
(additive column with default + CHECK), screen or control (bubble state, select), copy
(Portuguese), WhatsApp behaviour (fewer/later sends; self-hosting step 11 gains a re-evaluation
check), logs (ids and codes), decisions (new AD; AD-059 clause "actions at once" changes),
contact data (none new).

## Criteria

### S1: actions wait for the send (P1)

1. WHEN a planned turn is applied THEN its next step, flow effects, events, run end (handoff,
   route to a person), CRM writes (internal note included) and `after_send` MCP writes SHALL NOT
   take effect until its last message is queued; the turn number, message count and idle timer
   change at once.
2. WHEN the send step of a turn's last message runs THEN it SHALL claim `queued` and apply the
   pending commit once, under the conversation lock, before the send is queued; a retry re-queues
   the same send only.
3. WHEN any planned message of the turn is cancelled, expired or re-evaluated, a person or the
   phone answers, the bot is switched off, or the run ends for any reason THEN the pending commit
   SHALL be dropped in the same transaction.
4. WHEN a handoff keyword arrives THEN the planned messages SHALL be cancelled, pending dropped,
   and the handoff applied at once (only its text planned).
5. WHEN simulation is off THEN `applyTurn` SHALL behave exactly as before.

### S2: a customer message re-evaluates a planned AI reply (P1)

6. WHEN a customer message arrives while an AI-origin turn is pending and none of its messages is
   queued THEN they SHALL be failed `bot_reevaluated`, pending dropped, and one AI turn scheduled
   on the same step after the debounce, under a new turn number.
7. WHEN a message of that turn is already queued, or the run re-evaluated 3 times since its last
   commit THEN the customer message SHALL mark the pending turn so its commit schedules the AI
   turn.
8. WHEN a turn would be planned while another is pending THEN nothing SHALL be overwritten.
9. WHEN the AI context is built (one-to-one and group) THEN failed bot messages SHALL be left out,
   and `now` MCP writes already made SHALL be listed.
10. WHEN the step is a flow (non-AI) step THEN 43 criterion 6a SHALL hold; its actions still wait.

### S3: AI tool calls under simulation (P1)

11. WHEN a planned AI turn calls a CRM write tool THEN it SHALL be dry-run with the turn's earlier
    deferred calls in one rolled-back savepoint, deferred, and applied at commit; a failure at
    commit SHALL add an internal note naming it.
    11a. WHEN a turn with deferred CRM or MCP calls plans no text (an AI error such as
    `empty_answer` after 51-ai-follow-through, a route with no text) THEN the deferred calls
    SHALL be applied at once with the rest of the turn (nothing to wait for).
12. WHEN it calls an MCP write tool with `after_send` THEN it SHALL run in a `bot.mcp` job after
    the commit with its own ledger, never when the turn is dropped; `now` and read-only tools run
    during the loop. A send step retried after its commit asks again for the owed jobs.
13. WHEN an agent's MCP tool is saved THEN `run_mode` SHALL be `now` or `after_send` (400
    `invalid_run_mode`; the api's body schema refuses other values first); read-only tools are always `now`; existing rows stay `now`, new rows
    default to `after_send`.

### S4: the attendant sees it (P1)

14. WHEN a message is `bot_reevaluated` THEN the inbox SHALL show it struck through with
    "Reconsidered · the customer wrote before it was sent" (desktop and phone, e2e).
15. WHEN an MCP write tool is listed on the AI agent page THEN it SHALL offer the run mode select
    with its help text.

## Out of scope

Re-evaluating flow (non-AI) steps (their actions still wait for the send, S1); images reaching the model (separate backlog); deferring
actions when simulation is off (nothing to wait for).

## Answers

- Q1 (PO proxy): existing MCP rows stay `now`; new rows default to `after_send`.
- Q2 (PO proxy): 3, reset at each commit, code logged at the cap.
- Q3 (PO proxy): yes, `aiStep` follows the turn's origin.
- Q4 (PO proxy): "Reconsidered · the customer wrote before it was sent"; select "Run: At once / After the send".
