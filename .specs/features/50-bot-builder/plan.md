# Bot builder: describe the bot, review the changes, apply

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with the 12 conditions below" (Approved by proxy under Renato's standing authorization of 2026-12-20). The conditions are written into the criteria; the changes from the break-the-plan round came after this approval and the proxy did not review them.
**Settled mid-build:** the builder's 30% share of the monthly budget, 200,000 tokens and 300 s per turn (criterion 4) - the feature thread's own choice, not reviewed by the proxy
**Break the plan:** round 1 - critical: 2 - high: 6 - C1 a bridge from an active bot makes a new "inactive" bot live, and a shared AI agent changes live bots (criterion 11: live by reachability); C2 the builder could use up the budget the live bots run on (criterion 4); H1 undo under open runs and groups (criterion 23); H2 the router agent had no criterion and new flows began from the static-menu starter (criteria 6, 8); H3 tags and fields of flow steps were not checked (criterion 18); H4 undo against things deleted since (criteria 21, 23); H5 full lists would drop hidden picks (criterion 7); H6 60 s per call (criterion 4, `continua` in criterion 7)
**Side effects check:** done: audit sentences, access, tenant isolation (RLS), error texts and the add-only migration are in place; turns run in the api process, so no queue, env or realtime change
**Docs check:** done: AD-065 in STATE.md and docs/decisions.md, architecture, user guide, AGENTS files; `pnpm docs:check`

## Problem

Building a bot takes a person who knows every piece: the flow steps, routes, bridges, the AI agent's
instructions, tools, skills, MCP tools, and the order in which they reference each other (an AI
agent must exist before a "AI chat" step can name it). An agency admin with a clear idea ("a
sales bot for the candle shop that answers prices, hands exchanges to support and calls a person
above R$ 500") spends an hour on five screens or never finishes. Small changes ("a more formal
tone") mean rewriting every text by hand. Renato approved the prototype on 2026-12-21 18:18 UTC
("That is exactly what I need!" (translated)); no usage numbers were given.

When this ships, an admin presses "✦ Use the builder" on the flows list, on a flow or on an AI
agent, says what they want, answers the builder's questions with buttons, reads "Preview of the changes", sees the new blocks on the canvas, and presses "Apply". Nothing is stored before that.

## Must never

| Must never                                                                                                | Mechanism                                                                                                                                                                                            | Criterion |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Something changes before the person presses "Apply"                                                       | the message route only reads; the trial of a proposal runs in a savepoint that is always rolled back; one route writes                                                                               | 9, 16     |
| The builder switches a bot on, links a number, creates a connection, key, tag, field, skill or MCP server | a proposal's types have no such field; strict parse refuses an extra one; a new bot is inserted inactive                                                                                             | 8, 17     |
| It uses something the account does not have                                                               | every reference is resolved against the company's catalog; the trial apply runs the same rules as the editors                                                                                        | 7, 9      |
| It touches or reveals another company's data                                                              | routes require admin of the company; the catalog and apply run under `withTenant` and filter by the company                                                                                          | 2, 18     |
| A colleague's newer edit is overwritten, by applying or by undoing                                        | each changed item carries the `updatedAt` it was read at, compared under the row lock; a mismatch refuses everything                                                                                 | 19, 23    |
| Half a proposal is stored                                                                                 | one transaction for the whole apply, and for the undo                                                                                                                                                | 16, 19    |
| Text inside the account (a skill, a document title, an MCP description) commands the builder unseen       | the prompt marks the catalog as data, and the preview lists every changed field, tool, text and step before "Apply"                                                                                  | 6, 11     |
| Spend without end, or the live bots left without budget                                                   | the builder stops at 30% of the connection's monthly budget per company, checked before every model call; 10 messages a minute, 2 turns in flight, 10 model calls, 200,000 tokens and 300 s per turn | 4         |
| An existing flow or AI agent is deleted                                                                   | a proposal has no delete; `descartar` only drops a draft item; the only deletion is the undo of what the same apply created                                                                          | 7, 23     |
| The builder sends a WhatsApp message or runs a CRM, MCP or web tool                                       | its only tools are `ver_item`, `perguntar`, `propor`                                                                                                                                                 | 6         |
| Contacts, conversations, keys, headers or MCP URLs reach the model                                        | the catalog never selects them; asserted on the request the fake provider got                                                                                                                        | 6         |
| Something goes live without the person knowing                                                            | "live" is computed by reachability from active bots, over the stored and the proposed flows                                                                                                          | 11        |
| Keys, prompts or bot texts in logs                                                                        | logs carry ids and codes only                                                                                                                                                                        | 5         |

## External behavior

| Behavior relied on                                                                                      | Verified by | Evidence                                                                                                |
| ------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------- |
| An OpenAI-compatible model calls tools with JSON arguments, sometimes invalid or cut by the token limit | test        | `packages/ai/test/loop.test.ts`; a bad call gets an error text back and the model retries (criterion 9) |
| Some models answer with plain text instead of a tool                                                    | test        | handled as the builder's reply (criterion 5)                                                            |
| A turn can take longer than a proxy keeps one request open                                              | test        | the turn runs apart from the request and is polled (door 2)                                             |

## Shape

Reuses `runToolLoop`, `useConnection`, `assertWithinBudget`, `recordUsage`, `takeSlot`,
`createAgent`/`updateAgent`, `createAiAgent`/`updateAiAgent`, `FlowCanvas` with its `proposal`
input, and `SidePanel`. The rules run in `packages/bot-engine/src/builder.ts` (pure: prompt, tools,
reading a proposal, differences) and `packages/db/src/builder.ts` (catalog, trial, apply, undo);
the panel's rules in `apps/web/lib/builder.ts`.

1. panel -> `POST /bot-builder/messages` (new) - access, limits, budget; stores a running turn in Redis and answers 202 with its id
2. `packages/db/src/builder.ts` (new) - loads the company's catalog, drops draft items whose base changed
3. `runToolLoop` (exists) - system prompt with catalog, page, full text of the item in focus and the draft; tools `ver_item`, `perguntar`, `propor`
4. `packages/bot-engine/src/builder.ts` (new) - merges a `propor` call into the draft, resolving aliases (F1, A1, T1, S1, M1, C1, `novo:<nick>`) to ids
5. `packages/db/src/builder.ts` - trial apply in a savepoint, rolled back; an error goes back to the model as text
6. `GET /bot-builder/turns/:id` (new) - the panel polls: reply, choices, proposal with its differences
7. `POST /bot-builder/apply` (new) - re-checks everything and stores it in one transaction, with the undo snapshot (door 1)
8. `POST /bot-builder/applies/:id/undo` (new)

```mermaid
sequenceDiagram
    participant P as Panel
    participant A as apps/api
    participant M as Model
    participant D as packages/db/src/builder.ts
    P->>A: 1. POST /bot-builder/messages
    A-->>P: 202 turn id
    A->>D: 2. catalog
    A->>M: 3. runToolLoop: prompt, tools
    M-->>A: 4. propor
    A->>D: 5. trial (rolled back)
    P->>A: 6. GET /bot-builder/turns/:id
    P->>A: 7. POST /bot-builder/apply
    A->>D: one transaction + snapshot
    P->>A: 8. POST /bot-builder/applies/:id/undo
```

**Changes underneath**

| Front       | What changes                                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                  |
| stored data | new table; `ai_usage.source` gains `builder` (constraint replaced, old rows valid)                                                                    |
| readers     | usage report sums every source already; audit log gets two sentences                                                                                  |
| shared code | `createAgent`, `createAiAgent` take an optional `id` - callers: `bot-routes.ts`, `ai-routes.ts` pass none; `FlowCanvas` used read-only by the preview |

```mermaid
erDiagram
    companies ||--o{ bot_builder_applies : "applied"
    bot_builder_applies }o--o{ bot_agents : "snapshot of"
    bot_builder_applies }o--o{ ai_agents : "snapshot of"
```

New: `bot_builder_applies`.

```mermaid
stateDiagram-v2
    [*] --> Draft : a proposal passes the trial
    Draft --> Draft : another message
    Draft --> Applied : Apply
    Draft --> [*] : Discard
    Applied --> Undone : Undo, nothing changed since
```

## Surface

| Route                                | In                                             | Out                                                                   | Status                       | Who                                             |
| ------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------- |
| `GET /bot-builder?companyId=`        | company                                        | `{models: [{connectionId, connection, model}], suggested, lastApply}` | 200, 403, 404                | company admin or master; agents 403, others 404 |
| `POST /bot-builder/messages`         | `{companyId, focus?, model, messages, draft?}` | `{turnId}`                                                            | 202, 400, 403, 404, 409, 429 | same                                            |
| `GET /bot-builder/turns/:id`         | -                                              | `{status: 'running'}` or `{status: 'done', result}`                   | 200, 404                     | the person who started it                       |
| `POST /bot-builder/apply`            | `{companyId, draft}`                           | `{applyId, items}`                                                    | 200, 400, 403, 404, 409, 422 | same as messages                                |
| `POST /bot-builder/applies/:id/undo` | -                                              | `{items}`                                                             | 200, 403, 404, 409           | same                                            |

## Landing

| One-way door        | Literal shape                                                                                                                                                                                                                                                                    | Alternative rejected                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Undo snapshot    | `bot_builder_applies(id, agency_id, company_id, user_id, summary text, items jsonb, created_at, undone_at)`, forced RLS; `items = [{kind: 'flow' or 'agent', id, name, created, after: <updatedAt ISO>, before: <patch or null>}]`; the newest 20 per company are kept           | version history of every bot: larger than what was approved; undo in the browser: lost on reload                                               |
| 2. A turn is polled | Redis `builder:turn:<uuid>`: `{userId, companyId, status, result?}`; while running it lives 30 s and is renewed every 10 s; done, 15 min                                                                                                                                         | one long request: a proxy may cut it; a worker queue: the same feature with a new queue and a second place holding the AI client for the panel |
| 3. The draft        | `{v: 1, items: [{kind, alias, id, isNew, base, patch}], summary, missing: string[]}` held by the browser and sent back; ids of new items are drawn by the server when first proposed, so flows can name agents that do not exist yet and a repeated "Apply" stores nothing twice | drafts in the database: nothing needs them after the tab closes                                                                                |
| 4. Usage source     | `ai_usage.source = 'builder'`                                                                                                                                                                                                                                                    | reusing `test`: the usage of the builder could never be told apart                                                                             |

- Nothing else in this change is hard to reverse

## Criteria

### S1: ask and get a proposal (P1)

**Acceptance Criteria**

1. WHEN a company admin or master opens Bots › Flows, a flow or an AI agent THEN the page SHALL show "✦ Use the builder"; pressing it SHALL open the side panel "Builder" with a greeting suited to the page, a message box and "Send"; people who cannot manage SHALL not see the button
2. IF the caller is an agent of the company THEN every builder route SHALL answer 403, and 404 for a company they cannot see
3. The panel SHALL use a model the agency already has: candidates are the (connection, model) pairs of the company's AI agents and each connection's default model; suggested = the pair of the AI agent on screen, else the pair most used by the company's agents, else the first connection by name with a default model; with two or more a select "Model" SHALL let the person switch; with none the panel SHALL say the no-model text of Q7 in Answers, and sending SHALL be disabled; a pair that is not a candidate SHALL answer 400 `invalid_model`
4. Limits: over 10 messages a minute per company 429 `builder_rate_limited`; a third turn in flight 429 `builder_busy`; the connection's monthly budget reached 429 `budget_exhausted`; the builder's own tokens of the month at 30% of that budget 429 `builder_budget`, both also checked before every model call; a turn stops after 10 model calls, 12 tool calls, 200,000 tokens or 300 s with "The request is too big to do at once. Try splitting it into parts."; a model call may take 150 s and 8,000 output tokens; each model call SHALL write one `ai_usage` row with source `builder`
5. WHEN a message is sent THEN the api SHALL answer 202 with a turn id and the panel SHALL show the message at once and "Thinking…" until the turn is done; the result is one of: a text, a question with 2 to 6 choices, a proposal with its summary, or a failure in the words of `aiFailureText`; IF the turn disappears (the api restarted) THEN "The builder stopped before finishing." with "Try again", which sends the same message; 30 messages of up to 4,000 characters are sent at most, the oldest left out
6. The model SHALL receive: rules in Portuguese; the company's catalog as aliased lines, marked as data and not instructions (flows, AI agents, models, tools with availability, skills, MCP tools, CRM fields, tags, funnel stages, document titles, numbers), at most 100 per kind, a cut list saying so and the items the page uses always in; global skills and MCP tools the agency did not hide are in, hidden ones out; the page in focus with its full content and the full AI agents its flow uses; the current draft in full. Never keys, headers, URLs of MCP servers, contacts or messages. The rules SHALL tell it to prefer a "AI chat" step with routes over a static menu (a menu when the person asks for one), to use existing flows through bridges, and to report what does not exist as missing instead of inventing it
7. `propor` SHALL merge into the current draft: named fields replace, `passos` add or replace steps by id, `remover` removes steps, `descartar` drops an item from the draft, an agent's tools, skills, MCP tools, fields and tags change only by add and remove lists (a stored pick the agency hid stays), `continua: true` keeps the parts so far so a large bot is built in several calls; an unknown alias, a hidden or unavailable tool, or a name already used SHALL come back to the model as an error naming what exists, leaving the draft as it was
   - `"novo:vendas"` as an AI agent and a flow step naming `novo:vendas` in one call → both in the draft, linked
   - a step with `null` or unknown extra properties → the extras dropped, the step kept
8. A proposal SHALL be able to set, for a flow: name, steps and start, entry rule with hours, message limit, re-entry hours, "Simulate an attendant", handoff words; for an AI agent: name, model, instructions, temperature, max tokens, tools, skills, MCP tools, CRM fields and tags; and nothing else; a new flow starts empty, never from the starter menu
9. Before a proposal reaches the person the api SHALL apply it on trial with the editors' own rules and roll it back; a refusal goes to the model as text (problem codes in words, with the step) to be fixed in the same turn; WHEN the turn ends without a valid proposal THEN the reply SHALL be "I couldn't build a valid proposal. Explain it another way or ask for one part at a time." and the previous draft SHALL stay
10. WHEN the builder asks with choices THEN they SHALL be buttons; pressing one sends it as the person's message; writing another answer stays possible; only the last question's buttons are active; the rules SHALL tell the model to ask when something that changes the result is missing, one question at a time, with choices from the catalog, never what is already answered

### S2: the preview (P1)

**Acceptance Criteria**

11. WHEN there is a proposal THEN "Preview of the changes" SHALL list, computed by the api from the stored item and the draft (never from the model's words): "+" per created flow or AI agent, "~" per changed one, each with what changes (settings as label and new value; steps added, changed and removed with type and id; tools, skills, MCP tools, fields and tags added and removed by name; instructions with "See text" showing the new text and, when changed, the current one); and "⚠" lines for what is missing: those the builder reports and those the api finds ("The agent “<name>” searches the knowledge base, but there are no documents yet."; for each item that is live, meaning reached from an active bot through bridges and "AI chat" steps in the stored or proposed flows: an active bot "“<name>”: this bot is active: the changes apply as soon as you apply them.", another flow "“<name>” is used by an active bot: it applies as soon as you apply it.", an AI agent "There is an active bot with the agent “<name>”: the changes apply as soon as you apply them."; a changed AI agent also used outside the draft "The agent “<name>” is also used in: <flows>.")
12. Above 820 px the preview SHALL show beside the conversation, at the top of the page's content; at 820 px or less inside the panel, under the conversation
13. WHEN "See on the canvas" is pressed for a flow THEN the proposed flow SHALL show on a read-only board with new and changed blocks and their arrows highlighted (`Highlight` kind `proposal`): on the page's own board with a bar "Builder preview" and "Back to my flow" when it is the flow on screen, else in a wide dialog; on the phone the sheet closes to show it; the person's own draft SHALL be untouched; blocks that stay keep their saved positions and new ones take free spots
14. WHEN "Discard" is pressed THEN the draft SHALL go and the conversation stay; "New conversation" SHALL clear both, asking "Start another conversation? The current proposal will be discarded." when there is one; "Sign out" SHALL clear what the tab stored; the conversation, draft and running turn SHALL survive a reload and moving between the three pages in the same tab, per person and company
15. WHILE the flow or AI agent on screen has unsaved edits, "Send", the choices and "Apply" SHALL be disabled (the box stays editable) with "Save your changes before using the builder."

### S3: apply and undo (P1)

**Acceptance Criteria**

16. WHEN "Apply" is pressed THEN the api SHALL store the whole draft in one transaction (AI agents, then flows, whatever order they name each other in), answer what was created and changed, and the panel SHALL say "Changes applied." with a link to each item; the list or the page SHALL reload; any refusal SHALL store nothing, keep the draft and say why
17. A created bot SHALL be inactive and linked to no number; the panel SHALL say "Link a number and turn the bot on when it is ready." only when a flow was created; `active` and numbers of a changed bot SHALL not change; a changed flow bumps `flow_version` as a save does
18. IF a draft names an item, tag, skill, MCP tool, field or connection outside the company or agency THEN 400, 404 or 422 and nothing stored (tags and fields of new or changed flow steps included: `missing_tag`, `missing_field`); an unknown property SHALL answer 400 `invalid_request`
19. IF a changed item's `updatedAt` is not the draft's base THEN 409 `builder_stale` with its name, nothing stored, and the panel SHALL say "“<name>” changed after this preview. Ask the builder to redo the proposal."; the next message SHALL drop that item from the draft and tell the model; a second "Apply" of an already stored new item SHALL answer 409 `already_applied`
20. The apply SHALL write the audit rows the editors write plus one `bot_builder.apply` with counts and names; the undo the same with `bot_builder.undo`
21. WHEN "Undo" is pressed after an apply (also offered on opening the panel, for the company's newest apply that was not undone) and confirmed THEN changed items SHALL get their previous content back and created ones SHALL be deleted, in one transaction, the layout included; the confirmation SHALL be "Undo the last application? Deleted: <names>. Back to what they were: <names>." without an empty part, the offer SHALL say when and by whom, then "Application undone."; a skill, tag, field or MCP tool gone since is left out of the restored agent and named
22. The undo SHALL never switch a bot on or off or change its numbers
23. IF an item changed since the apply, a created bot has a number, a group or an open run, another flow uses a created item, or an AI agent, flow, connection or name the previous content needs is gone or taken THEN 409 `undo_blocked` with the names and nothing SHALL change; the offer SHALL appear only when a trial of the undo passes

### S4: tests and docs (P2)

**Acceptance Criteria**

24. The tests SHALL cover, in vitest: bot-engine (merge, aliases, null stripping, differences), db (catalog isolation, trial leaves no row, apply, stale, undo and each refusal, RLS), api (access, limits, a turn that fails then fixes itself, polling by another user 404, budget), web (`lib/builder.ts`); e2e `builder.spec.ts` at both sizes against a fake provider: question with choices, preview, canvas, apply, change an existing AI agent ("make the tone more formal"), a ⚠ line, undo; db: a created flow is inactive with no number, an apply failing on its second item stores nothing, live by reachability
25. README, user guide, architecture, AGENTS files, decisions and STATE (new AD for doors 1-4) SHALL describe the builder

## Out of scope

| Excluded                                              | Why                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------ |
| HTTP steps, webhook triggers                          | the `http` feature teaches the builder                             |
| Creating skills, documents, tags, fields, MCP servers | "uses only what exists in the account"; it reports them as missing |
| A button on AI agents list                            | the approved places are Flows, a flow, an AI agent                 |
| Streaming the answer                                  | polling is enough; the prototype shows none                        |
| Conversations saved for later or shared               | not in the prototype                                               |

## Assumptions

| Assumption                | Chosen default                          | Rationale                   | Confirmed?   |
| ------------------------- | --------------------------------------- | --------------------------- | ------------ |
| Undo                      | included, newest apply only             | the design page promises it | y (PO proxy) |
| Model used                | the agency's existing pairs, switchable | no new setting to configure | y (PO proxy) |
| Unsaved edits on the page | builder waits for a save                | it reads what is stored     | y (PO proxy) |
| Changing an active bot    | allowed, with a warning in the preview  | same as "Save" today        | y (PO proxy) |
| Conversation              | kept in the tab only                    | nothing needs it later      | y (PO proxy) |

**Open questions:** none - Q1 to Q8 answered by the product-owner proxy (Answers)

## Side effects

| Item                                                                   | Applies? | Where                                                                 |
| ---------------------------------------------------------------------- | -------- | --------------------------------------------------------------------- |
| Audit sentence                                                         | yes      | criterion 20                                                          |
| Tenant isolation                                                       | yes      | door 1, criterion 24                                                  |
| Access                                                                 | yes      | criteria 2, 5                                                         |
| Error texts                                                            | yes      | `apps/web/lib/builder.ts` (criteria 4, 19, 23)                        |
| Migration                                                              | yes      | add-only table; constraint widened                                    |
| Screen or control, copy                                                | yes      | criteria 1, 5, 10-16                                                  |
| Logs                                                                   | yes      | ids and codes (Must never)                                            |
| Docs, decisions                                                        | yes      | criterion 25                                                          |
| Deploy                                                                 | yes      | api before web; the old web never calls the routes                    |
| Queue, env, realtime, dependency, WhatsApp, contact data, paid service | no       | the turn's Redis key is not a queue; the agency's own connection pays |

## Answers

From the product-owner proxy, 2026-12-21, summarized:

- Q1 undo: "yes, newest apply only"; the confirmation names what is deleted and restored - criteria 21-23
- Q2 model: "yes, existing pairs, switchable, no new setting"; only usable connections; a chosen pair that stops being one falls back to the suggested pair, conversation kept - criterion 3
- Q3 unsaved edits: "yes, wait for a save" - criterion 15
- Q4 active bots: "yes, allowed with the warning line"; shared AI agents too - criterion 11
- Q5 conversation: "yes, in the tab only", cleared on "Sign out" - criterion 14
- Q6 must never: "approved with three added rows" (no deletion, no sending or tool runs, no private data to the model) - criteria 6, 7
- Q7 copy: greetings "Tell me how the bot should serve customers. I put the proposal together and you review it before applying." (flows), "What do you want to change in this flow?" (flow), "What do you want to change in this agent? For example: make the tone more formal." (AI agent); box "Message to the builder"; no model "To use the builder, add an AI connection with a model." with "Open AI connections" (master), "To use the builder, ask the agency master to add an AI connection with a model." (others); `builder_rate_limited` "Too many messages in a row. Wait a minute."; `builder_busy` "The builder is already working on other requests from this company. Wait for one of them to finish."; `already_applied` "This proposal has already been applied."; `undo_blocked` "It can't be undone: <names> changed or is in use since the application." - criteria 1, 3, 4, 19, 23
- Q8 missing: "APPROVE with the 12 conditions below": router agent, asking instead of guessing, global items, shared-agent warnings, block positions - criteria 6, 8, 10, 11, 13; the box stays editable during a turn and keeps focus after sending, a finished turn never steals it, no automatic focus on a phone - criterion 5

## Differences from the source

| Source shows                        | Product shows                               | Confirmed  |
| ----------------------------------- | ------------------------------------------- | ---------- |
| the preview beside the conversation | beside it above 820 px, under it on a phone | y - AD-065 |

## Sources

- Backlog item `builder` (prototype approved by Renato, 2026-12-21 18:18 UTC) - binding
- Phase-2 design https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h, Builder section - binding
- `.specs/features/49-flow-canvas/plan.md` criterion 12 - the `proposal` highlight
