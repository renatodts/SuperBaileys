# "AI chat" step: a flow hands the conversation to an AI agent, the agent picks one of the routes the admin drew, and a bridge carries the conversation to another flow

**Approved**: 2026-12-20 - product-owner proxy: "I APPROVE the 16-ai-step plan with these conditions: 1. Add a criterion with a test: in an `ai` step, a customer message with a transfer word ends the bot's conversation as `customer_asked`. The bot sends \"Right, I'll call an attendant.\", no `bot-ai` job is enqueued and no `ai_usage` row is written. 2. Add a criterion with a test: messages of an offline batch in a conversation stopped at an `ai` step don't raise `turn` and don't enqueue `bot-ai`. 3. `applyAiTurn` checks again, together with the owner and `turn`, that the conversation is 1:1. With a test: a group never gets an AI answer. 4. Make explicit in the plan, with a test, that each AI answer (and the text that comes with a route) increments `bot_runs.messages_sent`. On reaching the agent's `max_messages`, the bot's conversation goes to the attendant as in 11-bot. The editor shows a warning when the step's `maxTurns` is above the agent's message limit. 5. Fix a text inconsistency: item 2 of Shape still says `jobId <runId>:<turn>`." - conditions carried by criteria 37-40 and the Shape fix - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** renumbered from 14-ai-step to 16-ai-step at the merge, because 14-forwarded and 15-voice-ogg reached main meanwhile (earlier commit messages say 14-ai-step)
**Review:** sent at b65bad6
**Fix pass:** done - findings 1-5 fixed: a retried inbound job re-queues the AI turn only while that turn's answer is still owed (`state.aiQueued`, never for an offline message), so no second reply, no reply to an offline batch and no AI turn before the customer answers an opening (db tests); "Test" follows "No decision" after "Maximum AI answers" without a model call (api test); the route fields input is keyed by its value, so after "Remove" the route that moves up keeps its own fields (e2e); notes not fixed, listed in the report
**Break the plan:** round 1 - critical: 1 - high: 5 - C1 BullMQ 6.9.0 refuses a custom id with one `:` (`job.js` "Custom Id cannot contain :"): the id is `bot-ai-<runId>-<turn>` (door 3, criterion 13); H1 Anthropic (Claude 4.6+) answers 400 to a request whose last message is `assistant` (prefill): the request always ends with a `user` message (criterion 10a, door 4); H2 discarded answers had no cap: at most 60 model calls per run, counted from `ai_usage.bot_run_id`, then the run ends as `limit` (criterion 20a, door 5); H3 the inbound retry branch never rebuilt the AI wait: it re-queues the AI turn when the message is the run's latest customer message (criterion 13); H4 one slow provider could take every worker slot: at most 2 AI turns in flight per company (others re-delayed 3 s), bot calls time out at 30 s, concurrency 10 (criterion 20b, door 3); also high: `ai_usage.source` had `CHECK (source in ('test'))`: migration 0019 widens it and adds `bot_run_id` (door 5)

## Problem

A company that built a flow bot (11-bot) and an AI agent (13-ai-agents) still cannot put the two
together: the agent only talks in "Test", and no customer conversation reaches it. A customer who
writes "how much is the X2 headphone? and do you deliver on Saturday?" in the middle of a menu gets "I didn't understand. Answer with the number of one of the options." three times and falls to a human. A sales flow cannot hand
a complaint to the support flow either: each flow is a closed graph, so the admin copies steps
between flows or sends everything to a person. Evidence: the repository at `563dad2` (2026-12-20)
has no step that calls a model (`packages/bot-engine/src/flow.ts` step union: message, menu,
question, condition, tag, handoff, end), and `packages/ai/test/boundary.test.ts` asserts that the
worker never imports `@superbaileys/ai`; Renato (2026-12-20): "the idea is to be able to integrate flows, send to other bots, and a bot be able to have an AI chat step, so the AI agent decides where to send if it reaches an end, you know? routes that the agent calls." (translated) and "the whole idea is to be able to have a sales agent, but it can go on in the bot's main flow to another place, or to another agent (and that depends on the configuration of the flows, and of the bridges, you know?)" (translated). The phase-2 design
(https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h, approved by proxy, AD-035) makes this its
second feature.

When this ships, a company admin adds a "AI chat" step to a flow, picks an AI agent, writes the
step's goal and declares routes ("order_closed: when the customer confirms the purchase, asks for product and amount -> create-deal step"). On a real WhatsApp conversation the agent answers the customer
turn by turn, and when it decides the conversation reached an end it calls one of the routes: the
flow continues from that route's step, with the route's fields as flow variables, or hands off to an
attendant ("Attendant", always there) or follows "No decision" after too many turns. A "Go to another bot" step carries the conversation and its variables to another flow of the company. The
flow's "Test" runs the AI step against the real model.

## Must never

| Must never                                                                                                       | Mechanism                                                                                                                                                                                                                                                                                                                                                                                           | Criterion       |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| The AI answers after an attendant took the conversation, or after the bot was switched off in it                 | the model is called outside any transaction; its answer is applied only in a transaction that locks the conversation and re-checks `owner_type = 'bot'`, the same active run, the same `turn`, `bot_off = false`, the contact not "Don't use bot" and the agent still serving the number (`applyAiTurn`)                                                                                            | 14, 15          |
| Two AI replies for one customer turn, or a reply to a message the customer already followed with another         | every customer message in an AI step bumps `bot_runs.turn`; the `bot-ai` job carries the turn it was queued for and does nothing when the run's turn moved on; its BullMQ `jobId` is `bot-ai-<runId>-<turn>` (no `:`, which BullMQ refuses) so a retry of the inbound job does not queue it twice                                                                                                   | 12, 13, 16      |
| Internal notes, history events, another conversation's messages or the attendants' internal data reach the model | the context query reads only `messages` of this conversation with `direction` in (`in`, `out`) (never `internal`), the last 30, each cut to 2,000 characters; the prompt carries the agent's instructions, the step's goal, the routes and the run's variables, nothing else                                                                                                                        | 10, 11          |
| A contact marked "Don't use bot" reaches a model                                                                 | the entry rule already refuses them (AD-032); the `bot-ai` job re-checks `contacts.bot_disabled` before the call and ends the run as `agent_off` without calling                                                                                                                                                                                                                                    | 17              |
| The agency's money is spent without bound by one conversation or one flow                                        | the monthly budget per company per connection (AD-034) is checked before every call; at most 3 model calls per turn (one retry on a provider failure, one on an empty answer); at most `maxTurns` (default 20, at most 50) AI replies per visit of a step; at most 5 AI turns in a row with no customer message; at most 60 model calls per run, discarded answers included (`ai_usage.bot_run_id`) | 18, 19, 20, 20a |
| Two flows, or a route and an AI step, send the conversation round in circles forever                             | at most 5 bridges per run (then the run ends as `loop`); the existing 10 steps per turn; the 5 AI turns in a row with no customer message                                                                                                                                                                                                                                                           | 20, 29          |
| A flow's AI step uses an AI agent of another company, or a bridge enters another company's flow                  | saving a flow checks that every `agentId` is an AI agent and every `flowId` a flow of the flow's own company (`missing_agent`, `missing_flow`); at run time both are read under the conversation's tenant (forced RLS, AD-003), so another company's id reads as missing                                                                                                                            | 4, 27, 30       |
| Deleting an AI agent silently breaks the flows that use it                                                       | `DELETE /ai-agents/:id` answers 409 `agent_in_use` with the number of flows whose JSON names it; a run that still meets a missing agent ends as `agent_off` with the summary note                                                                                                                                                                                                                   | 31, 21          |
| The customer makes the agent act on anything but this conversation's route                                       | the only tools offered in this feature are the step's routes; a route only moves this run inside its flow; a tool call that names no route is ignored                                                                                                                                                                                                                                               | 7               |
| The key reaches a log, a prompt or a message                                                                     | the worker uses `@superbaileys/ai` as the api does (AD-034: key only as the auth header, provider messages redacted); the worker logs ids and codes only, never prompt or reply text                                                                                                                                                                                                                | 22              |
| One company's slow provider delays every other company's AI answers                                              | at most 2 AI turns in flight per company (Redis counter, released in `finally`, 120 s expiry), a busy company's job is re-delayed 3 s; bot calls time out at 30 s; worker concurrency 10                                                                                                                                                                                                            | 20b             |
| A customer who asks for a person stays stuck with the AI                                                         | the handoff keywords are checked before the AI wait, as in 11-bot                                                                                                                                                                                                                                                                                                                                   | 37              |
| An offline-batch message or a group conversation gets an AI reply                                                | the freshness rule of AD-032 before the AI wait; the 1:1 check again in `applyAiTurn`                                                                                                                                                                                                                                                                                                               | 38, 39          |
| The AI sends past the flow agent's message limit                                                                 | AI replies count in `messages_sent`; `applyTurn`'s limit                                                                                                                                                                                                                                                                                                                                            | 40              |
| A provider outage leaves the customer talking to nobody                                                          | after the second failed call of a turn the run follows the "Attendant" route: summary note, conversation to "Waiting", end reason `ai_error`                                                                                                                                                                                                                                                        | 18              |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                                                                                            | Verified by | Evidence                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An OpenAI-compatible server given `tools: [{type: function, function: {name, description, parameters}}]` answers either with text in `choices[0].message.content` or with `choices[0].message.tool_calls[]` (`function.name`, `function.arguments` as a JSON string) and `finish_reason: "tool_calls"`; text and tool calls can come together | sandbox     | 13-ai-agents External behavior (2026-12-20): LiteLLM 1.81.14 and 1.111.0 in front of a fake OpenAI server returned `tool_calls` with `finish_reason: "tool_calls"`; https://platform.openai.com/docs/guides/function-calling says the arguments are a JSON string the model may get wrong ("the model may hallucinate parameters"), so arguments are parsed defensively (criterion 7) |
| Tool names must match `^[a-zA-Z0-9_-]{1,64}$`                                                                                                                                                                                                                                                                                                 | doc         | https://platform.openai.com/docs/api-reference/chat/create (`function.name`: "Must be a-z, A-Z, 0-9, or contain underscores and dashes, with a maximum length of 64"); route names are `[a-z][a-z0-9_]{0,29}` and the tool is `route_<name>`, at most 36 characters                                                                                                                   |
| Anthropic models 4.6 and later answer HTTP 400 "assistant message prefill not supported" when the last message is `assistant`, through the native API, Vertex, Bedrock and LiteLLM                                                                                                                                                            | doc         | break-the-plan round 2026-12-20: https://www.agno.com/articles/fix-assistant-message-prefill-compatibility-for-claude-4-6-across-all-providers.md, https://community.databricks.com/t5/generative-ai/fmapi-anthropic-endpoint-rejects-requests-with-trailing/td-p/156535; handled by criterion 10a                                                                                    |
| BullMQ 6.9.0 (the lockfile's) throws "Custom Id cannot contain :" for a custom job id holding `:` unless it splits into exactly 3 parts                                                                                                                                                                                                       | test        | break-the-plan round read `dist/cjs/classes/job.js:919-922` of bullmq 6.9.0; the existing ids use `-` (`packages/shared/src/bot.ts:46`); a worker test adds a real `bot-ai` job                                                                                                                                                                                                       |
| Anthropic's and Gemini's OpenAI compatibility layers accept `tools` and return `tool_calls`                                                                                                                                                                                                                                                   | doc         | https://platform.claude.com/docs/en/api/openai-sdk ("tools" and "tool_calls": fully supported, read 2026-12-20 in 13); https://ai.google.dev/gemini-api/docs/openai (function calling section). Models served by Ollama or Groq may not support tools: such a model answers with text only, so the step still converses and ends by "No decision" or "Attendant" (criterion 19)       |
| A model can return several tool calls, an unknown tool name, arguments that are not JSON, or neither text nor tool call (empty content, `finish_reason: "length"`)                                                                                                                                                                            | doc         | function-calling guide above (parallel function calling is on by default); 13-ai-agents External behavior row on reasoning models returning empty content with `length`; handled by criteria 7 and 18                                                                                                                                                                                 |
| Each call costs money on the agency's key and the content is processed by the provider                                                                                                                                                                                                                                                        | doc         | 13-ai-agents (AD-034); the connection form already shows the LGPD notice; only a flow with an AI step and an active agent linked to a number sends customer messages                                                                                                                                                                                                                  |
| BullMQ refuses to add a job whose `jobId` already exists in the queue (waiting, delayed, active, or kept completed/failed), and a delayed job runs once its delay passes                                                                                                                                                                      | doc         | https://docs.bullmq.io/guide/jobs/job-ids ("If you add a job with an id that already exists, the job will not be added"); delayed jobs https://docs.bullmq.io/guide/jobs/delayed; open-source BullMQ (AD-005); `removeOnComplete: true` lets a later job reuse an id, which the turn check makes harmless                                                                             |

## Shape

This reuses the 11-bot run machinery (`bot_runs`, `endRun`, `applyTurn`, `storeTexts`, the
`bot-events` delivery, the summary note, `enqueueSend` with priority 10), the 13-ai-agents client,
budget and usage rows, and the flow editor and "Test"; the flow stays one JSON in
`bot_agents.flow`. The rules that change an outcome run where vitest reaches: the step schema, the
route tools, the prompt and the reading of the model's answer in `packages/bot-engine` (pure), the
turn checks, bridges and limits in `packages/db/src/bot.ts` and `bot-ai.ts` (new), and the job's
call sequence in `apps/worker/src/bot-ai.ts` (new) tested against the fake provider.

1. customer message -> gateway -> `wa-inbound` -> worker `botOnInbound` (exists) - in a run waiting on an `ai` step: stamps `bot_turn_at`, bumps `bot_runs.turn`, hands back `schedule.ai` (delay 4 s) and `schedule.idle`
2. worker `deliverBot` (exists) - after the commit, queues `bot-ai` (door 3) with `jobId bot-ai-<runId>-<turn>`
3. `bot-ai` job -> `apps/worker/src/bot-ai.ts` (new) -> `prepareAiTurn` in `packages/db/src/bot-ai.ts` (new) - reads the run, the step, the AI agent, its connection (decrypted, AD-034), the budget and the last 30 customer-visible messages; ends the run without a call when a limit or a check fails
4. `@superbaileys/bot-engine` `aiRequest` (new) builds the system prompt and one `route_<name>` tool per route plus `route_atendente` -> `@superbaileys/ai` `chat` (exists) -> the provider
5. `bot-engine` `readAiAnswer` (new) - turns the answer into text, a route with its arguments, or nothing; `recordUsage` writes `ai_usage` (`source: 'bot'`) in its own transaction
6. `applyAiTurn` (new) - locks the conversation, re-checks owner, run, turn, switches and agent; text: stores and returns the bot message (one WhatsApp message), bumps the turn, schedules `bot.idle`; route: `routeTurn` (new, engine) sets variables and runs the flow from the route's step, `bridge` steps load the target flow of the same company (at most 5 per run), and the run goes on, waits, hands off or ends through `applyTurn` (exists)
7. out: `enqueueSend` (exists) with priority 10, realtime `message`; an `ai` step entered without an opening message queues `bot-ai` with no delay

```mermaid
flowchart LR
    G["1. wa-inbound: botOnInbound (exists)"] -->|"2. schedule.ai 4 s"| B["deliverBot (exists)"]
    B -->|2| Q[("bot-ai queue (door 3)")]
    Q -->|3| J["worker bot-ai.ts (new)"]
    J -->|"3 prepareAiTurn"| D["db bot-ai.ts (new)"]
    J -->|"4 aiRequest / 5 readAiAnswer"| E["bot-engine (exists)"]
    J -->|"4 chat"| A["@superbaileys/ai (exists)"]
    A -->|4| P["provider"]
    J -->|"5 usage, 6 applyAiTurn"| D
    D -->|"6 routeTurn, bridges"| E
    D -->|6| T["applyTurn (exists)"]
    T -->|"7 enqueueSend, realtime"| S["wa-send (exists)"]
    T -->|"7 next AI turn"| Q
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a flow's step can now wait on the AI instead of the customer (`state.stepId` on an `ai` step); a run can be in another flow than its agent's (`state.flowId`) - `answerTurn`, `botOnInbound`, `botOnIdle`, `simulate` branch on the step type today                                                                                                                                                                                                                                                                                                                                                                                               |
| stored data | flow JSON accepts `version: 2` and keeps reading `version: 1` unchanged (no migration); `RunState` gains optional `flowId`, `bridges`, `ai` (`{turns, chain}`), old runs read with the defaults; `ai_usage.source` gains `bot`; `ai_usage` rows older than 90 days are deleted (criterion 23)                                                                                                                                                                                                                                                                                                                                                     |
| readers     | the inbox history shows the new events `bot_route` and `bot_bridge` and the bot label "Bot · <agent>" (criterion 24); "Bot summary" gains the route's summary (criterion 25); the flow editor lists the new steps (S1, S2); "AI connections" usage counts `bot` calls with test calls (criterion 23)                                                                                                                                                                                                                                                                                                                                              |
| shared code | `checkFlow`/`flowSchema` (callers `grep -rn "checkFlow\|flowSchema"`: `packages/db/src/bot.ts`, `bot-agents.ts`, `apps/web/lib/bots.ts` types, engine tests) gain two steps; `answerTurn` and `startTurn` (callers `bot.ts`, `bot-agents.ts` `simulate`) gain the AI wait and bridges; `applyTurn` (bot.ts only) gains `schedule.ai`; `BotOutcome.schedule` (callers `apps/worker/src/wa.ts` `deliverBot`) gains `ai`; `deleteAiAgent` (caller `apps/api/src/ai-routes.ts`) gains the 409; `packages/ai/test/boundary.test.ts` changes its claim (criterion 22); `workerSchema` gains `AI_PRIVATE_HOSTS`, `AI_TIMEOUT_MS` with the api's defaults |

```mermaid
erDiagram
    bot_agents ||--o{ bot_runs : "runs (entry flow)"
    bot_agents ||--o{ bot_agents : "bridge step names flowId"
    bot_agents }o--o{ ai_agents : "ai step names agentId"
    ai_agents }o--|| ai_connections : "uses"
    ai_agents ||--o{ ai_usage : "meters (source bot or test)"
    bot_runs ||--o{ messages : "bot messages, events, summary"
```

New: no table; the `ai` and `bridge` steps inside `bot_agents.flow` (door 1), the run state fields
(door 2), the `bot-ai` queue (door 3), `ai_usage.source = 'bot'`.

```mermaid
stateDiagram-v2
    [*] --> Flow : run starts (entry rule, AD-032)
    Flow --> WaitCustomer : menu or question
    Flow --> WaitAi : ai step without opening
    Flow --> WaitCustomer : ai step with opening (the step waits on the customer)
    WaitCustomer --> WaitAi : customer message in an ai step (4 s)
    WaitAi --> WaitCustomer : AI replies with text (turn + 1)
    WaitAi --> Flow : AI calls a route
    WaitAi --> Ended : route Attendant, provider failure, budget, limit
    Flow --> Flow : bridge (at most 5)
    WaitCustomer --> Ended : attendant takes over, idle 30 min, keyword
    WaitAi --> Ended : attendant takes over (answer discarded)
    Flow --> Ended : handoff or end step
    Ended --> [*]
```

## Surface

| Route                                 | In                                                                                                                           | Out                                                                                                                                  | Status                                                                                            | Who                                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `PATCH /bot-agents/:id` (changed)     | `flow` may hold `ai` and `bridge` steps, `version` 1 or 2                                                                    | as today                                                                                                                             | 200, 422 `invalid_flow` with the new problem codes (criterion 4, 27), 403, 404                    | company admins and masters, as today                                                   |
| `POST /bot-agents/simulate` (changed) | as today                                                                                                                     | as today plus `awaitingAi: boolean`; bridges run against the saved target flows                                                      | 200, 422, 403                                                                                     | as today                                                                               |
| `POST /bot-agents/simulate-ai` (new)  | `companyId`, `flow`, `state` (from the last simulate answer), `transcript: [{role: 'customer' or 'bot', text}]` (at most 30) | the simulate shape plus `ai: {route?: string, promptTokens, completionTokens, durationMs}` or `{ok: false, code, status?, message?}` | 200, 400 `invalid_messages`, 422, 429 `test_rate_limited` / `test_busy` / `budget_exhausted`, 403 | company admins and masters of the company; agent-only members 403; other companies 404 |
| `DELETE /ai-agents/:id` (changed)     | -                                                                                                                            | `{}` or `{code: 'agent_in_use', flows: n}`                                                                                           | 204, 409 `agent_in_use`, 403, 404                                                                 | as today                                                                               |

Non-GET routes need `x-sb-csrf: 1` (AD-017). `simulate-ai` shares the "Test" counters of
`POST /ai-agents/test` (20 per minute and 3 in flight per company, AD-034).

## Landing

| One-way door                | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Alternative rejected                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Flow JSON v2 steps       | `{version: 2, start, steps}`; `{type: 'ai', agentId: uuid, goal: string (<= 2000), opening?: string (<= 4096), routes: [{name: /^[a-z][a-z0-9_]{0,29}$/ not 'atendente' or 'sem_decisao', when: string (1-300), fields?: [{name: VAR_NAME, about?: string (<= 200)}] (<= 5), next: stepId}] (<= 10, names unique), maxTurns?: 1-50 (default 20), noDecision?: stepId}`; `{type: 'bridge', flowId: uuid}`; v1 flows parse unchanged and the editor writes v2                                                                                                               | a separate `ai_steps` table: every flow rule (references, unreachable steps, "Test" of the unsaved draft) works on the one JSON today, a table would split it |
| 2. Run state fields         | `RunState` adds `flowId?: string` (the flow the run is in when a bridge moved it; absent = the run's agent), `bridges?: number`, `ai?: {turns: number, chain: number}` (turns = AI replies in this visit of the step, chain = AI turns since the last customer message); a route's summary goes into `answers` as `{question: 'Resumo da IA (<agente>)', answer}`                                                                                                                                                                                                         | a new column per field: the state is already the engine's JSON and old runs read with defaults                                                                |
| 3. `bot-ai` queue           | queue `bot-ai` in `@superbaileys/shared`, payload `{agencyId, companyId, conversationId, runId, turn}` (zod), `jobId` `bot-ai-<runId>-<turn>`, `attempts: 3`, backoff exponential from 2 s, `removeOnComplete: true`, `removeOnFail: {age: 86400}`, worker concurrency 10, per-company in-flight cap 2 (`bot-ai:busy:<companyId>`), a busy job moved back to delayed by 3 s                                                                                                                                                                                               | calling the model inside `botOnInbound`: a transaction held for seconds blocks the inbox consumer (concurrency 1, AD-013) for every company                   |
| 4. Tool and prompt contract | each route is tool `route_<name>` with parameters `{resumo?: string, <field>: string ...}` (fields required), plus `route_atendente` `{resumo?: string}`; the system prompt is the agent's instructions, then the step's goal, then "Routes" with each route's `when`, then the run's variables; customer messages are `user`, every other message of the conversation `assistant`; when the last message is not the customer's, a final `user` message "(The customer has not answered yet. Continue the conversation according to the step's goal.)" closes the request | a JSON-mode reply the engine parses: not every provider supports it, while tools are the common denominator of the presets (13-ai-agents)                     |

| 5. `ai_usage` migration | `0019_ai_step.sql`: `ai_usage.source` check widened to `('test', 'bot')`; nullable `bot_run_id uuid` with index `(bot_run_id)` | counting calls in `bot_runs.state`: a discarded answer never writes the run, so its cost would not be counted |

- Nothing else in this change is hard to reverse

## Criteria

### S1: an AI step answers a real conversation and follows the route it picks (P1)

The thinnest path: a flow with a "AI chat" step, saved from the editor, answers a customer on
WhatsApp through the worker and moves on by a route.

**Acceptance Criteria**

1. WHEN a company admin adds a step in the flow editor THEN the type list SHALL offer "AI chat" with the fields "AI agent" (the company's AI agents by name), "Goal of this step", "Opening message (optional)", "Routes" (each with "Name", "When to use", "Fields the route asks for" and "Goes to"), "Maximum AI answers" (default 20) and "No decision goes to" ("Transfer to attendant" by default); the step SHALL show the fixed line "Attendant: always available, transfers to an attendant"
2. IF the company has no AI agent THEN the agent field SHALL read "No AI agent in this company. Create one in AI agents." with a link to `/bots/ai`
3. WHEN the admin saves a flow with an `ai` step THEN the system SHALL store it as flow JSON version 2 (door 1) and a flow saved before this feature (version 1) SHALL load, run and save unchanged except for `version: 2`
4. IF a saved `ai` step names no AI agent of the flow's company, has an empty goal or one over 2,000 characters, a route name outside `[a-z][a-z0-9_]{0,29}` or equal to `atendente` or `sem_decisao`, two routes with the same name, more than 10 routes, a route with an empty "When to use" or one over 300 characters, more than 5 fields or a field name outside the variable rule, a `next` or `noDecision` that is not a step, or `maxTurns` outside 1-50 THEN the system SHALL answer 422 `invalid_flow` with the problem beside the step (`missing_agent`, `invalid_ai_step`, `invalid_route`, `missing_step`)
   - route `pedido_fechado` -> accepted; `Pedido` -> `invalid_route`; `atendente` -> `invalid_route`; an `agentId` of another company -> `missing_agent`; zero routes -> accepted (only "Attendant")
5. WHEN a run reaches an `ai` step with an opening message THEN the system SHALL send the opening (rendered with `{{variables}}`) and wait for the customer; WHEN it reaches one without an opening THEN it SHALL queue the AI turn at once, so the agent speaks first using the conversation so far
6. WHEN the AI turn runs THEN the system SHALL send to the agent's connection and model: a system message with the agent's instructions, the step's goal, the list of routes with "When to use", and the run's variables; then the conversation's last 30 customer-visible messages in order; and one tool `route_<name>` per route (parameters `resumo` optional and each field required, as strings) plus `route_atendente`, with the agent's temperature and maximum tokens (AD-034)
   - a route with fields `produto`, `valor` -> tool `route_pedido_fechado` with `required: ["produto", "valor"]`; a step with no routes -> only `route_atendente`
7. WHEN the model answers with text and no route call THEN the system SHALL send the text as one WhatsApp message (cut at 4,096 characters) labelled as the bot, bump the turn and wait; WHEN it calls a route THEN the system SHALL take the first call whose name is a route of the step, store each field argument as a flow variable (text, cut at 500 characters; a missing or non-text value stays unset), send any text the model gave with it, and continue the flow from the route's `next` in the same turn; a call naming no route SHALL be ignored
   - arguments `{"produto": "X2", "valor": 349}` -> `{{produto}}` = `X2`, `{{valor}}` = `349`; arguments `not json` -> the route is taken with no variables; tool `route_xyz` (not a route) and no text -> criterion 18's empty answer
8. WHEN the model calls `route_atendente` THEN the run SHALL end as a handoff (`handoff`, "transferred to an attendant"), with the summary note and the conversation in "Waiting" as 11-bot does
9. WHEN the AI step has given `maxTurns` replies in this visit and the customer writes again THEN the system SHALL follow "No decision" without calling the model: the `noDecision` step when set, otherwise a handoff
   10a. IF the last message of the context is not the customer's (a flow message before an AI step without opening, or the text of a route call) THEN the request SHALL end with the `user` message "(The customer has not answered yet. Continue the conversation according to the step's goal.)", so no request ends with an `assistant` message (Anthropic answers 400 to that)

   Context:

10. The context SHALL hold only messages of the conversation with direction `in` (role `user`) or `out` (role `assistant`, whoever sent it: bot, attendant or phone), the last 30 by time, each text cut at 2,000 characters; a media message SHALL read `[imagem]`, `[áudio]`, `[vídeo]`, `[documento]` or `[figurinha]` followed by its caption when it has one
11. IF the conversation has notes or history events (`direction = 'internal'`) THEN none of them SHALL appear in the request (a test puts a note with a marker word in the conversation and asserts no request body holds it)
12. WHEN a customer message arrives while the run waits on an `ai` step THEN the system SHALL bump the run's `turn` and queue the AI turn for that turn after 4 seconds, so messages sent within 4 seconds of each other are answered once
    - "hi" then "how much is the X2?" 2 s later -> one model call, whose context holds both; a third message during the model call -> that call's answer is discarded and a new turn answers all three
13. IF the inbound job of a customer message is retried after its turn was taken (a crash or a Redis error between the commit and the enqueue) THEN the system SHALL not bump the turn again and, while the run waits on an `ai` step and that message is the conversation's latest customer message, SHALL queue the AI turn again with the same `jobId` `bot-ai-<runId>-<turn>`, so the customer is answered once
14. IF, when the model's answer comes back, the conversation is no longer owned by the bot, the run ended or changed, the turn moved on, or the bot was switched off in the conversation THEN the system SHALL discard the answer and send nothing (the usage row is still written)
15. IF an attendant takes the conversation while the AI turn is in flight THEN the run SHALL end as `human` at once (as 11-bot) and the AI's answer SHALL not be stored or sent
16. WHEN two `bot-ai` jobs of the same run and turn run (a retry after a crash) THEN at most one SHALL store a reply, because applying a reply bumps the turn
17. IF the contact is marked "Don't use bot", the agent is no longer active or linked to the number, or the chat is not 1:1 when the AI turn starts THEN the system SHALL end the run as `agent_off` without calling the model
18. IF the provider call fails (any `AiError`) THEN the system SHALL retry once after 2 seconds; IF the second call fails, or the model answers twice with neither text nor a route, THEN the run SHALL end through the "Attendant" route with reason `ai_error` ("the AI didn't answer"), and the summary note SHALL add the line "AI error: <text of the code>" (13-ai-agents texts)
19. IF the company's month on the agent's connection has reached its budget, or the connection has no model or an unreadable key, THEN the system SHALL end the run through the "Attendant" route without calling, with reason `ai_budget` ("AI token limit") or `ai_error`
    20a. IF a run has made 60 model calls (its `ai_usage` rows, discarded answers included) THEN the next AI turn SHALL end the run as `limit` without calling

    Fairness:

20b. IF a company already has 2 AI turns in flight THEN its next `bot-ai` job SHALL wait 3 s and try again without calling, so other companies' turns run; a bot call SHALL time out after 30 s (or `AI_TIMEOUT_MS` when lower)

    Loops:

20. IF 5 AI turns ran in a row with no customer message between them (routes that lead to other AI steps without an opening) THEN the run SHALL end as `loop`
21. IF the `ai` step's agent was deleted, or the step is gone from the flow, when the AI turn runs THEN the run SHALL end as `agent_off` or `flow_changed` with the summary note
22. The worker SHALL call a model only from the `bot-ai` job; `packages/ai/test/boundary.test.ts` SHALL assert that, of the worker's code, only `apps/worker/src/bot-ai.ts` imports `@superbaileys/ai`, and that the gateway, `packages/db` and `packages/bot-engine` never import its client entry; the worker SHALL log the job's ids, outcome code and token counts, never a prompt or reply text
23. WHEN an AI turn makes a call THEN the system SHALL write one `ai_usage` row (`source: 'bot'`, `bot_run_id`, agent, connection, model, tokens, duration, `outcome` `ok` or the code), counted in the budget and in "AI connections" usage, and SHALL delete that company's `ai_usage` rows older than 90 days in the same transaction

### S2: routes are visible to attendants, and a bridge carries the conversation to another flow (P1)

**Acceptance Criteria**

24. WHEN the AI takes a route THEN the conversation history SHALL show the event "Bot <flow>: AI <agent> chose the route <name>" (`bot_route`), and the AI's messages SHALL be labelled "Bot · <agent>" in the conversation
25. WHEN a run ends after an AI route with a `resumo` THEN "Bot summary" SHALL hold the line "AI summary (<agent>): <summary>" with the questions answered before, and the route's fields as "<field>: <value>" lines
26. WHEN a company admin adds an "Go to another bot" step THEN the editor SHALL offer the company's other flows by name, and the step SHALL show "The conversation continues in the flow <name>, with the variables."
27. IF a saved bridge names a flow that is not another flow of the same company THEN the system SHALL answer 422 `invalid_flow` with `missing_flow` beside the step (the flow itself included)
28. WHEN a run reaches a bridge THEN the system SHALL continue, in the same turn, from the target flow's start with the run's variables and answers, record `bot_bridge` "Bot <flow>: moved to the flow <target>" in the history, and from then on answer with the target flow (`state.flowId`); the target flow need not be linked to a number or active, and the run SHALL keep ending when the entry flow is switched off or unlinked (11-bot criterion 23)
29. IF a run reaches a 6th bridge THEN it SHALL end as `loop` ("loop in the flow")
30. IF the bridge's target flow was deleted or no longer passes `checkFlow` when the run reaches it, or while the run is in it, THEN the run SHALL end as `flow_changed` with the summary note
31. IF an admin deletes an AI agent that one or more flows of the company name in an `ai` step THEN the system SHALL answer 409 `agent_in_use` with `flows: <n>` and show "Used in <n> flow(s). Take the agent out of the steps before deleting."

### S3: "Test" in the flow editor runs the AI step against the real model (P2)

**Acceptance Criteria**

32. WHEN an admin uses "Test" on a flow and the run reaches an `ai` step THEN the tester SHALL call the real model with the draft flow, the saved AI agent and the tester's transcript as the conversation (customer lines as `user`, bot lines as `assistant`), show the reply, and show "AI chose the route <name>" when it takes a route, then go on with the flow as edited; nothing SHALL be stored but the `ai_usage` row (`source: 'test'`)
33. IF the company has 20 test calls in the current minute or 3 in flight, or the budget is reached, THEN `simulate-ai` SHALL answer 429 with the 13-ai-agents codes and the tester SHALL show their texts; the tester SHALL stop at "waiting for the customer" between AI turns exactly as the real run does
34. WHEN "Test" reaches a bridge THEN it SHALL continue in the saved version of the target flow and show "Moved to the flow <name>"

### S4: limits and screens (P2)

**Acceptance Criteria**

35. The worker's config SHALL read `AI_PRIVATE_HOSTS` and `AI_TIMEOUT_MS` with the api's defaults (empty, 60,000 ms), and compose SHALL pass them to the worker, so no production setting is needed to deploy
36. The new editor fields SHALL work at 1280x800 and 390x844 (AD-031), one column on the phone, and the routes list SHALL let the admin add, edit and remove a route ("Add route", "Remove")

### Conditions of the approval

37. WHEN a customer message in a run waiting on an `ai` step holds one of the agent's handoff keywords (11-bot criterion 24) THEN the run SHALL end as `customer_asked` sending "Right, I'll call an attendant.", with no `bot-ai` job queued and no `ai_usage` row written
38. IF a customer message of WhatsApp's offline batch, or one older than 10 minutes, arrives in a run waiting on an `ai` step THEN the system SHALL not bump the turn and SHALL not queue `bot-ai` (AD-032)
39. `applyAiTurn` SHALL re-check that the conversation is 1:1 with the contact; a group conversation SHALL never receive an AI reply
40. Each AI reply, and the text sent with a route, SHALL count in `bot_runs.messages_sent`; at the agent's `max_messages` the run SHALL hand off as `limit` (11-bot); the editor SHALL warn "The bot's message limit (<n>) is below this step's maximum of answers." when the step's `maxTurns` is above it

## Out of scope

| Excluded                                                                                 | Why                                                                                               |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Native CRM tools, skills, MCP servers                                                    | features 3 and 4 of phase 2 (AD-035)                                                              |
| The canvas editor                                                                        | feature 5                                                                                         |
| An admin view of each AI turn's prompt and tool calls                                    | the design's "record of the turn"; the route events and usage rows cover what attendants need now |
| Audio transcription                                                                      | later (AD-035); audio reads `[áudio]` (criterion 10)                                              |
| Streaming replies, several WhatsApp messages per AI turn                                 | one message per turn as AD-032                                                                    |
| An AI step in a flow that starts a run without a customer message (scheduled or webhook) | feature 6                                                                                         |
| A per-conversation token count                                                           | `ai_usage` keeps the agent and company; per conversation can come with the turn log               |

## Assumptions

| Assumption                     | Chosen default                                                                                | Rationale                                                                               | Confirmed? |
| ------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------- |
| Debounce before an AI turn     | 4 s after each customer message                                                               | design default ("join chopped messages")                                                | y          |
| Reply length                   | the agent's maximum tokens bound it; cut at 4,096 characters (one WhatsApp message)           | the design's 1,000 characters would cut sentences; the instructions can ask for brevity | y          |
| AI replies per visit of a step | 20 by default, 1-50 per step, then "No decision"                                              | design default                                                                          | y          |
| Calls per turn                 | at most 3 (one retry on failure, one on an empty answer); routes are the only tools           | the design's 8 tool calls apply when native and MCP tools exist (features 3, 4)         | y          |
| Context                        | last 30 customer-visible messages, before the bot included, 2,000 characters each             | design Q3                                                                               | y          |
| Provider failure               | one retry after 2 s, then "Attendant" with `ai_error`                                         | design default ("2 attempts")                                                           | y          |
| Bridges                        | at most 5 per run; the target flow need not be active or linked; variables and answers travel | design ("at most 5 bridges")                                                            | y          |
| Whose messages are `assistant` | bot, attendant and phone messages alike                                                       | the customer sees one company; the agent must not repeat what an attendant said         | y          |
| Test of AI in the flow "Test"  | the saved AI agent, the draft flow, the transcript in the page; usage `test`                  | the agent has its own "Test" for drafts of the agent                                    | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 debounce: "I accept the 4 s after each customer message, counted again at each message." - criterion 12 / Assumptions
- Q2 reply length: "I accept swapping the design's 1,000 characters for the agent's token cap, with a cut at 4,096 characters (one message)." - criterion 7 / Assumptions
- Q3 replies per visit: "I accept 20 answers by default, configurable from 1 to 50 per step, and then \"No decision\"." - criteria 1, 4, 9
- Q4 calls per turn: "I accept at most 3 calls per turn (one retry on failure and one on an empty answer), with the routes as the only tools in this feature. [...] I also accept the cap of 60 calls per conversation and the time limit of 30 s per bot call instead of the 60 s per turn." - criteria 18, 20a, 20b
- Q5 context: "I accept the last 30 messages visible to the customer, including those from before the bot, with 2,000 characters each." - criterion 10
- Q6 provider failure: "I accept one retry after 2 s and, if it fails again, the route \"Attendant\" with `ai_error`." - criterion 18
- Q7 bridges: "I accept at most 5 bridges per conversation. I also accept that the target flow does not need to be active nor linked to a number, and that the variables and answers go on with the conversation." - criteria 28, 29
- Q8 assistant role: "I accept that the messages of attendants and of the company's phone go as \"assistant\", the same as the bot's." - criterion 10
- Q9 flow Test: "Accepted: the \"Test\" of the flow uses the saved AI agent, the draft of the flow and the page's transcript, and the usage is recorded as `test`." - criterion 32
- Q10 must never: "I confirm every line of \"Must never\" of the plan and add four: [handoff keywords in an ai step; offline batch; 1:1 at apply; max_messages counts AI replies]" - Must never rows, criteria 37-40

## Differences from the source

None - the product matches the source

## Sources

- Phase-2 design https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h (2026-12-20, approved by proxy) - binding - concepts, routes as tools, built-in "Attendant" and "No decision", bridges, the `bot-ai` job with 4 s wait and revalidation, limits
- AD-035 in `.specs/STATE.md` - binding - scope of this feature
- Renato's messages of 2026-12-20 quoted in Problem - binding - the goal
