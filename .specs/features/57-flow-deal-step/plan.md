# Flow step "create deal"

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with conditions", 7 conditions, all written into the criteria and Answers below (Approved by proxy under Renato's standing authorization of 2026-12-20). The changes from the break-the-plan round were made after this approval and the proxy did not review them.
**Settled mid-build:** the event note codes are `title`, `value`, `stage`, `ai_empty`, `ai_limit`, `message_limit`, `missing_agent` or the AI error code; a fill keeps the usual 4 s wait after a customer message (it joins split messages) and starts at once after a planned message; `Testar` does not apply the per-run cap or the equal-title rule; a fill job killed as stalled more than BullMQ allows is not re-queued by its id: the idle timer ends that run
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 a customer message during a fill ended the run as `flow_changed` (criterion 7a); H2 a retried inbound job never re-queued a lost fill (7b); H3 the deal was dropped from the run's actions by the older state (10); H4 a flow saved in the minutes between the api's and the worker's deploy is unreadable to the old worker: accepted, as for the `ai` and `http` steps, because it needs an admin to save the new block in that window and ends with the deploy; 7 medium: savepoint per deal and `clip` (8a), lock order with the panel's create (10a), a run stranded by an expired message (7b), group marker (11), AI chain kept across the step (7), Testar state and failure (13), silent switches (Shape 9)
**Review:** fresh reviewer sub-agent - 0 high, 1 medium, 5 low (`review.md`)
**Fix pass:** all six fixed, with tests; the test gaps left are in `review.md`
**Side effects check:** all rows of `docs/side-effects.md` walked against the diff - applied: audit (`deal.create` with the bot as actor, sentence exists), tenant and access (stages and agents checked against the company on save and at run time; `GET /companies/:id/stages` tested for another company), error texts (`invalid_deal_step`, `missing_stage`), queue (no new one; `bot.ai` named in architecture), realtime (`deal` after the commit), screens (block, panel, Testar, history line; e2e at both sizes), logs (codes only), docs. Not applicable: migration, env, WhatsApp behaviour, media, shortcuts
**Docs check:** re-read and updated docs/user-guide.md, docs/architecture.md, docs/decisions.md, .specs/STATE.md and the `AGENTS.md` of bot-engine, db and worker; those of api and web still true

## Problem

A flow qualifies a lead, but the deal still has to be typed by a person: the canvas shows the
"Deal" block as "coming soon" (49-flow-canvas), and only an AI agent with the create-deal tool can
open one. Renato queued it (backlog `passo-criar-negocio`): a step that creates a deal in the
funnel stage chosen, with title and optional value, each field fixed, taken from the flow's
variables and data received (HTTP answer, webhook), or filled by the AI from the conversation.

When this ships, an admin drops the block, picks a stage and a title, and each customer who
reaches it appears in Sales, linked to their contact and conversation.

## Must never

| Must never                                            | Mechanism                                                                                                                                  | Criterion |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| The deal exists before the turn's message is sent     | it is an engine `Effect`, so AD-072's pending turn holds it; a cancelled or re-evaluated reply drops it                                    | 9         |
| A retry or a circle creates the deal twice            | created in the transaction that moves the run; same open title for the contact refused; 3 deals per run, counted together with the AI tool | 10        |
| A failure of the AI or a bad value stops the customer | the step always goes on by its one output; the deal is created with what is known, and the history line says what was left out             | 7, 8      |
| A step crosses companies                              | stage and agent are read with the run's company, at save and at run time                                                                   | 4, 6      |
| A circle of steps burns the AI budget                 | at most 3 AI fills per run (`state.dealFills`), inside AD-036's 60 calls per run and the monthly budget                                    | 7         |
| Customer text steers the AI beyond the fields         | the conversation goes as one quoted transcript; the only tool returns title, value and stage; nothing it writes reaches the customer       | 7         |
| A group run writes the CRM                            | the step is passed over in groups (AD-044), with no AI call                                                                                | 11        |

## Shape

Reuse: `Effect` + `applyEffects` + `commitPending` (AD-072), the `bot-ai` queue, slots, budget and
usage rows (AD-036), `runToolLoop`, `ensurePipeline`/`lockStage`/`topPosition` (AD-029, AD-064).

1. `packages/bot-engine/src/deal.ts` (new, pure): step rules, `parseMoney`, `dealEffect` (fields to
   an effect: fixed, variable or filled), the fill prompt, its tool and the reading of its answer
2. `run.ts`: the `deal` step pushes a `createDeal` effect and goes on; with an AI field it stops at
   the step with `awaitAi`, and `dealTurn` goes on after the fill
3. `packages/db/src/bot-deal.ts` (new): `insertBotDeal`, the one insert shared with the AI tool
   (`ai-crm.ts`), and `applyDeals` for the effects of a turn, with a `bot_deal` history event
4. `bot-ai.ts` (db): `prepareAiTurn` on a `deal` step answers `fill`; `applyDealFill` applies it
   under the usual lock and re-checks. No new queue: the `bot.ai` job reads the step it finds
5. `apps/worker/src/bot-ai.ts`: a `fill` runs the loop with one final tool; `deliverBot` publishes
   realtime kind `deal`
6. "Testar": `simulate-ai` serves the fill too; `SimResult.deals` lists what would be created
7. api `GET /companies/:id/stages`; web: palette, block, side panel, tester line, history line
8. Builder: stages with aliases, the step in its rules, `STEP_KEYS`, preview
9. Branches the compiler does not flag: web `unreachableSteps`, `removeStep`, `cleanFlow` (drops an unused `agentId`), canvas `setOutput`; db `flowRefProblems`, `flowsUsingAiAgent`, builder references; engine builder `usedByFocus`, `stepForModel`, `edgesOf`, preview names

| One-way door | Literal shape                                                                                                                                                                                                                                     | Alternative rejected                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1. Step      | `{type:'deal', title: Fill, value?: Fill, stage?: {from:'stage', id} \| Fill, agentId?, next?}`, `Fill = {from:'text', text} \| {from:'ai', about?}`; flow version stays 2 (the version the HTTP step shares; additive, old flows read unchanged) | a "worked / failed" pair of outputs: a CRM slip would then decide what the customer gets |
| 2. History   | event `bot_deal {agentName, dealId?, title, stage?, valueCents?, skipped?, notes?: string[]}`                                                                                                                                                     | internal note: louder than the fact deserves                                             |

The funnel is implied by the stage; the multi-funnel backlog item adds the picker. No migration.

## Criteria

### S1: the step (P1)

1. The canvas palette and "add step" SHALL offer "Negócio"; the block SHALL show title and stage and have one output, optional like a message's
2. The panel SHALL have: title, value (optional) and stage, each with "Como preencher": written text (variables `{{nome}}`, run variables and CRM fields work) or "IA preenche pela conversa" with an optional hint; the stage also as a pick from the funnel, default the first stage; the AI agent picker SHALL appear only while a field uses the AI
3. `checkFlow` SHALL refuse a deal step with a blank written title, a text over 500 or a hint over 200 characters (`invalid_deal_step`), or an AI field without an agent (`missing_agent`)
4. A save SHALL refuse a stage (`missing_stage`) or AI agent (`missing_agent`) that is not the company's; an AI agent used only by a deal step SHALL count as in use when someone deletes it
5. WHEN a run reaches the step with no AI field THEN the deal SHALL be created with the title cut at 120 characters, open, no owner, on top of its stage, linked to the contact, conversation and run, audited `deal.create` as "Bot <flow>", and the flow SHALL go on in the same turn; the board and the contact's deals SHALL refresh live
6. A stage by text or AI SHALL match a stage name ignoring case and accents; an unknown name, or a stage deleted since, SHALL use the first stage with a note in the history
7. WHEN a field uses the AI THEN one model turn (agent's connection and model, budget counted, up to 30 messages plus the run's variables) SHALL fill only the AI fields, told the contact's open deal titles so the same purchase keeps its title; a customer message meanwhile is stored and moves nothing, except a handoff word; IF the agent, key, budget, call limit or model fails, or no field comes back THEN the deal SHALL still be created with the rest and the note says why
   7a. A customer message during a fill SHALL not end or move the run (1:1, webhook runs marked `missed`, Testar); IF a person took over, the run ended or the turn changed while the model worked THEN nothing is created
   7b. A fill whose job was lost, or that failed on its last attempt, SHALL still take the run on: the last attempt applies the fallback, a retried inbound job re-queues the fill, and a customer message re-queues one that nothing owes any more
8. A blank title SHALL become "Negócio de <name>" (or "Novo negócio"); a value SHALL be read as reais (`349,90`, `349.9`, `R$ 1.234,56`, `1.234`); an unreadable or out-of-range value leaves the deal without value, with a note
   8a. Titles SHALL lose control characters and line breaks before the cut; one money parser serves the step and the AI tool; a deal that cannot be stored SHALL leave the turn and its message untouched, with a "not created" line
9. With "Simular atendente" the deal SHALL be created when the turn's last message is sent, and never when that reply is cancelled or expired, or re-evaluated (only when an AI chat reply led to the step: a turn after a fill is a flow turn); an AI fill after a planned message SHALL start only after it is sent
10. IF the contact has an open deal with the same title, or the run already created 3 THEN none is created and the history says so; the created deal SHALL be listed among the run's actions the AI reads later
    10a. The panel's create SHALL lock conversation and contact before the stage, the order the bot uses
11. In a group run the step SHALL be passed over with no deal, event or AI call
12. The conversation SHALL show one history line per step: created (title, stage, value) or not created and why

### S2: Testar, builder, docs (P1)

13. "Testar" SHALL create nothing and show "Criaria o negócio ..." with title, stage and value, using the real model for AI fields; the lit path passes through the block
14. The builder SHALL propose the step with stages by alias, refuse unknown stages and agents, show every field in the preview and count the step's agent among those the flow uses
15. The user guide, architecture, decisions, STATE and `AGENTS.md` files SHALL describe the step

## Side effects

| Item             | Applies? | Where                                                                |
| ---------------- | -------- | -------------------------------------------------------------------- |
| Audit sentence   | existing | `deal.create` already has its sentence                               |
| Tenant isolation | yes      | criteria 4, 6                                                        |
| Access           | yes      | new route: 401, 404 for another company                              |
| Error texts      | yes      | `invalid_deal_step`, `missing_stage` in `PROBLEM_TEXT`               |
| Queue or job     | yes      | no new job; `bot.ai` also serves a fill, architecture says so        |
| Realtime         | yes      | criterion 5, kind `deal` published after the commit                  |
| Screen, copy     | yes      | criteria 1, 2, 12, 13; desktop and phone                             |
| Logs             | yes      | codes only                                                           |
| Contact data     | yes      | title in the event payload: goes with the conversation (`lgpd` item) |
| Docs, decisions  | yes      | criterion 15, a new AD                                               |

## Answers (product-owner proxy)

1. One output, no error output: a CRM slip must not change what the customer receives.
2. AI failure still creates the deal, with the written fields and the fallback title.
3. Same open title: skip, never update (a person may have edited it); the history names it.
4. No owner, as the AI tool; owner rules come with a later item.
5. The panel and the user guide say that the deal is created after the message is sent, that groups skip the step and that an equal open title is not repeated (kept general, per the UI copy rule).
