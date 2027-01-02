# Architecture

How the services, stores and queues support a self-hosted inbox for WhatsApp conversations.

| Section                                               | What                               |
| ----------------------------------------------------- | ---------------------------------- |
| [Services and stores](#services-and-stores)           | who talks to whom                  |
| [Inbound message](#inbound-message)                   | WhatsApp to the browser            |
| [Outbound send](#outbound-send)                       | the panel to WhatsApp              |
| [Bot turn with an AI step](#bot-turn-with-an-ai-step) | flow bot and "Chat com IA"         |
| [Queues](#queues)                                     | every queue, producer and consumer |
| [Data model](#data-model)                             | main tables by tenancy level       |
| [Production deploy](#production-deploy)               | CI and the five Coolify resources  |

## Services and stores

```mermaid
flowchart LR
  B[Browser] -->|1. HTTPS| W[apps/web]
  W -->|2. /api proxy| A[apps/api]
  A -->|3| PG[(Postgres)]
  A -->|4| R[(Redis)]
  A -->|5| S3[(S3)]
  K[apps/worker] --> PG
  K --> R
  K --> S3
  G[apps/wa-gateway] --> PG
  G --> R
  G --> S3
  G -->|6. Baileys| WA[WhatsApp]
  A -->|7. guard| AI[LiteLLM / AI providers / web]
  K -->|7. guard| AI
```

1. Only `apps/web` is published; it renders pages and proxies `/api/*` (AD-017).
2. `apps/api` serves REST and Server-Sent Events (`GET /events`), migrates on boot, runs ffmpeg (the worker also has ffmpeg, to convert audio for transcription, AD-056, photos for the AI, AD-096, and photos of products, AD-150).
3. Postgres holds everything; request paths use the runtime role `superbaileys_app` under RLS (AD-003).
4. Redis carries BullMQ queues, the realtime channel `rt:events`, locks `wa:lock:<numberId>` and nudges `wa:control`.
5. S3 (SeaweedFS in compose) holds media and logos, private (AD-004, AD-020).
6. `apps/wa-gateway` is the only process that talks to WhatsApp (AD-012).
7. Model, web and store calls go only through `packages/ai` and its SSRF guard (AD-034, AD-038).

Shared code: `packages/db` (schema and rules), `packages/shared` (queues, schemas), `packages/config`,
`packages/bot-engine` (pure bot logic), `packages/ai`, `packages/store` (reads a workspace's online store and tells it the won deals and who bought, by the [store contract](store-contract.md), AD-088, AD-089, AD-092; checks and reads the orders it sends, AD-090, and once a day those it did not, AD-093). `packages/ui` holds shared React components of the panel (AD-054, AD-057: drawer, modal, sortable list, side panel, section nav, card); `packages/channel` is a placeholder.
Browser tests: `e2e` runs the built api and web against its own compose projects (AD-031, AD-114).

## Inbound message

```mermaid
sequenceDiagram
  participant WA as WhatsApp
  participant G as apps/wa-gateway
  participant K as apps/worker
  participant PG as Postgres
  participant A as apps/api
  participant W as apps/web
  WA->>G: 1. message (Baileys socket)
  G->>K: 2. wa-inbound job (wa.message.inbound)
  K->>PG: 3. contact, conversation, message (packages/db wa.ts)
  K->>A: 4. rt:events {kind: message, ids}
  A->>W: 5. SSE event
  W->>A: 6. refetch the conversation
  K->>G: 7. wa-media-<numberId> fetch (media only)
  G->>K: 8. wa-message-update (media stored in S3)
```

1. `src/normalize.ts` keeps one-to-one chats and groups and builds the event; a group message carries its author (`sender`) and its mentions (AD-043) and goes to `wa-group-inbound` instead, so busy groups never delay one-to-one chats. `src/special.ts` turns menus, codes, polls, events and contact cards into an equivalent text plus `payload.special` for the bubble (AD-081).
2. Published with `WA_EVENT_JOB_OPTIONS` (8 attempts, AD-014); the consumer runs with concurrency 1 (AD-013).
3. Idempotent on the WhatsApp message id; the bot entry rule runs here too (see below).
4. Ids only, never content (AD-016).
5. The api filters by the session's workspaces.
6. The browser reads the data through normal routes.
7. AD-019: the gateway holding the number downloads; a delayed `wa-media-expiry` job marks it failed after 24 h. A person can ask for a file again (`POST /messages/:id/media/fetch`, AD-077): 3 attempts and a 15 min expiry.
8. Status changes (sent, delivered, read, media ready) all come back as `wa-message-update`. So do edits, deletions and poll votes (`poll_vote`): the gateway decrypts each vote and `applyPollVote` keeps one per voter in `payload.votes` (AD-081).

History (AD-045) takes a lane of its own: the gateway turns every `messaging-history.set` into per-chat batches on `wa-history-inbound`, and an attendant's scroll to the top (or the number's "recent history" button) queues `wa-history-<numberId>`, which the lock holder answers one request at a time, paced in Redis. Its progress (AD-047) is read, never steered: the worker counts what each batch inserted on `wa_numbers`, the gateway writes why a request waits to `wa:history-wait:<numberId>` and its limits to `wa:history-limits`, and `GET /numbers/history-progress` feeds the Numbers page, which refetches on the realtime kind `history`. Synced messages carry `payload.history`: they never run the bot or send a read receipt, and wake a conversation only when a customer message is newer than what is stored and under 24 h old.

Names of synced contacts (AD-087) come apart from messages: the gateway publishes the names in a history set and the phone's address book on `wa-contact-names`, and a minute after a session opens it completes the contacts already stored (one address book read per link, then the phones Baileys knows for LID chats). `packages/db/src/contact-names.ts` keeps them in `wa_contact_names` and fills only what a contact lacks; `customerName` decides what the customer, the AI and HTTP steps may read.

Session status flows the same way on `wa-session-status`. Group metadata and participants flow
as `wa.group.update` on `wa-group-update` (on session open, on group events and on the first
message of an unknown group) into `packages/db/src/groups.ts`; group images and stickers download at
once, other group files only when an agent asks for them (AD-043).

### Search of the inbox (AD-146)

`POST /search/{conversations,contacts,messages}` read inside `withTenant`. Messages go through `search_messages()`,
a `SECURITY DEFINER` function that returns ids of the caller's workspaces, because row level security keeps PostgreSQL
from using the index `messages_search_idx`; the rows are then read again under it. The api builds that index after it
starts (`ensureSearchIndex`, one process at a time, nothing locked) and tries again if it fails; until it is there the
search of messages answers `search_preparing`, and the other two work.

### Departments (AD-076)

A department was called an inbox queue: the tables, the columns and the JSON at rest keep that name until
v0.1.0 needs no support, and `packages/bot-engine/src/legacy-departments.ts` has both (AD-145).

A conversation that starts waiting takes its number's department in the same transaction. Every 10 s the
`inbox-distribute` job (`apps/worker/src/inbox-distribute.ts`) asks `queues_to_distribute()` which
workspaces have work, reads who is using the panel from Redis (`inbox:online`, renewed by
`POST /me/presence`), and `distributeDepartments` (`packages/db/src/departments.ts`) gives each waiting
one-to-one conversation to a person, one transaction each. A bot entry rule comes first: a customer
message the bot has not looked at yet, or a bot message still planned, keeps the conversation out
of the sweep. What its new owner does not open in 5 minutes goes back to its department.

A flow picks the department too (AD-094): the `department` step, or the `departmentId` of an `ai` step, travels in
the run's state, and `endRun` (`packages/db/src/bot.ts`) writes it on the conversation when
the run leaves it waiting. The distribution above then applies unchanged.

A department may have its own bot (AD-095, rules in `packages/db/src/department-bot.ts`).
It goes before the number's in `servingBot`. A move by the `department` step or by a person writes an
entry, `conversations.queue_bot_at`; the same 10 s sweep asks `queue_bot_entries()` for the ones due
and queues one `bot.enter` job per entry on `bot-events`, where `botOnEnter` starts the run. A
customer who writes first starts it at once, unless its entry rule makes it wait. Taking, answering, resolving or moving the conversation
drops the entry.

## Outbound send

```mermaid
sequenceDiagram
  participant W as apps/web
  participant A as apps/api
  participant PG as Postgres
  participant G as apps/wa-gateway
  participant K as apps/worker
  W->>A: 1. POST /conversations/:id/messages (clientMessageId)
  A->>PG: 2. message row (pending)
  A->>G: 3. wa-send-<numberId> job (+ wa-send-expiry)
  G->>G: 4. send through Baileys, at most once
  G->>K: 5. wa-message-update sent / failed
  K->>PG: 6. status, rt:events
```

1. Media go to `POST /conversations/:id/media` (ffmpeg in the api, AD-021), one request per file, video and stickers converted there and a sent video's thumbnail stored as `<key>.thumb` (AD-077); read receipts to `POST /conversations/:id/read`, which queues `wa-read-<numberId>` (AD-027).
2. Notes are internal rows and are never queued (AD-015). A poll goes in the same request as `poll`, is stored as text plus `payload.special` and is queued as `poll`, also on a repeat (AD-081).
3. Per-number queue, consumed only by the lock holder (AD-009, AD-011).
4. `wa:sent:<clientMessageId>` keeps a repeat from sending twice.
5. The worker's `wa-send-expiry` consumer fails a send that waited too long.
6. The browser refetches on the event.

## Bot turn with an AI step

```mermaid
flowchart TD
  I[1. wa-inbound in apps/worker] --> E{2. bot entry rule, packages/db bot.ts}
  E -->|no bot or attendant owns it| X[stop]
  E --> F[3. flow step, packages/bot-engine run.ts]
  F -->|send step| S[wa-send-numberId]
  F -->|wait or timeout| T[4. bot-events delayed job]
  F -->|ai step, or deal step with an AI field| Q[5. bot-ai job]
  F -->|http step| H[9. bot-http job]
  H --> N[apps/worker bot-http.ts: packages/ai http.ts]
  N --> O[applyHttpTurn, packages/db bot-http.ts]
  O --> F
  Q --> L[6. apps/worker bot-ai.ts: packages/ai loop.ts with tools]
  L --> C[7. CRM tools packages/db ai-crm.ts, web tools packages/ai web.ts]
  L --> P[8. applyAiTurn, packages/db bot-ai.ts]
  P -->|text| S
  L -->|deal step| D[10. applyDealFill, packages/db bot-deal-ai.ts]
  D --> F
  P -->|route or handoff| F
```

1. Every stored inbound message reaches the bot entry check.
2. AD-032, AD-033, AD-050: number has an agent (the agent's re-entry hours and 3 runs a day per conversation; runs that a flow with "Continuous service" closed by itself are left out, and its messages a day count instead, AD-153), no attendant has the conversation, the contact's "no bot" switch off, `bot_off` off. In a group (AD-044) the agent is the group's own pick (`wa_groups.bot_agent_id`), a run starts on a mention or keyword, serves one participant (`bot_runs.participant`), quotes what it answers and follows the limits in `packages/db/src/group-bots.ts`.
3. Pure execution; persistence and sending belong to the caller.
4. Timeouts and waits are delayed jobs on `bot-events`. With "Simulate an attendant" (AD-059) the
   turn's texts are stored planned and leave through delayed `bot.say` jobs on the same queue:
   "typing" on `wa-presence-<numberId>`, then the send, each re-checked under the conversation lock.
   The gateway marks the number online just before "typing" and offline 30 s later (AD-068).
   The turn's actions wait in `bot_runs.state.pending` and are committed by the send step of its
   last message; a customer message re-evaluates a planned AI reply (AD-072). Deferred MCP writes
   run as a `bot.mcp` job on `bot-ai`. Without the simulation, only a run's first message is planned
   this way, to leave 5 s after the customer's (AD-128).
5. Job id `bot-ai-<runId>-<turn>`; with `transcribe` (AD-046) and `kb-index` (AD-152), the only queues that call a model (AD-036). A turn waits up to 30 s while the newest audio is still being stored or transcribed, and the agent reads a transcribed audio as its text behind an audio marker. An agent that reads images (AD-096) waits the same for a photo; the worker makes it a small JPEG that goes only to the provider. What was said before the current service (`packages/db/src/service-border.ts`, AD-134) goes as one block of quotes, not as turns. A service that the bot closed by itself (AD-153) leaves a `bot.summary` job on the same queue, id `bot-summary-<runId>`: one call, stored as an internal note (`packages/db/src/bot-summary.ts`), which heads that block in the next service.
6. Loop: model call, tools, call again until text or a route call; budget per workspace (AD-034). `runBotTurn` (`packages/ai/src/bot-turn.ts`) is the whole turn, the same for the worker and both Test chats: the loop, the call that follows an announced action (AD-071), then for a risky answer one reader call and at most one correction (AD-137), metered as `ai_usage.source = 'check'`. The workspace's store is read at most once in a turn (`storeLook`, `packages/store/src/look.ts`), for the tools `search_products` and `send_product_photo` and for the reader (AD-140). A product's photo is downloaded, made a JPEG and stored while its tool runs (`apps/worker/src/product-photo.ts`), so a photo that cannot go is the tool's answer; it leaves as a message of its own before the texts of the same turn (AD-150).
7. Tools and limits: AD-038.
8. Re-checks the run under lock, so a stale or retried turn changes nothing.
9. AD-066: `prepareHttpTurn` opens the credential and records the call before it leaves; a retry never repeats a call that may change data. Job id `bot-http-<runId>-<turn>`, 5 in flight and 60 a minute per workspace.
10. AD-073: a deal step creates its deal through `insertBotDeal` (`packages/db/src/bot-deal.ts`, shared with the AI's deal tool) with the turn's other actions. Fields left to the AI are filled by the same job: one tool, at most 3 calls, no text to the customer; when it finds nothing, or on the job's last failed attempt, the flow goes on and the deal is created with what is known. AD-107: the owner, the close date and the deal fields are read by `readDealData` (`packages/db/src/bot-deal-data.ts`), each apart. The api stores a flow with them only while the worker says in Redis that it reads them (`packages/shared/src/flow-reads.ts`).

A flow also starts from another system (AD-070): `POST /api/hooks/:id/:secret` (web proxy, then
`apps/api/src/hook-routes.ts`) checks the address, signature and body, stores the call in
`bot_webhook_calls` and answers 202; the `bot-hooks` job (`apps/worker/src/bot-hooks.ts`) calls
`startWebhookCall` of `packages/db/src/bot-webhooks.ts`, which starts the webhook's own flow or marks
why not. A phone with no known WhatsApp id goes to the number's gateway first
(`wa-lookup-<numberId>`), and the answer comes back on `bot-hooks`.

The api can also ask the gateway something and wait (AD-080, `packages/shared/src/wa-ask.ts`): starting
a conversation with a phone WhatsApp never showed (`wa-ask-<numberId>`, 12 s) and the photo of an
opened contact (`wa-photo-<numberId>`, 30 s, after the api answered the browser). The answer goes to
the Redis key `wa:answer:<askId>`; a job older than the wait is dropped. No transaction is open while
the api waits, so what it read is checked again before anything is written.

The editor's Test chat (api) runs the same `bot-engine` and `ai` code without sending.

## Queues

All names and payload schemas live in `packages/shared/src` (AD-008).

| Queue                    | Producer                                                            | Consumer                      |
| ------------------------ | ------------------------------------------------------------------- | ----------------------------- |
| `system`                 | apps/api (health ping)                                              | apps/worker                   |
| `wa-session-status`      | apps/wa-gateway                                                     | apps/worker                   |
| `wa-inbound`             | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `wa-message-update`      | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `wa-group-inbound`       | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `wa-group-update`        | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `wa-send-<numberId>`     | apps/api, apps/worker (bot), `pnpm wa`                              | apps/wa-gateway (lock holder) |
| `wa-send-expiry`         | with every send                                                     | apps/worker                   |
| `wa-read-<numberId>`     | apps/api                                                            | apps/wa-gateway (lock holder) |
| `wa-media-<numberId>`    | apps/worker, apps/api (asked by a person)                           | apps/wa-gateway (lock holder) |
| `wa-media-expiry`        | apps/worker, apps/api (with every request)                          | apps/worker                   |
| `wa-history-<numberId>`  | apps/api                                                            | apps/wa-gateway (lock holder) |
| `wa-history-inbound`     | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `wa-contact-names`       | apps/wa-gateway                                                     | apps/worker (concurrency 1)   |
| `bot-events`             | apps/worker (incl. `bot.enter` from the departments' sweep)         | apps/worker                   |
| `wa-presence-<numberId>` | apps/worker (bot `bot.say`), apps/api (typing watch, AD-075)        | apps/wa-gateway (lock holder) |
| `bot-ai`                 | apps/worker                                                         | apps/worker                   |
| `bot-http`               | apps/worker                                                         | apps/worker (5 per workspace) |
| `bot-hooks`              | apps/api, apps/wa-gateway (lookup answer), apps/worker (late close) | apps/worker                   |
| `wa-lookup-<numberId>`   | apps/worker (webhook to a new phone)                                | apps/wa-gateway (lock holder) |
| `wa-ask-<numberId>`      | apps/api (is a contact's phone on WhatsApp, AD-080)                 | apps/wa-gateway (lock holder) |
| `wa-photo-<numberId>`    | apps/api (photo of an opened contact, AD-080)                       | apps/wa-gateway (lock holder) |
| `inbox-distribute`       | apps/worker (scheduler, every 10 s)                                 | apps/worker (concurrency 1)   |
| `store-send`             | apps/worker (scheduler, every 10 s), apps/api (hint)                | apps/worker (concurrency 1)   |
| `store-check`            | apps/worker (scheduler, every minute), apps/api (hint)              | apps/worker (concurrency 1)   |
| `tag-similar`            | apps/worker (scheduler, once a day)                                 | apps/worker (concurrency 1)   |
| `privacy`                | apps/worker (scheduler, every minute), apps/api (hint)              | apps/worker (concurrency 1)   |
| `transcribe`             | apps/worker (stored audio), apps/api                                | apps/worker (2 per workspace) |
| `kb-index`               | apps/worker (scheduler, every minute), apps/api (hint)              | apps/worker (concurrency 1)   |

A number somebody removes (AD-148) is hidden in the transaction of the request (`wa_numbers.removing_at`). The gateway ends its
session at WhatsApp, connecting first when it is offline, while the `privacy` sweep deletes its messages in batches, then its row and
its queues. The row waits at most two minutes for the gateway.

## Data model

One workspace is enough to start, and more keep groups of conversations apart. See [first setup](self-hosting.md#first-conversation).

Two tenancy levels (AD-003, AD-138): instance rows have no tenant; workspace rows carry `workspace_id`, with
composite foreign keys so a row names only rows of its own workspace. Source of truth:
`packages/db/src/schema.ts`. The database also keeps, for one version, the organizations v0.1.0 had above the
workspaces (`agencies`, `agency_id`): triggers fill them and nothing else in the code reads them.

```mermaid
erDiagram
  users ||--o{ workspace_members : is
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ wa_numbers : owns
  wa_numbers ||--o{ wa_auth_keys : creds
  workspaces ||--o{ contacts : has
  contacts ||--o{ conversations : in
  contacts ||--o{ contact_wa_ids : "also answers to"
  contacts ||--o{ contact_distinct : "is not"
  workspaces ||--o{ merged_records : "old id, new id"
  wa_numbers ||--o{ wa_groups : "is in"
  wa_groups ||--o{ wa_group_participants : has
  wa_groups ||--o{ conversations : in
  conversations ||--o{ messages : holds
  contacts ||--o{ contact_tags : tagged
  tags ||--o{ contact_tags : on
  workspaces ||--o{ tag_suggestions : "suggested by the AI"
  tag_suggestions ||--o{ tag_suggestion_contacts : for
  contacts ||--o{ tag_suggestion_contacts : "may get"
  tags ||--o{ tag_merge_suggestions : "looks like"
  workspaces ||--o{ custom_fields : defines
  workspaces ||--o{ deal_fields : defines
  workspaces ||--o{ pipelines : has
  pipelines ||--o{ stages : has
  stages ||--o{ deals : holds
  contacts ||--o{ deals : for
  workspaces ||--o{ stores : "connects, secrets encrypted"
  deals ||--o{ deal_items : "holds products"
  stores ||--o{ deal_items : "sells"
  stores ||--o{ deal_sales : "was told about"
  stores ||--o{ store_contacts : "was told about"
  stores ||--o{ store_panel_users : "has a team"
  stores ||--o{ store_orders : "tells its orders"
  contacts |o--o{ store_orders : bought
  workspaces ||--o{ store_events : "sent to and came from its store"
  workspaces ||--o{ erasures : "erased people, by keyed hash"
  workspaces ||--o{ file_deletions : "files to delete from S3"
  workspaces ||--o{ privacy_requests : "asked by people, with a deadline"
  contacts |o--o{ privacy_requests : about
  workspaces ||--o{ bot_agents : has
  bot_agents ||--o{ bot_runs : runs
  workspaces ||--o{ http_credentials : "keeps, encrypted"
  bot_agents ||--o{ bot_webhooks : "started by"
  bot_webhooks ||--o{ bot_webhook_calls : receives
  workspaces ||--o{ bot_builder_applies : "applied by the builder"
  workspaces |o--o{ ai_connections : "has its own"
  workspaces ||--o{ workspace_ai_connections : "may use"
  ai_connections ||--o{ workspace_ai_connections : "allowed to"
  ai_connections ||--o{ ai_agents : serves
  ai_agents ||--o{ ai_agent_skills : uses
  ai_skills ||--o{ ai_agent_skills : linked
  ai_global_skills ||--o{ ai_agent_skills : linked
  workspaces ||--o{ mcp_servers : has
  ai_agents ||--o{ ai_agent_mcp_tools : ticks
  mcp_servers ||--o{ ai_agent_mcp_tools : offers
  ai_global_mcp_servers ||--o{ ai_agent_mcp_tools : offers
  workspaces ||--o{ workspace_ai_hidden : hides
  workspaces ||--o{ kb_documents : has
  kb_documents ||--o{ kb_chunks : "split into"
  ai_agents ||--o{ ai_usage : meters
  workspaces ||--o| ai_transcription : "opts in"
  ai_connections ||--o{ ai_transcription : transcribes
  workspaces ||--o| kb_search : "opts in"
  ai_connections ||--o{ kb_search : "embeds for"
  workspaces ||--o{ audit_log : records
  workspaces ||--o{ invitations : sends
```

- Instance: `instance_settings` (the operation mode, AD-111, the currency, AD-121, and whether the SuperBaileys branding shows, AD-154; read only to the runtime role), `users` (with what of the welcome, and the star invitation, each one ended, AD-117), `user_sessions`, `password_resets`, `ai_settings`, `ai_global_skills`, `ai_global_mcp_servers` (read only to the runtime role), `ai_connections` (the platform's, written by the super-admin, and the ones of a workspace, with `workspace_id`, written by its admins under RLS, AD-151; `workspace_ai_connections` says which workspaces may use each).
- Access: `workspaces`, `workspace_members`, `invitations`; `audit_log` has rows of a workspace and of the platform.
- `bot_agents.flow` holds the flow JSON the engine runs; `bot_agents.layout` holds only where the canvas draws each block (AD-063).
- `bot_builder_applies` keeps what each builder apply created and the content it replaced, for the undo (AD-065). A builder turn runs in the api process, not in a queue; its state and the steps the panel shows live in Redis under `builder:turn:<id>`. A turn may make several model calls at once: writers of a big request, then the reader that checks the proposal (AD-130).
- `erasures` says who erased whom and when, with keyed hashes instead of the person, and nobody changes a row; `file_deletions` is the outbox of files whose row is gone (AD-113). `privacy_requests` has no free text and stays after an erasure, without the contact; the law and who answers for the data are in `workspaces.privacy`, and how long to keep in `workspaces.retention_months` (from `retention_from`; the `privacy` queue deletes once a day).
- Workspace: everything else above. A conversation has exactly one counterpart: a contact or a
  WhatsApp group (AD-043).

## Production deploy

Pull requests to any branch run [lightweight checks](patterns/testing.md#running-tests).
The `ci` workflow runs after a merge into `main`, which updates the dev environment, and on a version
tag `vX.Y.Z`, the only way into production (AD-085). A release candidate `vX.Y.Z-rc.N` only gets images. A manual run on `main` deploys dev again.
All of it runs on GitHub's machines (AD-091). A private copy can use a [self-hosted runner](self-hosted-runner.md).

```mermaid
flowchart LR
  P[1. push to main or tag vX.Y.Z] --> V[2. CI verify: pnpm verify]
  P --> E[2. CI e2e: pnpm e2e]
  P -- version tag or candidate --> U[2. CI update: from the version before]
  V --> D{3. which ref}
  E --> D
  U --> D
  D -- main --> DEV[deploy-dev: four superbaileys-dev-* apps]
  D -- version tag --> G[release-gate.sh] --> S[deploy.sh]
  S --> A[4. superbaileys-api]
  A --> R[5. superbaileys-web, superbaileys-worker, superbaileys-wa-gateway]
  R --> I[6. images on ghcr.io]
  I -- version tag --> N[7. GitHub Release]
  D -- release candidate --> I
```

1. `.github/workflows/ci.yml`. The two environments have separate apps, GitHub environments and Coolify
   tokens; Postgres, Redis and S3 of each are never deployed by CI.
2. `verify`: Postgres, four Redis and SeaweedFS in Docker; `e2e`, in parallel: the browser tests, a
   compose project for each screen size. A newer push to `main` cancels both for the older one (AD-114), never a tag's. The deploy jobs need both green (AD-040).
   `update` (AD-147), only for a version tag: `update-test.yml` builds the images, installs the version before with data,
   updates it and goes back (`infra/images/update.mjs`). Production and `images` need it green.
3. `deploy.sh` deploys only the run's commit and pins each app's Git Commit SHA to it before queueing
   (AD-049), so a Redeploy in Coolify rebuilds the last deployed commit. On `main` it stops when `main`
   has moved on. A version is strict: it must be on `main` and the highest, and a moved tag, a
   refused pin or a skipped deployment fails the run.
4. The api deploys first because it migrates; migrations stay backward compatible with the version in
   production. The other three are pinned and queued only after the api finished at the tested commit.
5. Rolling updates for web and gateway (the Redis lock makes the overlap safe); the worker stops first.
   `deploy.sh` also sets `APP_VERSION`, shown in Settings › Platform and `/health`; there the api
   compares it with the GitHub Releases (AD-126).
6. `images` (AD-103): `infra/images/build.sh` compiles on the runner and packages with the root `Dockerfile`,
   `smoke.sh` installs, backs up and restores in an empty folder, `publish.sh` pushes `vX.Y.Z` and moves the
   channels `stable` and `next` (`channels.sh`). They serve [installs that do not
compile](self-hosting.md#install-from-published-images), whose files are in `infra/install`; Coolify builds its own.
7. `release` (AD-129): only after the images, with the section of the version in `CHANGELOG.md` as its text
   (`infra/release/notes.sh`, which also runs before the deploy: without notes nothing is deployed).

Details and runbook: [AD-030](decisions.md#infra-deploy-and-tests) and
[Coolify deployment](self-hosting.md#continuous-deployment-coolify).

Domains of workspaces (AD-067, AD-100), optional and separate from the deploy above: hosts Traefik does not know pass,
still encrypted, to a Caddy (`infra/coolify/edge.yml`, in dev `edge.dev.yml`; on a plain Docker host the compose profile
`domains` puts it in front instead). It asks the api `GET /internal/tls-allowed` before it gets a certificate,
then forwards to web. Setup: [brand and domain](self-hosting.md#brand-and-domain-white-label).
