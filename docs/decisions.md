# Decisions index

One line per decision of `.specs/STATE.md`, grouped by topic, so you read only the rows of your area.

| Section                                               | What                                  |
| ----------------------------------------------------- | ------------------------------------- |
| [How to use](#how-to-use)                             | finding and adding a decision         |
| [Process](#process)                                   | factory, gates, feature order         |
| [Tenancy and security](#tenancy-and-security)         | RLS, sessions, secrets, audit         |
| [WhatsApp](#whatsapp)                                 | gateway, sessions, queues             |
| [Inbox and media](#inbox-and-media)                   | conversations, notes, realtime, media |
| [Accounts and white-label](#accounts-and-white-label) | accounts, limits, branding            |
| [CRM and sales](#crm-and-sales)                       | contacts, tags, fields, funnel        |
| [Bot and AI](#bot-and-ai)                             | flow bots, AI agents, tools           |
| [Web and UI](#web-and-ui)                             | panel guideline                       |
| [Infra, deploy and tests](#infra-deploy-and-tests)    | storage, packaging, deploy, e2e       |

## How to use

The full text of each decision is its row in [STATE.md](../.specs/STATE.md#decisions): search the
file for `| AD-NNN |` with your id and read that row only. Every decision below is
`active` unless marked. A new decision gets a row in STATE.md and a line here in the same commit;
`pnpm docs:check` fails when the two disagree. Keep each line to a title, not the rule.

## Process

- AD-001 - Product-owner proxy answers product questions and approves plans for Renato
- AD-002 - Required pull requests, review and fast checks before merge
- AD-007 - One feature per thread; it updates `.specs/` and the dashboard, then stops
- AD-042 - Repository governance: rulesets, branch rules, forks, production only from `main` (amended: production only by version, below in Infra)
- AD-041 - Repository artifacts (code, docs, markdown, commits, sub-agent output) in English; customer and model text in Portuguese, the panel in English and Portuguese
- AD-022 - Feature order after inbox media (history)
- AD-023 - White-label as its own feature 06 (history)
- AD-035 - Phase 2 roadmap: AI connections, AI step, tools, MCP, builder, canvas, HTTP

## Tenancy and security

- AD-139 - Two levels, platform and workspace; it replaces what the decisions below say of agencies and masters
- AD-003 - Tenant isolation: `workspace_id`, forced RLS, runtime role, `rls-coverage` test
- AD-006 - Never log secrets: config errors name variables, `redactSecrets()`, logger redaction
- AD-010 - Baileys credentials encrypted per value (HKDF from `APP_SECRET`, AES-256-GCM)
- AD-017 - Browsers reach the api only via the web `/api` proxy; session cookie; CSRF header
- AD-018 - Request tenancy through `user_access(uuid)`; invisible id 404, forbidden 403
- AD-024 - Master manage scope, agency limits and cross-agency checks
- AD-025 - `audit_log` append-only, one row per action, `<entity>.<verb>`, no secrets in `detail`

## WhatsApp

- AD-005 - No BullMQ Pro; per-conversation order on open-source BullMQ or Postgres locks
- AD-009 - Session control by desired state and a Redis lock per number
- AD-011 - WhatsApp queue and job contracts in `@superbaileys/shared`; at-most-once sends
- AD-012 - `baileys` pinned and imported only in `apps/wa-gateway`; real-phone go-live check
- AD-013 - Inbox consumers run with concurrency 1 for order
- AD-014 - Inbound and update jobs retried 8 times; consumers idempotent
- AD-027 - Read receipts only from `POST /conversations/:id/read` by the owner, per-person switch
- AD-043 - WhatsApp groups: group conversations, participants, own inbound lane, images and stickers at once and other files on demand, bots only where a group picks a flow
- AD-044 - Bots in WhatsApp groups: flow picked per group, mention or keyword, one run per group, limits
- AD-045 - WhatsApp history: pushed history stored quietly, older messages on demand, paced per number
- AD-046 - Audio transcription: opt-in per workspace, agency AI connections, transcript in the message payload, audio budget
- AD-047 - History sync progress: counters on the number, the gateway's wait reason in Redis, a progress route and the `history` realtime kind
- AD-048 - Account self-service: an admin steps down or leaves only while another admin stays; 403 outside an admin's workspaces; invitations into blocked agencies or archived workspaces refused; per-session password-change throttle

## Inbox and media

- AD-015 - Notes and history lines are `messages` rows with `direction = 'internal'`
- AD-016 - Realtime: ids-only events on Redis `rt:events`, SSE `GET /events`, browser refetches
- AD-019 - Received media fetched by the gateway on `wa-media-<numberId>`
- AD-020 - Media S3 key layout; files served only by `GET /messages/:id/media`
- AD-021 - ffmpeg in the api for media: voice notes to OGG/Opus, audio to `audio/mp4` (the worker also converts transcription audio)

## Accounts and white-label

- AD-026 - Agency domain and branding; public brand reads through `SECURITY DEFINER` functions
- AD-067 - Agency domains from the panel: claim with TXT proof, optional Caddy TLS edge that asks the api
- AD-100 - Brand and domain of each workspace, the platform's brand as the default (it was the agency's until 118-workspaces-only); a workspace's domain opens that workspace alone
- AD-154 - The branding of SuperBaileys itself (signature and star invitation) is one switch of the installation, on by default; the invitation ends per person
- AD-155 - What is chosen once for the whole platform (operation mode, currency, SuperBaileys branding) is a block of one tab, Platform > Installation; the old tab ids still open it
- AD-124 - A domain is changed in one place and has one owner; a registration holds its host for 7 days
- AD-068 - Bot typing marks the number `available` only around bot "typing" (offline after 30 s idle, 2 min cap, on connect and stop); fixes "Simulate an attendant" typing; chat states go to the contact's LID
- AD-071 - An AI answer that announces an action without doing it gets one follow-up call in the same turn; the first answer stands if that fails
- AD-072 - "Reconsidered": a planned turn's actions wait for its last message; a customer message re-evaluates a planned AI reply; MCP writes run now or after the send
- AD-073 - Deal step of flows: one insert shared with the AI tool, created when the turn's messages are sent, the AI fills open fields in the `bot-ai` job, a failed fill still creates the deal
- AD-077 - Inbox media, second round: one rule for files that can be asked for again, video and sticker sends, the thumbnail stored beside a sent video, contracts that reach the gateway first
- AD-081 - Special messages (menus, codes, polls, contact cards): an ordinary kind with an equivalent text plus `payload.special` for the bubble; votes decrypted in the gateway; buttons and lists are never sent
- AD-082 - Several sales funnels: the funnel follows the stage, one default, one rule for where a bot's deal lands, deal fields apart from contact fields, late by the workspace's day
- AD-084 - The panel in English and Portuguese: one catalog per language in `apps/web/lib/i18n`, texts by key, the person's choice in `users.locale`, then the browser's language
- AD-083 - Tags: the AI only suggests, an admin applies or joins; names that look alike are found by rules, not a model; joining repoints every place that holds a tag id
- AD-079 - A person may answer to several WhatsApp ids (`contact_wa_ids`); merging contacts: who may be joined, nothing lost, old ids lead to what remained
- AD-080 - The api asks a number's gateway and waits (phone on WhatsApp, contact photo), with daily limits; ids from a typed phone are loose until a message; two text forms of a field value
- AD-113 - Erasing a person (LGPD, GDPR): one transaction in `packages/db/src/erasure.ts`, the audit log keeps action, date and author, keyed hashes keep old data from coming back, files go by an outbox; retention, who is out of the AI and the operator's erasing of a workspace reuse it
- AD-074 - The bot marks the customer's messages read right before it answers: at its first "typing…", or before the reply without "Simulate an attendant"
- AD-075 - Quick replies, signature, who is viewing; the customer's typing is watched while somebody looks at the chat (amended: on every number, below)
- AD-076 - Departments, then called inbox queues: a filter, never a permission; round-robin by a sweep every 10 s that gives waiting conversations to who is using the panel and takes back what nobody opened
- AD-078 - The attendant's own typing: the customer sees "typing…" while a person writes a message in the box, only from whoever could answer now
- AD-142 - The customer's typing always shows, on every number, with no option: the number is online while one of its chats is open, and its phone may stop announcing messages meanwhile
- AD-145 - An inbox queue is a department in screens, code, api and docs; what is stored keeps the old names until v0.1.0 needs no support, behind one map
- AD-146 - The search of the inbox looks everywhere the person may see; messages only through `search_messages()` (`SECURITY DEFINER`, ids alone), with an index built after the api starts; the words go in a POST body
- AD-148 - Removing a number deletes its conversations, messages and files, never contacts or deals: hidden in the request (`removing_at`), emptied by the `privacy` sweep, gone once WhatsApp was told or two minutes passed
- AD-060 - Default agency and workspace: `is_default` flags, created or joined by `/setup`, marked by migration 0038, order and label only; `masterSelf` on agency creation; one card for one item
- AD-106 - Every agency has a default workspace: the first one created is it, an agency made in the panel is born with one, migration 0068 filled the rest

## CRM and sales

- AD-028 - CRM: contacts, custom fields, tags, phone normalisation, CSV import
- AD-029 - Sales funnel: pipelines, stages, deals, rules in `packages/db/src/deals.ts`

## Bot and AI

- AD-032 - Bot by flow: `bot_agents`, flow JSON v1, one agent per number, runs and handoff
- AD-033 - Bot after resolve: `bot_off`, `bot_since`, per-user choice
- AD-034 - AI connections (agency) and AI agents (workspace); provider client and SSRF guard
- AD-036 - "Chat com IA" step and bridges: flow JSON v2, `bot-ai` job, routes as tools
- AD-038 - AI agent tools (CRM, default tools) and skills; Platform › AI
- AD-115 - English names of the agents' tools and their arguments; the database keeps the old ids until a later version, `tool-names.ts` maps both ways
- AD-120 - Tools of an AI agent follow the installation's default until forced on or off; `resolveTools` is the only reading
- AD-050 - Bot fixes and reports: per-agent re-entry hours, 3 runs a day brake, first-message handoff, bot reports buckets
- AD-051 - AI extra tools: signed internal notes (`internal_note`), auto-fill switches per contact and workspace
- AD-052 - Remote MCP servers: hand-written client, workspace and global servers, write-call ledger, hidden global items
- AD-053 - Knowledge base: workspace documents (text, PDF, page), Portuguese full-text search, tool `search_knowledge`, PDFs in a memory-capped child process
- AD-054 - Shared React components in `packages/ui`; phone navigation drawer (no bottom bar at 820 px or less), swipe rules in `swipe.ts`
- AD-055 - Mistral AI connection preset: transcription without `response_format`, 400 `invalid_model` maps to model not found, fallback tool-call ids of 9 letters and digits
- AD-056 - Transcription audio converted to MP3 for Mistral (ffmpeg in the worker image); refusals log HTTP status and the redacted provider message
- AD-057 - Base components in `packages/ui` (`SortableList`, `SidePanel`, `SectionNav`, `Modal`, `Card`); reorder contract `PATCH {after}` with 409 `order_changed`
- AD-058 - Cloudflare Workers AI preset: account base URL check, `/ai/run/<model>` base64 transcription, account model search, `ai_quota_exhausted`
- AD-059 - "Simulate an attendant": planned bot messages (`payload.botSay`) sent by delayed `bot.say` jobs with a guard; "typing" through `wa-presence-<numberId>` (number online only around it)
- AD-063 - Flow canvas: block positions in `bot_agents.layout` (never in the flow JSON), `@xyflow/react` pinned, simulate `path` for the lit test path
- AD-065 - Bot builder: three-tool model turn detached in the api, draft held by the browser, preview computed by the api, apply in one transaction, undo of the newest apply, 30% of the monthly budget
- AD-130 - The bot builder checks itself: a reader with a clean context, bounded rounds of correction, up to four writers for a big request, all inside the turn's one token budget; it never applies by itself
- AD-135 - A flow's test records what each step did and why, only in "Test"; reasons are facts of the run, and secrets are hidden by name and by value
- AD-066 - HTTP step of flows: credential vault bound to a site, `bot-http` queue, guarded call without redirects, a call that may change data never sent twice
- AD-069 - A number's one flow is chosen on the Numbers page (`PUT /numbers/:id/bot`); the flow's page only shows where it is in use
- AD-070 - Webhooks that start a flow: one secret address each (hash stored, and since 2026-12-23 also sealed), optional HMAC, `bot-hooks` queue, the webhook's flow serves its run, first contacts off by default and 20 a day per number
- AD-086 - Automatic replies of WhatsApp Business: only WhatsApp's own stanza mark counts, `payload.automatic`, no rule reads them as a person
- AD-087 - Names of synced contacts: address book and own names in `wa_contact_names`, fill only what is missing, `customerName` for anything outside the panel
- AD-088 - Online stores: neutral contract, the store owns prices and limits, `STORE_MODE`, one connection per workspace, deal value is the sum of its products, amended by the next one
- AD-089 - Won deals in the store: version by a database trigger, `store-send` queue, the purchase link is a sealed key, discount, shipping and received on the deal
- AD-090 - Orders of the store: signed public receiver, greatest version wins, how an order finds or makes its contact, never changes a deal, realtime kind `order`
- AD-092 - Contacts of the store: who bought, version by database triggers after the sales in `store-send`; the store reads changes at `GET /api/stores/{id}/changes`, positions given by the reader
- AD-093 - Daily check of a store's orders (`store-check`, by a point, weekly from the start) and `store_events`, 30 days of what went and came, ids and codes only
- AD-094 - A flow hands over to a department: `department` step and `departmentId` of the `ai` step, carried in the run's state, applied only by `endRun`, held as a person's transfer
- AD-095 - A department's own bot: goes before the number's, one entry (`queue_bot_at`) gives one run, only the `department` step or a person's transfer makes one, at most 3 runs in 24 h between bots
- AD-137 - An AI agent's risky answer is read again before the customer gets it: a rule picks which, one reader call, one correction with no writes, one turn for real service and both tests
- AD-096 - Photos in AI turns: off per agent, model marked on the connection or declared by the provider, newest photos only and none a person already answered, asked again without them on a refusal, no copy stored
- AD-097 - The store gets, with a contact, `https://<panel>/c/<contact>`, which opens the latest conversation; its domain is the one the store calls with a good signature, applied by the sender
- AD-098 - A message the store's panel asks for: one for each `requestId`, 200 always once written, result written only by a trigger, links hidden from the models by hash, test stores only to listed numbers
- AD-099 - A sale the store's panel asks for: applied once by `requestId`, against the version that last changed what is sold (`changed_version`); `renewed_at` only by a click; a loss leaves a reopened deal open
- AD-101 - `linkSentAt` of a sale is written by a trigger when the message with `payload.sale` leaves; `quiet_version` keeps the store's answer good meanwhile
- AD-104 - A person's new deal is one save (products, terms, fields, won) with a `requestId` unique in the workspace; the store is read before the transaction; the browser never chooses the deal's id
- AD-105 - One next step of a deal, decided only in `lib/next-step.ts`; products and terms of a deal change in one save, so the store never hears of half of it
- AD-107 - Bots and AI fill a deal's owner, close date and fields: one reading of them (`readDealData`), an agent's picks in `crm.dealFields`, nothing overwritten unread; the worker announces the flow keys it reads before the api stores them
- AD-108 - One panel beside a conversation, Contact and Sales; an order stands on its own unless it speaks for a closed deal of the contact; a link sent there goes to the conversation on screen
- AD-112 - Closed sales are one list of a workspace with one state for each, read by rows, filters, counts and the month; pipelines, deal fields and the store are a category of Settings, the old addresses redirect
- AD-061 - Deleting an AI connection: only agents and switched-on transcription settings hold it (409 names them); switched-off settings are cleared; lock order connection then settings
- AD-062 - Panel controls: `Switch` instead of checkboxes (toolbar mode buttons use `aria-pressed`), `ChipsInput` for lists (separators per field, restricted picks keep ids), `Menu`; workspace pickers remember the last workspace per user
- AD-064 - Manual deal order: `deals.position` double, midpoint moves, renumber under 1e-9, new deals on top, `PATCH {after}` 409 `order_changed`, no audit inside a stage

## Web and UI

- AD-037 - UI guideline `.specs/ui-guidelines.md`; shortcuts only in `apps/web/lib/shortcuts.ts`
- AD-111 - Operation mode of the installation (`individual`, `business`, `agencies`): hides what exists only for several workspaces or agencies, refuses a second active one, never decides access
- AD-121 - One currency for the installation (`instance_settings.currency`, 12 with two decimals): amounts are stored without it and never converted, panel fields of an amount use `MoneyInput`
- AD-102 - One Settings page with a few categories in place of Team, Admin and the profile; the old addresses redirect

## Infra, deploy and tests

- AD-004 - Object storage is any S3-compatible store; compose ships SeaweedFS
- AD-008 - Package, bundling, config, logging and queue conventions from the skeleton
- AD-030 - Zero-downtime deploys: five Coolify resources, CI deploys api, web, worker, gateway (amended: production only by version, below in Infra)
- AD-138 - Updating beside the version before: connections read `public` alone, migrations lock every table with the WhatsApp keys first, `pnpm compat:check` runs the old version's suites on the new database
- AD-031 - Browser e2e package `e2e/`, own compose project, two viewports
- AD-039 - Agent docs: `AGENTS.md` per unit, `docs/`, `pnpm docs:check` in `pnpm verify`
- AD-040 - Browser tests run in CI job `e2e` and gate the deploy; deploy only the tested commit (amended: production only by version, below in Infra)
- AD-049 - Deploy pins each Coolify app's `git_commit_sha` to the tested commit; api first, then the other three together (amended: production only by version, below in Infra)
- AD-085 - Production only by version tag `vX.Y.Z`; `main` deploys to an isolated dev environment (it shares only LiteLLM); `deploy.sh` strict for versions, `release-gate.sh`
- AD-103 - Images of each version on ghcr.io, public since 2026-12-23, after production runs it: `vX.Y.Z`, `stable`, `next`; candidates get images only; `infra/install` made from the root compose
- AD-147 - Every version tag first updates an install with data from the version before, and goes back; a failure stops production and the images; `infra/images/update-accepted.txt` names what may differ
- AD-129 - Installs use version tags, never `main`; notes of a version in `CHANGELOG.md` become its GitHub Release, after the images; fixed contract for who reads Releases
- AD-126 - New versions are read from the public GitHub Releases, with nothing about the installation; told only to the super-admin, in Settings
- AD-091 - Self-hosted CI runner: `CI_RUNNER` and `DEPLOY_RUNNER` pick the machine of tests and of deploys (production too), unset means GitHub's; this public repository uses GitHub's and registers no runner of its own
- AD-114 - Fast CI and only essential tests: test databases copied from a template, test files in parallel, a browser stack for each screen size, a newer push to `main` cancels the older one's tests, packages kept on the self-hosted runner
- AD-116 - Bots in four categories with tabs over the same addresses: Flows, AI agents, Integrations, Reports; on screen only the AI one is an agent
- AD-117 - Onboarding (welcome, tour, first steps) ends per person in `users.onboarding`; progress is read from the data, tour targets are `data-tour`
- AD-118 - A flow gains no variable that nothing fills: one pure file says what each step can use, for the web and the api; checked only on save, and only for what is new
- AD-127 - The theme (System, Light, Dark) is a cookie of the device, written by the server as `data-theme` on `<html>`; colours only through `light-dark()`
- AD-119 - A loading state is a skeleton with the shape of its content (`Skeleton` of `@superbaileys/ui`), never the word "Loading"
- AD-122 - The flow editor is the whole page, with bars floating over the canvas; its own keys (Ctrl and ⌘ only here), undo instead of a question, copies only inside the flow
- AD-123 - The address of a webhook is kept encrypted and shown again to who can change it; new webhooks start with the fields `phone` and `name`
- AD-125 - What an action answers is a toast in the top layer (`useToast` of `@superbaileys/ui`), never a line that moves the page; errors of a form stay beside it
- AD-128 - The bot's first message of a run leaves at least 5 s after the customer's, as a planned `bot.say`, so the Business app's greeting comes first; not in groups, webhook runs or AI turns
- AD-131 - A store that is on sends sales and contacts unless an admin chose not to; that choice survives turning it off and on
- AD-132 - The buttons of a deal come from what the store has now: a reopened deal goes back to its link or order; saving is the main way to create one; won goes to lost at once
- AD-133 - A chat scrolls only its messages (`ChatScroll` of `@superbaileys/ui`): the box stays in place, new messages are followed, who scrolled up stays and gets "New messages"
- AD-134 - The AI decides only by the current service: what was said before a resolve, or answered before a person let the bot back in, is a block of quotes, never a turn; a bot that closes its own service adds a summary to it
- AD-136 - A flow going round says a message once for each customer message and then waits at the AI step; an AI that comes back with something new to do goes on
- AD-140 - An AI agent knows a store's product by its public data and the stock as yes or no for one quantity a turn; the store rules the list price when an answer is checked
- AD-144 - Settings: one subject is in one place (the default brand is picked in Brand and domain); on a workspace's domain Platform only shows the way to the main address, never opens
- AD-150 - A bot sends the photo of a store's product as a message of its turn, before the texts: only a photo of what the store sells now, made ready while the tool runs, up to 3 an answer
- AD-141 - A store product's name comes with the store's current photo (`ProductPhoto`), opened from the store's address and never stored; an order's line gets it only when its name and variant leave no doubt
- AD-143 - A sale made in the store's panel is of the user its seller is linked to: by the e-mail of the store's list (`GET /team`), or by an admin, whose choice wins
- AD-149 - An online store sells in the platform's currency, any of the 12: compared on every read, held while the store is on; an order keeps its own; in another currency its sales start over
- AD-151 - A workspace has its own AI connections, managed by its admins and used only there; `workspace_ai_connections` stays the one list of who may use what; they reach public addresses alone, whatever `AI_PRIVATE_HOSTS` says
- AD-152 - Knowledge base by meaning, opt-in per workspace: embeddings from an AI connection, kept beside each passage and compared in Node (no pgvector), joined with the word search, which goes on alone when the provider fails
- AD-153 - Continuous service, per flow: silence or the limit closes the service instead of calling a person, the bot answers whoever comes back, and the AI's summary goes at the head of the quoted history; a limit of messages a day stops two robots
