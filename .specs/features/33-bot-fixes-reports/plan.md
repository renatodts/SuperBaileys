# Bot by flow: review fixes and bot reports

**Approved**: 2026-12-21 - product-owner proxy: "VERDICT: APPROVE with conditions 1. Make the Problem section and the state diagram match criterion 1. 2. Add the two Must never rows above, each with its test (no second handoff message; no message content or contact data in reports). 3. Write down in the plan that the backlog item's first instruction was done ... Also state which fixes reach groups. 4. Record AD-050 for the per-agent window and the report buckets. 5. At delivery, tell Renato the Q4 decision and that the WhatsApp Business real-phone check is his to run (README step 7), now tracked as a Backlog ideia item. 6. Keep no new engine: every change goes through the existing bot.ts functions and the shared capTurn." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** criterion 21 at 390 px follows the panel's existing table-as-cards pattern (`settings.css`, one card per flow with label and value per line) instead of a sideways scroll, so the reports look like every other table on a phone; at 1280 px the table scrolls inside its card when it is wider. "Ver motivos" sits under the flow name instead of its own column. Agent editor field: "Voltar a atender depois de (horas)".
**Review:** sent at 0c07a8a - fresh reviewer sub-agent on `95fff7e..6f2b0b9`; verdict: not ready, 2 findings (a timeout ignored an earlier request for a person; custom-period filters did not reload)
**Fix pass:** done - finding 1: `botOnTimeout` reads every customer message since the trigger and answers a handoff when any asked for a person, not only the newest (db test "a request for a person followed by another message is still a handoff"); finding 2: in a custom period, changing "Agrupar por" or "Empresa" reloads the report with the dates shown (e2e step); notes fixed in passing: the e2e `Salvo.` locator is exact, deleted-flow rows get their own React key, a user with no company sees "Nenhuma empresa para mostrar.", STATE.md's 11-bot open notes point at this feature; other notes left as notes (see review.md)
**Side effects check:** all rows of `docs/side-effects.md` walked against `95fff7e..HEAD` - applied: audit sentence (`bot_agent.update` detail `fields` gains `reentryHours`; the existing sentence "alterou o bot" needs nothing new), access (`GET /bot-reports`: 401, 403 attendant, 404 other agency, api test), error texts (`invalid_reentry` in `botErrorText`, report errors in the page), migration (0031: additive column with default 12, CHECK 1..168, index; nothing removed), screen or control (reports page and editor field at 1280x800 and 390x844, `e2e/tests/reports.spec.ts`, screenshots checked), copy (Portuguese labels, `END_REASON` words reused), WhatsApp behaviour (fewer bot messages: first-message handoff, limit end; README step 7 gains the first-message check), docs, decisions (AD-050); no queue, realtime kind, env var, dependency, contact data store, log line or paid service. Gap found and fixed: 16-ai-step's limit test asserted the old "ends at the next turn" order (rewritten with criterion 5).
**Docs check:** re-read README Bots section and go-live step 7, `docs/architecture.md` bot turn, `packages/db/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md`, `e2e/AGENTS.md`, `docs/decisions.md` - README (handoff, re-entry hours, Reports, step 7), architecture hop 2, db/web/e2e AGENTS entry files, decisions AD-050 updated; `apps/api/AGENTS.md` still true
**Break the plan:** round 1 - critical: 1 - high: 5 - C1 a 0-hour window removed the 1:1 anti-loop brake: floor 1 h and a fixed brake of 3 runs per conversation per 24 h (criterion 10a, Must never row); H1 the Ingest reserves the window for Renato: kept with the PO proxy under the standing authorization (default = today's 12 h, additive column), told to Renato at delivery (Open questions); H2 first-message handoff left the customer in silence: it now gets the same handoff message inside an immediate `customer_asked` run (criteria 1-3); H3 those handoffs were missing from the reports: the run row makes them count (criterion 1); H4 bridged runs credited only to the entry flow: `by=end` groups by the final flow (criterion 14a); H5 the WhatsApp Business real-phone check had no owner: told to Renato at delivery and a Backlog `ideia` item (Out of scope)

## Problem

The flow bot (11-bot, AD-032) still carries five behaviours its review left open
(`.specs/features/11-bot/review.md` Notes; Backlog item `botv2`, Renato's queue):

1. A customer whose **first** message already asks for a person ("quero falar com um atendente") gets the bot's greeting and menu: the handoff keywords are only read inside an active run.
2. A run that reaches its message limit exactly while waiting on a menu or a question stays active; the customer answers, the bot ignores the answer and only then hands off, so the customer waits on silence first.
3. `endRunsWhere` (agent switched off or deleted, number unlinked, contact marked "Não usar bot") selects active runs without a lock, then locks each conversation. A run another transaction ended in between is ended again: a second "Resumo do bot" note and a second `bot_end` line.
4. Every inbound one-to-one message is stamped `messages.bot_turn_at`, even on numbers with no bot, which is a write criterion 15 of 11-bot says must not happen.
5. The 12-hour re-entry window after a run (11-bot criterion 40, PO Q13) is fixed for every company: a flow that ended and resolved the conversation at night keeps the bot silent when the customer writes again the next morning.

Besides, a company that runs bots cannot see what they do: how many conversations each flow
served, how many it finished and how many it passed to a person. The data exists
(`bot_runs.started_at`, `ended_at`, `end_reason`, `agent_id`, `agent_name`) but no screen reads it.

When this ships, a first message with a handoff keyword gets the bot's usual "Certo, vou chamar um
atendente." and goes straight to the waiting queue, with no flow step; a run that used its last
message hands off at once; ending runs in bulk never writes a second summary; numbers without a bot
get no bot writes; each flow agent has its own "Voltar a atender depois de" setting (default 12 h,
today's value) with a fixed brake against loops; and **Bots > Relatórios** shows, per flow and
period, the runs, finished, handed off and taken over by a person.

**Engine check (backlog instruction).** Before planning, the engine as 12-bot-resolve (`bot_off`,
`bot_since`, resolve choice), 16-ai-step (`ai` step, bridges, `bot-ai` job, `aiQueued`) and
25-group-bots (`groupOnInbound`, group caps, loop guard) left it was read: none of the five review
notes was fixed by them, and nothing here duplicates them. Reach into groups: criteria 3, 5, 7 and 8
apply to group runs too (shared `applyTurn`, `endRun`, `endRunsWhere`); criterion 9 is already true
in groups (`groupOnInbound` stamps only a message it consumes); criteria 10, 10a and 13 stay
one-to-one (groups keep AD-044's cooldown and caps).

## Must never

| Must never                                                                                                     | Mechanism                                                                                                                                                                                                                                                          | Criterion |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A customer who asked for a person gets a bot greeting, or silence                                              | the 1:1 and group entry rules check the agent's handoff keywords on the triggering message and end the new run `customer_asked` with the handoff message before any flow step (db tests)                                                                           | 1, 2, 3   |
| A shorter window lets two auto-responders loop and flood a customer (WhatsApp ban risk)                        | `reentry_hours` CHECK 1..168, and at most 3 one-to-one runs per conversation per rolling 24 h (db test)                                                                                                                                                            | 10a, 12   |
| The bot stays silent after a customer answers because its limit was already used                               | `applyTurn` ends the run `limit` in the same turn that sends the last allowed message (db test); "Testar" applies the same rule (`capTurn`, shared)                                                                                                                | 5, 6      |
| A run is ended twice (two summaries, two `bot_end` lines)                                                      | `endRun` ends only a row whose `ended_at` is still null (`UPDATE ... WHERE ended_at IS NULL RETURNING`) and writes nothing when no row came back; `endRunsWhere` re-reads the run after locking the conversation (db test that ends a run between select and lock) | 7, 8      |
| A number without a bot gets bot writes                                                                         | `botOnInbound` stamps `bot_turn_at` only when the number has an agent linked or the conversation has an active run (db test)                                                                                                                                       | 9         |
| An existing agent changes behaviour silently after the migration                                               | `bot_agents.reentry_hours` defaults to 12, the value every run uses today (migration test reads an existing row)                                                                                                                                                   | 11        |
| A report shows another company's runs                                                                          | `GET /bot-reports` runs under `withTenant` with the caller's companies, `assertCanManage` on `companyId` (api test with two companies: 404)                                                                                                                        | 17        |
| A report counts a run twice or in the wrong bucket                                                             | one row per run, bucketed by `reportBucket(end_reason)` in `packages/db/src/bot-reports.ts` (unit test for every `BotEndReason`)                                                                                                                                   | 14        |
| A customer gets the handoff message twice (a pending `bot.timeout` or a racing inbound after an entry handoff) | `botOnTimeout` and the entry rule run under the conversation lock and refuse while `bot_hold` is set or a run ended after the trigger (db test: timeout after an entry handoff sends nothing)                                                                      | 2         |
| A report exposes message text or contact data                                                                  | `botReport` selects only counts, agent ids and names (api test asserts the response keys)                                                                                                                                                                          | 14        |
| The report query slows the inbox                                                                               | an index `bot_runs (company_id, started_at)`; at most 366 days per request (db test: 367 days -> 400)                                                                                                                                                              | 15, 16    |

## External behavior

None - everything here reads and writes our own Postgres; nothing is sent to WhatsApp that the
existing send path does not already send. Whether WhatsApp Business greetings end runs is not relied
on: it stays the README real-phone check step 7 (Out of scope).

## Shape

Reuses the run machinery of 11-bot, 12-bot-resolve, 16-ai-step and 25-group-bots (`botOnInbound`,
`groupOnInbound`, `applyTurn`, `endRun`, `endRunsWhere`, `windowOpen`) and the `bot_runs` rows
they already write; no new engine and no new table. Every rule that changes an outcome (the entry
keyword check, the limit end, the single end, the stamp, the window length, the report buckets,
period bounds and counting) lives in `packages/db/src/bot.ts`, `bot-agents.ts` and a new
`bot-reports.ts`, covered by db tests; the screen only shows the numbers.

1. Customer message -> `apps/worker` `processWaInbound` (exists) -> `botOnInbound` (exists) - 1:1: reads number, agent, run first; stamps `bot_turn_at` only with an agent or a run; entry rule refuses a handoff keyword and holds the conversation (`bot_hold`)
2. `groupOnInbound` (exists) - group entry rule refuses a handoff keyword (no hold, AD-044)
3. `applyTurn` (exists) -> `capTurn` (new, pure, in `bot.ts`) - cuts texts past the limit and ends `limit` when the sent count reaches the limit; `finishSim` in `bot-agents.ts` (exists) calls the same helper
4. `endRun` (exists) - guarded update; `endRunsWhere` (exists) - re-reads the active run under the conversation lock, conversations locked in id order
5. `windowOpen` (exists) - run window = the agent's `reentry_hours` (door 1)
6. Agent editor (exists) -> `PATCH /bot-agents/:id` (exists) `reentryHours` -> `updateAgent` (exists) persists `bot_agents.reentry_hours` (door 1)
7. Reports screen `/bots/reports` (new) -> `GET /bot-reports` (new) -> `botReport` in `packages/db/src/bot-reports.ts` (new) reads `bot_runs` through the index (door 2)

```mermaid
flowchart LR
    WA[customer message] -->|1| W[processWaInbound / botOnInbound]
    W -->|2 group| G[groupOnInbound]
    W -->|3 applyTurn + capTurn| R[(bot_runs)]
    W -->|4 endRun, endRunsWhere| R
    W -->|5 windowOpen reentry_hours| A[(bot_agents)]
    E[agent editor] -->|6 PATCH /bot-agents/:id| U[updateAgent] --> A
    P[reports screen /bots/reports] -->|7 GET /bot-reports| API[botReport] --> R
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "handoff keyword" was read only inside a run; now also on the message that would start one (1:1 and groups). "Limit reached" ended a run only when a turn tried to send past it; now also when a turn sends the last allowed message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| stored data | `bot_agents.reentry_hours` added with default 12 (nothing to backfill); new index on `bot_runs`. Old `bot_turn_at` stamps on numbers without a bot stay (harmless, nothing reads them for those numbers).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| readers     | agent editor (criterion 12); reports screen (criteria 18-21); `GET /bot-agents/:id` returns `reentryHours`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| shared code | `endRun` - returns whether it ended the run; callers (`grep -rn "endRun("`): `bot.ts` (every end path, `endRunForHuman`, `endRunForConversationOff`, `endRunsWhere`, `saveGroupBot`), `bot-ai.ts`, `ai-crm.ts`: they ignore the result, unchanged behaviour when the run is active (criterion 7). `endRunsWhere` - callers `bot-agents.ts` (agent off/delete, number unlink), `contacts.ts` ("Não usar bot"): same signature. `applyTurn` limit - callers `botOnInbound`, `groupOnInbound`, `startRun`, `bot-ai.ts` `applyAiTurn`: all get criterion 5 (an AI reply that uses the last message ends the run too). `finishSim` ("Testar") gets the same rule (criterion 6). `windowOpen` - callers `botOnInbound`, `botOnTimeout`: both read the agent's hours. `BotTabs` gains `reports` - callers every Bots tab page. |

```mermaid
erDiagram
    companies ||--o{ bot_agents : "owns"
    bot_agents ||--o{ bot_runs : "started"
    conversations ||--o{ bot_runs : "has"
```

New: `bot_agents.reentry_hours` (integer, not null, default 12, CHECK 1..168) (door 1); index
`bot_runs_company_started_idx (company_id, started_at)` (door 2).

```mermaid
stateDiagram-v2
    [*] --> waiting : customer message
    waiting --> bot_open : entry rule passes (no handoff keyword)
    waiting --> waiting_held : first message has a handoff keyword (run starts and ends customer_asked at once)
    bot_open --> waiting_held : handoff, customer asked, limit (now also at the last message), idle
    bot_open --> resolved : flow end with resolve
    waiting_held --> resolved : attendant resolves (bot_hold cleared)
```

## Surface

| Route                   | In                                                                                                           | Out                                                                                                                                                                                                                          | Status                                                                                                                                  | Who                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `PATCH /bot-agents/:id` | adds `reentryHours` (integer 1..168)                                                                         | `{id}`                                                                                                                                                                                                                       | 200; 422 `invalid_reentry`; 403/404 as today                                                                                            | company admins and agency masters (unchanged)                         |
| `GET /bot-agents/:id`   | -                                                                                                            | adds `reentryHours`                                                                                                                                                                                                          | 200; 403, 404 as today                                                                                                                  | as today                                                              |
| `GET /bot-reports`      | `companyId` (uuid), `from`, `to` (`YYYY-MM-DD`, company time zone, inclusive), `by` (`start` default, `end`) | `{company:{id,name,timezone}, from, to, totals: Row, agents: Row[]}`; `Row = {agentId (null when deleted), name, deleted, runs, finished, handedOff, failed, human, stopped, active, reasons: Record<BotEndReason, number>}` | 200; `400` `invalid_request` (bad date, `from > to`, more than 366 days); 401; 403 member without manage right; 404 company not visible | company admins and agency masters (`canManageTeam`, as the Bots page) |

## Landing

| One-way door                 | Literal shape                                                                                                                                                                                                                                                                                               | Alternative rejected                                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Per-agent re-entry window | `ALTER TABLE bot_agents ADD COLUMN reentry_hours integer NOT NULL DEFAULT 12 CHECK (reentry_hours BETWEEN 1 AND 168)`; API field `reentryHours`; the 2-hour human window stays fixed                                                                                                                        | one company-wide setting (a company with two flows, sales and support, wants different windows); minutes (no use under one hour, and a wider range invites mistakes) |
| 2. Report index              | `CREATE INDEX bot_runs_company_started_idx ON bot_runs (company_id, started_at)`                                                                                                                                                                                                                            | a daily rollup table (a second source of truth that drifts on a missed job; the volume is small: one row per conversation run)                                       |
| 3. Report buckets            | `reportBucket`: `end` -> finished; `handoff`, `customer_asked` -> handed off; `limit`, `invalid_answer`, `loop`, `idle`, `ai_error`, `ai_budget` -> failed (handed off by a fallback); `human` -> human took over; `agent_off`, `conversation_off`, `flow_changed` -> stopped; `ended_at IS NULL` -> active | free-form per-reason columns only (unreadable at a glance; the per-reason counts are still returned and shown in the detail)                                         |

- Nothing else in this change is hard to reverse

## Side effects

| Item               | Applies?                                                                                 | Where                                           |
| ------------------ | ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Audit sentence     | yes: `bot_agent.update` detail gains field `reentryHours`                                | criterion 12; `audit-sentences.test.ts`         |
| Tenant isolation   | no new table; new column on an RLS table                                                 | migration test                                  |
| Access             | new route `GET /bot-reports`                                                             | criterion 17, api tests                         |
| Error texts        | `invalid_reentry`                                                                        | `botErrorText`                                  |
| Queue or job       | no                                                                                       | -                                               |
| Realtime           | no: reports load on open and on "Atualizar"                                              | criterion 20                                    |
| Migration          | yes, additive (column with default, index)                                               | door 1, 2                                       |
| Screen or control  | reports tab, editor field                                                                | criteria 12, 18-21; e2e at 1280x800 and 390x844 |
| Copy               | Portuguese labels                                                                        | criteria 12, 18-21                              |
| WhatsApp behaviour | yes: fewer bot messages (first-message keyword, limit end)                               | README real-phone check step 7 note             |
| Contact data       | no new store                                                                             | -                                               |
| Logs               | no new log line                                                                          | -                                               |
| Paid service       | no                                                                                       | -                                               |
| Deploy             | merge to main                                                                            | the `main` CI run                               |
| Docs               | README Bots section, `packages/db/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md` | Docs check                                      |
| Decisions          | AD-050                                                                                   | `.specs/STATE.md`, `docs/decisions.md`          |

## Criteria

### S1: the review fixes in the engine (P1)

A first message asking for a person, a run at its limit, bulk endings and numbers without a bot
behave as the problem says they should.

**Acceptance Criteria**

1. WHEN a one-to-one message that passes the entry rule contains one of the agent's handoff keywords (`wantsHuman`) THEN the system SHALL run no flow step: it SHALL record a run that starts and ends `customer_asked` in the same transaction, send only `CUSTOMER_ASKED_TEXT` ("Certo, vou chamar um atendente."), write the summary note, and leave the conversation waiting, no owner, `bot_hold = true`
   - "quero falar com um atendente" (default keywords) -> one bot message, run ended `customer_asked`, held; "oi" -> the flow starts; "Atendente!" (case and punctuation) -> as the first example
2. WHEN `bot.timeout` fires for an agent in `after_minutes` and the newest customer message (the turn's input) contains a handoff keyword THEN the system SHALL end the run as criterion 1 does instead of starting the flow
   - trigger "oi", then "quero um atendente" before the timeout -> one bot message, ended `customer_asked`
3. WHEN a group message that passes the group entry rule also contains one of the group agent's handoff keywords THEN the system SHALL do as criterion 1, the one message quoting the caller, and the group end rules of AD-044 apply (`customer_asked` holds)
4. WHILE a run is active THEN a handoff keyword SHALL still end it `customer_asked` as today (11-bot criterion 24, unchanged)
5. WHEN a turn (start, answer, or AI reply) leaves `messages_sent` equal to the agent's `max_messages` and the run would otherwise go on THEN the system SHALL end the run `limit` in the same transaction, with the summary note and the conversation waiting and held
   - limit 3: start sends 1, answer sends 2 (now 3) -> ended `limit` at once; limit 3 with 2 sent and a turn of 1 that ends the flow `end` -> ended `end`, not `limit`
6. WHEN "Testar" reaches the limit in the same way THEN the simulation SHALL answer `ended: {reason: 'limit'}` on that turn
7. IF `endRun` is called for a run that is already ended THEN the system SHALL write no summary note, no `bot_end` event and no conversation change, and SHALL return `false`
8. WHEN `endRunsWhere` selects a run that another transaction ends before the conversation lock is taken THEN the conversation SHALL hold exactly one "Resumo do bot" note and one `bot_end` event for that run
   - db test: a second transaction ends the run while the first waits on the lock
9. WHEN a one-to-one customer message arrives on a number with no agent linked and the conversation has no active run THEN the system SHALL not write `messages.bot_turn_at`
   - number with agent -> stamped; number without agent but an active run (agent unlinked meanwhile) -> stamped and the run ends `agent_off` as today

### S2: per-agent re-entry window (P1)

**Acceptance Criteria**

10. WHEN a run of the conversation ended less than the agent's `reentry_hours` ago (counted after `bot_since`, 12-bot-resolve) THEN the entry rule SHALL start no run
    - 3 h setting: ended 2 h 59 min ago -> no run; 3 h 1 min ago -> run; 1 h setting: ended 61 min ago -> run

10a. IF the conversation already had 3 runs started in the last 24 hours (counted after `bot_since`) THEN the one-to-one entry rule SHALL start no run, whatever `reentry_hours` says (the loop brake of 11-bot break C1) - 1 h setting, another auto-responder replying to an `end` notice every hour -> at most 3 notices a day; an attendant's "Sim" at resolve (`bot_since`) opens a new count
11. The system SHALL give every existing and new agent `reentry_hours = 12`
12. WHEN an admin sets "Voltar a atender depois de" (hours, 1 to 168) in the agent editor and saves THEN the api SHALL store it, audit `bot_agent.update` with field `reentryHours`, and the editor SHALL show "Salvo." only after the api answered OK; IF the value is outside 1..168 or not a whole number THEN the api SHALL answer 422 `invalid_reentry` and the editor SHALL show the error text and keep the field
13. The window SHALL not apply to group runs (25-group-bots, unchanged)

### S3: bot reports (P1)

**Acceptance Criteria**

14. The report SHALL count every `bot_runs` row of the company whose `started_at` falls in the period (from 00:00 of `from` to 24:00 of `to`, in the company's time zone), one row per run, grouped by `agent_id` (a deleted agent's runs grouped by `agent_name` with `deleted: true`), each run in exactly one bucket of door 3, plus the count per end reason
    - a run started 23:30 on `to` (company time) counts; one started 00:10 the day after does not; with `by=start` a bridged run counts under the agent that started it

14a. WHEN the request has `by=end` THEN the report SHALL group each run by the flow it ended in (`state.flowId`, else `agent_id`), named from `bot_agents` (a deleted flow named "Fluxo excluído", `deleted: true`); the default is `by=start` - "Triagem" bridges into "Vendas", which ends `end` -> `by=start`: Triagem 1 finished; `by=end`: Vendas 1 finished, Triagem absent
15. IF `from` or `to` is not a `YYYY-MM-DD` date, `from > to`, or the period is longer than 366 days THEN `GET /bot-reports` SHALL answer 400 `invalid_request`
16. The report SHALL order agents by runs, most first, then name; totals SHALL equal the sum of the rows
17. IF the caller may not manage the company (attendant) THEN the api SHALL answer 403 `forbidden`; IF the company is not visible THEN 404 `not_found`; without a session 401
18. WHEN an admin opens **Bots > Relatórios** THEN the page SHALL show, for the last 7 days by default, a totals line and one row per flow agent with: Execuções, Concluídas, Transferidas, Sem resposta ou erro (failed), Atendente assumiu, Interrompidas, Em andamento, and the share finished ("% concluídas")
19. WHEN the admin picks "7 dias", "30 dias", "90 dias" or a custom "De"/"Até", "Agrupar por" ("Fluxo de entrada" / "Fluxo final") and the company (when they manage more than one) THEN the page SHALL reload the report for that period; a custom period the api refuses SHALL show the error text and keep the last report
20. WHEN the admin opens a row's detail THEN the page SHALL list its counts per end reason with the words of `END_REASON_TEXT`; WHEN they press "Atualizar" THEN the page SHALL reload
21. WHEN there are no runs in the period THEN the page SHALL say "Nenhuma execução de bot neste período."; while loading it SHALL show a loading state; on an api error an error line; the table SHALL scroll sideways inside its card at 390 px while the agent name stays visible

## Out of scope

| Excluded                                             | Why                                                                                                                                                                                                                                          |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ignoring WhatsApp Business greeting or away messages | Backlog note: only if the real-phone check shows they end runs; web.whatsapp.com is blocked in the sandbox, so the check is Renato's (README step 7). The thread tells Renato at delivery and adds a Backlog `ideia` item so it has an owner |
| Per-AI-agent or per-route report, charts, CSV export | flow agents are the "fluxo ou agente" of the request (`bot_runs` rows); AI agents act inside a flow's step and their routes are `bot_route` events, a different data source; later backlog idea                                              |
| Configurable 2-hour human window                     | the review note is about the run window only                                                                                                                                                                                                 |
| Stamping cleanup of old `bot_turn_at` rows           | harmless; no reader uses them for numbers without a bot                                                                                                                                                                                      |
| Group-specific report columns                        | group runs count under their flow like any run                                                                                                                                                                                               |

## Assumptions

| Assumption                              | Chosen default                                                                                                                                            | Rationale                                                                                                                                       | Confirmed? |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Q1 First message with a handoff keyword | no flow step; a run that ends `customer_asked` at once with the usual "Certo, vou chamar um atendente." message, summary, hold                            | the customer asked for a person and gets the same answer as inside a run; the run row makes it count as a handoff in the reports (break H2, H3) | y          |
| Q2 Same check in groups                 | yes, the same immediate `customer_asked` run, quoting the caller                                                                                          | AD-044 already treats `customer_asked` as a hold reason                                                                                         | y          |
| Q3 Limit reached at the last message    | end `limit` at once, no extra text                                                                                                                        | the summary note tells the attendant; one more bot text would exceed the limit                                                                  | y          |
| Q4 Re-entry window                      | per agent, hours 1..168, default 12 (today's value, so nothing changes until an admin changes it), plus a fixed brake of 3 runs per conversation per 24 h | review note Q13; a resolved-at-night flow wants a shorter window; the floor and the brake keep 11-bot's anti-loop (break C1)                    | y          |
| Q5 Reports in this feature              | yes, as S3 (one route, one screen)                                                                                                                        | small enough; Ingest allowed a split only if heavy                                                                                              | y          |
| Q6 Report period, time zone, grouping   | company time zone, presets 7/30/90 days and custom up to 366 days; group by entry flow (default) or final flow                                            | companies already store `timezone`; bridges make both views useful (break H4)                                                                   | y          |
| Q7 Who sees reports                     | the same people as the Bots page (`canManageTeam`)                                                                                                        | same audience as the flows                                                                                                                      | y          |

**Open questions:** none - Q1-Q7 answered by the product-owner proxy (Answers). Q4 is the one the Ingest note reserves for Renato ("decisão do Renato no spec"): the proxy decides it under the standing authorization because the default keeps today's behaviour and the column is additive; Renato is told at delivery and changes it per agent in the editor.

## Answers

- Q1 First-message handoff: "Accept. A customer who asks for a person should get the same answer they would get inside a run, never silence. The run row also makes the handoff show up in the reports." - criteria 1, 2
- Q2 Groups: "Accept. Groups use the same rule and quote the caller. AD-044 already treats `customer_asked` as a hold reason, and the backlog item asks that the fixes also cover groups." - criterion 3
- Q3 Limit at the last message: "Accept. End the run `limit` at once with no extra text. Another bot message would go over the limit, and the summary note already tells the attendant." - criteria 5, 6
- Q4 Re-entry window: "Accept. Per agent, 1..168 hours, default 12, plus the fixed brake of 3 runs per conversation per 24 h. I decide this under the standing authorization because it is not a one-way door: the column is additive, and the default keeps today's behaviour; with a 12 h window and counting after `bot_since`, the brake cannot block anything that is allowed today. Renato must be told at delivery, since the Ingest note named this as his decision." - criteria 10, 10a, 11, 12; AD-050
- Q5 Reports here: "Accept. Keep the reports in this feature: one route, one screen, no new table and no rollup. If S3 grows during the build (charts, export, AI-agent views), split it out after "Novo layout das telas" as the Ingest note allows. Do not let it delay S1." - criteria 14-21
- Q6 Period: "Accept. Company time zone, presets of 7/30/90 days, custom periods up to 366 days, and grouping by entry flow or final flow. Bridged flows make both views useful. If a company has no time zone, use America/Sao_Paulo (the product's default market)." - criteria 14, 14a, 15, 19 (`companies.timezone` is NOT NULL with that default)
- Q7 Audience: "Accept. Same audience as the Bots page (`canManageTeam`), the people who build the flows." - criterion 17
- Must never: "A double handoff message ... must never send that message, or any bot message, a second time ... Message content in reports ... only counts per agent or flow." - Must never rows, criteria 2, 14

## Differences from the source

None - no capture binds; the screens follow the Glass UI and `.specs/ui-guidelines.md`.

## Sources

- Backlog item `botv2` ("Ajuste em Bot por fluxo: relatórios e pendências do review"), Ingest note 2026-12-21 - binding - scope and order
- `.specs/features/11-bot/review.md` Notes - binding - the five behaviours
- `docs/decisions.md` AD-032, AD-033, AD-036, AD-044 - binding - existing run rules
