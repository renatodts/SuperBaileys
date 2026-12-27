# apps/worker

BullMQ consumers. It turns the gateway's WhatsApp events into stored conversations and messages,
runs bots (flow steps, timeouts) and AI chat turns, transcribes audios, queues media fetches and sends, and
expires what timed out. Rules stay in `@superbaileys/db`; this app wires queues to them.

## Entry files

- `src/main.ts` - boot, workers, logging of ids only, health server on `PORT` (3002)
- `src/wa.ts` - consumers of `wa-session-status`, `wa-inbound`, `wa-group-inbound`,
  `wa-message-update`, `wa-group-update`, `wa-history-inbound`, `wa-send-expiry`, `bot-events`
  (incl. `bot.say` of planned bot messages, AD-059, and `bot.enter`, a department's bot starting, AD-095), `wa-media-expiry`
- `src/bot-ai.ts` - consumer of `bot-ai`: calls a model for AI turns; also `bot.mcp`, the deferred
  MCP writes of a committed planned turn (AD-072), and the fill of a deal step's AI fields (AD-073)
- `src/bot-summary.ts` - `bot.summary` of the same queue: the summary of a service a bot closed by itself (AD-153)
- `src/bot-mcp.ts` - MCP tools of an AI turn: one session per server, write ledger, global daily limit (AD-052)
- `src/inbox-distribute.ts` - scheduled `inbox-distribute` sweep: asks the bots of departments to start (AD-095), then round-robin of the departments (AD-076)
- `src/store-send.ts` - scheduled `store-send` sweep: won deals, what became of the messages the store asked for, then who bought, to the workspaces' stores, with leases and waits (AD-089, AD-092); `src/store-check.ts` - `store-check` sweep: the orders a store did not tell, its team every hour (AD-143), and the 30 days of the events (AD-093); `test/serve-store-send.ts` runs these two alone for the browser tests
- `src/tag-similar.ts` - scheduled daily `tag-similar` sweep: stores the pairs of similar tags (AD-083)
- `src/privacy.ts` - scheduled `privacy` sweep: deletes from S3 the files an erasure left, twice, empties the numbers somebody removed (`src/number-removal.ts`, AD-148), then applies each workspace's time to keep once a day (AD-113)
- `src/bot-hooks.ts` - consumer of `bot-hooks`: starts a webhook's flow, or asks for a number lookup first (AD-070)
- `src/bot-http.ts` - consumer of `bot-http`: the call of an HTTP step, per-workspace limits (AD-066)
- `src/kb-index.ts` - consumer of `kb-index`: cuts old documents again and makes the vectors of the knowledge base (AD-152)
- `src/transcribe.ts` - consumer of `transcribe`: sends a stored audio to the workspace's AI connection (AD-046)
- `src/ffmpeg.ts` - audio to MP3 for presets with `transcribeAs: 'mp3'` (ffmpeg in the worker image, AD-056)
- `src/images.ts` - a stored photo to a small JPEG for an AI turn, within a time limit and with no file left (AD-096)
- `src/product-photo.ts` - the store's photos an AI answer takes along: downloaded, made a JPEG and stored in 10 s for all (AD-150)
- `src/system.ts` - consumer of `system` (health ping from the api)

## Rules that bind it

- AD-013 - inbox consumers run with concurrency 1 (order inside a conversation)
- AD-014 - inbound and update jobs are retried: every consumer is idempotent
- AD-005 - no BullMQ Pro features
- AD-019 - received media: the worker queues `wa.media.fetch`, the gateway downloads
- AD-043 - groups on their own lane; group media is queued only when an agent asks
- AD-045 - history on its own lane: never the bot, never a media fetch, no read receipt
- AD-032, AD-033, AD-036, AD-038, AD-052, AD-066, AD-070, AD-073 - bot entry, runs, AI turns, tools, MCP, HTTP and deal steps
- AD-046 - transcription: 2 in flight per workspace, a timeout retried once, an AI turn waits for a pending audio
- AD-096 - photos of an AI turn: read outside any transaction, never logged; one that is not ready keeps its marker
- AD-137 - the check of an AI answer: its calls are rows of source `check`, outside the caps of calls; the job returns its status and counts, never its texts
- AD-056 - Mistral transcriptions are converted to MP3 first; a refusal logs the HTTP status and the provider's redacted message (at most 200 characters)
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/worker test`; needs Postgres and Redis (`pnpm infra:up`)
- Tests call the `process*` functions with a test database (`@superbaileys/db/testing`) and a
  realtime recorder; AI tests point the client at a local fake server
- A retry is a test case: process the same job twice and assert one side effect

## Do not

- Do not log message text, contact data or model output (AD-006)
- Do not raise concurrency of an inbox consumer without per-conversation locks (AD-013)
- Do not call a model from any queue but `bot-ai`, `transcribe` and `kb-index`
- Do not enqueue an internal row (note or history line) to WhatsApp (AD-015)
