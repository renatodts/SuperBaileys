# apps/api

Fastify REST api plus Server-Sent Events for the panel, the only process that migrates the
database (on boot), runs ffmpeg and serves media. Also home of the operator CLIs `pnpm accounts`
and `pnpm wa`. Browsers never reach it directly: the web app proxies `/api/*` (AD-017).

## Entry files

- `src/main.ts` - boot: config, migrations, runtime role, connections, `buildApp`
- `src/app.ts` - `GET /health` and route registration
- `src/routes.ts` - auth, CSRF hook, error handler, inbox routes, `InboxDeps`
- `src/search-routes.ts` - the search of the inbox: by POST, because an address ends in a log; `src/search-index.ts` - its index, built in the background after the start (AD-146)
- `src/session.ts` - cookie, `authenticate`, login throttle, host pin (white-label); `requestAccess` is the only way to a request's access: a workspace's domain gives that workspace alone (AD-100)
- `src/main-address.ts` - where the platform opens, told to the super-admin on a workspace's domain (AD-144)
- `src/flow-guard.ts` - `assertWorkerReads`: every route that stores a flow calls it after the write (AD-107)
- `src/<area>-routes.ts` - one file per area: accounts, inbox-tools (quick replies, who is viewing, typing watch, AD-075; the attendant's own typing, AD-078), department (departments, panel presence, AD-076), ai, ai-connection (the platform's on the owner pool, a workspace's own under RLS, AD-151), ai-admin, ai-mcp (MCP servers, global MCP, hidden items), bot, branding, builder (turns, apply, undo, AD-065; one turn with its writers, checks and token budget is `src/builder-turn.ts`, AD-130), contact-tools (starting a conversation, the photo; they ask the gateway, AD-080), crm, panel (who manages the brand and domain of `/account` or `/account/workspaces/:id`, shared by branding and domain, AD-100), domain (AD-067; its DNS and HTTPS lookups in `src/domain-net.ts`), http (credential vault and Test of an HTTP step, AD-066), hook (webhooks and their public receiver, without session or CSRF header, AD-070), kb (knowledge base), media, sales, store (the workspace's online store and a deal's products; the store is read outside any transaction, AD-088; the photos of its products come from a short copy in Redis, AD-141), order (the store's orders and their public signed receiver, without session or CSRF header, AD-090), feed (what changed, read by the store with its key, AD-092), store-event (the page of events and "Try again", AD-093), transcription, privacy (erasing a person, the ZIP of their data in `src/person-zip.ts`, requests; AD-113)
- `src/realtime.ts` - `GET /events` SSE hub fed by Redis `rt:events`
- `src/ai-tools-exec.ts`, `src/ai-web-io.ts` - the editor's Test chat runs the same AI tools as the worker
- `src/ai-mcp-test.ts` - MCP tools in Test: read-only workspace tools for real, the rest simulated (AD-052)
- `src/updates.ts` - the newest published version and what breaks on the way to it, read from GitHub and kept an hour in Redis (AD-126)
- `src/ffmpeg.ts` - voice note, audio, video and sticker conversion
- `src/pdf-text.ts` + `src/pdf-text.mjs` - PDF text in a child process under `ulimit -d` (AD-053); the `.mjs` is copied to `dist/` by tsup
- `src/cli/` - `accounts.ts`, `wa.ts` (owner connection, same `@superbaileys/db` functions as routes)

## Rules that bind it

- AD-017 - browsers only via the web proxy; non-GET needs `x-sb-csrf: 1`
- AD-018, AD-024 - every route resolves `TenantContext` and reads through `withTenant`; 404 invisible, 403 forbidden
- AD-016 - publish ids-only realtime events after the commit
- AD-021 - ffmpeg only here, bounded by `FFMPEG_TIMEOUT_MS` / `FFMPEG_CONCURRENCY`; video and stickers have one slot each (AD-077)
- AD-053 - PDF parsing only in the child process (memory cap, 20 s, one at a time), never in the api process
- AD-025 - audit row in the same transaction as the change
- AD-034, AD-038 - outbound AI calls only through `@superbaileys/ai`; AD-137 - both AI tests answer with `runBotTurn`, as the worker does
- Index and full text: [decisions](../../docs/decisions.md)

## How a route looks

Parse with zod (`invalid_request` 400), wrap with `authed`, run the rule from `@superbaileys/db`
inside `scoped(auth, tx => ...)`, throw `InboxError(status, code)` for refusals, publish realtime
after the commit. Copy `src/sales-routes.ts`. Details: [backend patterns](../../docs/patterns/backend.md#a-new-api-route).

## How to test it

- `pnpm --filter @superbaileys/api test` (or `... test test/<file>.test.ts`); needs `pnpm infra:up`
  (Postgres, Redis, S3; CI sets `TEST_DATABASE_OWNER_URL`, `TEST_REDIS_URL`, `TEST_S3_ENDPOINT`)
- Tests build the app with `buildApp` and call it with `app.inject`; one file per area in `test/`
- ffmpeg must be on the PATH for media tests

## Do not

- Do not put an outcome rule in a route: it belongs in `packages/db/src/<topic>.ts`
- Do not log request bodies, message text or a failed query's parameters (AD-006)
- Do not publish the api port in compose or Coolify (AD-017)
- Do not add an audit action without its sentence in `apps/web/lib/accounts.ts` `auditSentence`
