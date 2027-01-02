# packages/db

The schema (Drizzle), the migrations, tenant isolation (row level security), the runtime role and
every domain rule: inbox, accounts, CRM, sales, bots, AI. The api routes, the worker and the CLIs
all call these functions, so a rule is written once and tested here.

## Entry files

- `src/schema.ts` - every table; `migrations/` - generated SQL plus hand-written RLS/FK files
- `src/tenant.ts` - `withTenant(db, { workspaceIds }, fn)` (request path; the policies `<table>_workspace` read only the ids) and `withSystem(ownerDb, fn)` (instance work)
- `src/roles.ts`, `src/migrate.ts`, `src/rls-coverage.ts` - runtime role, migrations, RLS gap finder
- `src/accounts.ts` - workspaces, members, invitations, `audit()` rows; limits of numbers and users are of each workspace (`workspaces.limits`), checked with the workspace locked
- `src/account-list.ts` - every account of the installation and one's access and numbers, for the super-admin (owner connection)
- `src/inbox.ts` - conversations, messages, `InboxError`; `src/wa.ts` - numbers and WhatsApp events
- `src/search.ts` - the search of the inbox: people, contacts and messages, the last through `search_messages()`, never a plain `@@`, which row level security keeps from the index; `src/search-index.ts` - builds that index after the api starts; `src/excerpt.ts` - the piece of a text around the words (AD-146)
- `src/mode.ts` - the installation's operation mode and what it refuses to add (AD-111); take its lock before any row lock; `src/currency.ts` - its currency, which stays while a store is on (AD-121, AD-149): pass `getCurrency(tx)` to whatever reads or words an amount
- `src/branding.ts` - brand of a workspace and the default one, of the platform (`instance_settings.branding`), the host pin, and the domains of organizations from v0.1.0 that wait for a workspace (AD-026, AD-100); `src/powered-by.ts` - whether the branding of SuperBaileys itself shows (AD-154); `src/workspace-domains.ts` - domains of workspaces: claim, DNS and HTTPS results, the edge's permission (AD-067)
- `src/onboarding.ts` - what a person already saw of the welcome or answered to the star invitation, and the first steps of the workspaces they manage (AD-117)
- `src/groups.ts` - WhatsApp groups, participants, sender names, mention names for the chat list preview (`previewMentions`, same token rule as the timeline chips), which group media waits for a click (AD-043)
- `src/history.ts` - synced history batches, the older-history request state and anchor (AD-045), the number's history counters and `historyProgressOf` (AD-047)
- `src/knowledge.ts`, `knowledge-chunks.ts` (cut by subject; a change of the rules raises `CHUNKER_VERSION`), `knowledge-vectors.ts`, `knowledge-search.ts` (the choice, the work in the background, the search) - knowledge base (AD-053, AD-152)
- `src/transcription.ts` - per-workspace transcription setting, `payload.transcript` states, queueing, audio budget, the AI turn's audio wait (AD-046)
- `src/special.ts` - what a bubble gets of a special message, and one vote per voter (AD-081)
- `src/quick-replies.ts`, `signature.ts`, `viewing.ts` - saved answers, the attendant's signature, who may watch a conversation (AD-075) and where an attendant's typing goes (AD-078)
- `src/departments.ts` - departments, what one feeds and the round-robin sweep `distributeDepartments` (AD-076); every human owner change must go through `setOwner` (`inbox.ts`), which keeps its memory
- `src/contacts.ts`, `contacts-csv.ts`, `phone.ts` - CRM; `src/pipelines.ts` - funnels, their default and stages; `src/deals.ts` - the board and deals; deal fields are the field functions of `contacts.ts` with `on: 'deal'` (AD-082); `src/bot-deal-data.ts` - the one reading of the owner, date and fields a bot or the AI gives a deal (AD-107)
- `src/stores.ts` - a workspace's online store and its sealed secrets; `src/deal-items.ts` - the store's products on a deal, whose sum is the deal's value (AD-088)
- `src/deal-terms.ts` - discount, shipping and money received; `src/deal-sales.ts` - the row of a won deal that is the outbox to the store, its answer and its link (AD-089). The trigger `track_deal_sale` is the only writer of its version: a new column the store sees goes in the trigger's shape. Lock order: deal, its store, its sale
- `src/store-sales.ts` - sales the store's panel makes, changes and gives up, one for each `requestId`; `src/store-panel-users.ts` - who the store's people are here, by its list or by an admin, and the owner of their sales (AD-143), under the lock of a sale; `src/deal-create.ts` - the one insert of a deal by a person or by the store's panel, with its products, terms, fields and result, one for each form (AD-099, AD-104)
- `src/store-messages.ts` - messages the store's panel asks for: one for each `requestId`, by which number, and what became of it, which only the trigger `messages_store_status` writes; `src/store-people.ts` - the contact of an order or of a request (AD-098)
- `src/store-contacts.ts` - who bought, as the store must know them: the trigger function `track_store_contact` is the only writer of a version; `hearPanel` and `applyPanel` keep the domain of the conversation address (AD-097); `src/store-feed.ts` - what the store reads again and the only giver of positions; `src/store-outbox.ts` - waits and failures of both outboxes (AD-092)
- `src/store-check.ts` - the daily check of a store's orders: who is due, its point, how it ends; `src/store-events.ts` - the only writer of `store_events` (ids and codes only, no key to `stores`), its page and "Try again" (AD-093)
- `src/closed-sales.ts` - what a contact bought, and what a workspace sold: closed deals and orders in one paged list (AD-108); `SALE_STATES` and the one SQL expression of the state, read by the rows, filters, counts and month (AD-112)
- `src/store-orders.ts` - orders the store tells: receiving a version, finding or making the contact, linking by hand, the lists (AD-090). Lock order: store (shared), contacts of the workspace, order
- `src/contact-names.ts` - names WhatsApp sends apart from messages, completing a contact from them, and `customerName`: use it, not `contacts.name`, for anything a customer, the AI or another system reads (AD-087)
- `src/contact-merge.ts` - likely duplicates and joining two contacts; `src/merged.ts` - the ids a merge left, read by ingest, groups and webhooks (AD-079). A new table that points at a contact or conversation is repointed there
- `src/person-data.ts` - everything of a person for the copy, read in pages; `src/privacy-requests.ts` - requests with their deadline, the workspace's details and who receives data (AD-113). A new system that contact data goes to is added to `recipientsOf`
- `src/erasure.ts` - erasing a person everywhere, and the files left to delete; `src/person-keys.ts` - who was erased, as keyed hashes that ingest, names, groups and orders ask before storing (AD-113). A new place that holds something of a contact is erased there and seeded in `test/erasure.test.ts`
- `src/number-removal.ts` - removing a WhatsApp number with its history: the request, the batches and the end (AD-148). Whatever lists or finds a number, or something of its conversations, filters with `isKept` of `src/wa.ts`
- `src/retention.ts` - how long a workspace keeps data: what is due, its preview and the daily work; `src/ai-off.ts` - who is out of the AI, asked before anything goes to a model: a new use of AI asks it too; `src/erase-account.ts` - the operator's end of a workspace or a user (AD-113)
- `src/tag-suggestions.ts` - tags the AI suggests, applying them, joining two tags; `src/tag-similar.ts` - when two names look alike (AD-083). A new place that stores a tag id is repointed in `mergeTags`
- `src/start-conversation.ts`, `contact-photo.ts` - a conversation started from a contact and its loose WhatsApp id, the photo's bookkeeping (AD-080); `src/field-values.ts` - custom field types and how a value is read, reuse it for any new field
- `src/bot.ts`, `bot-agents.ts`, `bot-ai.ts` - bots (`readsImages` in `src/ai.ts` says whose turns carry photos, AD-096); `endRun` is the only place a run leaves a conversation waiting and puts it in the flow's department (AD-094); `servingBot` says which bot serves a conversation, `src/department-bot.ts` - the bot of a department: its entries, limit and what is due (AD-095); `src/flow-layout.ts` - canvas block positions (AD-063); `src/builder.ts` - the bot builder's catalog, trial, apply and undo (AD-065); `src/http-credentials.ts` - the credential vault, `src/bot-http.ts` - the turn of an HTTP step (AD-066); `src/bot-deal.ts` - the one insert of a bot's deal and the deals of a turn, `src/bot-deal-ai.ts` - the AI fill of a deal step (AD-073); `src/bot-webhooks.ts` - webhooks, their calls and starts (AD-070); `src/bot-reports.ts` - bot reports (AD-050); `src/bot-say.ts` - "Simulate an attendant": plan, guard, cancel of planned bot messages (AD-059); `src/bot-pending.ts` - a planned turn's pending actions, their commit and drop, re-evaluation cap (AD-072); `src/group-bots.ts` - bots in groups (AD-044); `src/ai.ts`, `ai-crm.ts`, `ai-skills.ts`, `ai-tools.ts` - AI (`ai-crm.ts` also AI notes, AD-051); `src/ai-mcp.ts` - MCP servers, agent picks, hidden global items, one turn's MCP tools; `ai-mcp-turn.ts` - the turn check and write ledger before an MCP call (AD-052); `src/knowledge.ts` - knowledge base documents, chunks, `searchForm` and `searchKnowledge` (AD-053)
- `src/bot-summary.ts` - the summary of a service a bot closed by itself: what it reads, where it is stored, the newest one (AD-153); `closingOf` in `src/bot.ts` is the only place that says a run closes its service
- `src/service-border.ts` - where the current service of a conversation begins and which messages came before it (AD-134): a new use of a conversation by AI asks it
- `src/bot-variables.ts` - what a flow gets from outside (webhooks, flows that lead to it) and the check of a save (AD-118); a fixture that saves a flow before its source exists passes `{ checkVariables: false }`
- `test/helpers.ts` - exported as `@superbaileys/db/testing`: a fresh database per test file, copied from a template; `test/global-setup.ts` builds it first

## Rules that bind it

- AD-003 - every table of a workspace has `workspace_id`, forced RLS and policies that
  check `app_workspace_visible`; `findRlsGaps` must stay empty
- AD-018, AD-024 - tenant context and manage scope
- AD-025 - `audit_log` append-only, actions `<entity>.<verb>`
- AD-028, AD-029, AD-032..AD-038, AD-043..AD-047, AD-050..AD-053, AD-059..AD-061, AD-063, AD-065..AD-067, AD-069, AD-072, AD-073, AD-074, AD-075, AD-076, AD-079, AD-080, AD-081, AD-082, AD-087, AD-088, AD-094, AD-095 - the rules of each area
- AD-137 - a cap of model calls counts with `countedCalls()`, which leaves out the check of an answer
- Imports only `@superbaileys/ai/rules` from the AI package, never its client (no undici in the worker or gateway bundle), and only types from `@superbaileys/store/contract`
- AD-151 - an AI connection is the platform's or of one workspace: `openConnection` in `src/ai.ts` is the only opener of a key and says whether it may reach private hosts
- AD-138 - connections read `public` alone; `runMigrations` locks every table, `wa_auth_keys` first
- Index and full text: [decisions](../../docs/decisions.md)

## How to change it

New table or column: edit `src/schema.ts`, run `pnpm db:generate`, then add a hand-written
migration for RLS, policies, composite tenant FKs and CHECKs (copy `migrations/0021_ai_tools_rls.sql`).
Details: [backend patterns](../../docs/patterns/backend.md#a-new-table).

## How to test it

- `pnpm --filter @superbaileys/db test`; needs Postgres (`pnpm infra:up`); 4 files run at a
  time, each on a copy of one migrated template (AD-114). They share the cluster-wide app role, whose
  password is `testAppPassword1` in tests: never change it in a test
- Each rule has its test in `test/<area>.test.ts`, both sides of every filter and limit

## Do not

- Do not use the owner connection on a request path (it bypasses RLS)
- Do not let `detail` of an audit row hold tokens, codes, passwords or message text
- Do not edit a migration that already ran in production: add a new one
