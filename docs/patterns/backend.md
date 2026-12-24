# Backend patterns

How to add the usual backend pieces the way the codebase already does them; each names the file to copy and the decision behind it.

| Section                                                     | What                                      |
| ----------------------------------------------------------- | ----------------------------------------- |
| [Where a rule lives](#where-a-rule-lives)                   | `packages/db` first                       |
| [A new api route](#a-new-api-route)                         | session, tenant, parse, errors            |
| [A new table](#a-new-table)                                 | schema, migration, RLS, FKs               |
| [A new queue or job](#a-new-queue-or-job)                   | contract, options, idempotency            |
| [Realtime events](#realtime-events)                         | ids only, refetch                         |
| [Audit rows](#audit-rows)                                   | one row per change, sentence in the panel |
| [Lists and paging](#lists-and-paging)                       | cursor with a tie-break                   |
| [Config, secrets and logs](#config-secrets-and-logs)        | env vars, encryption, redaction           |
| [A new package or dependency](#a-new-package-or-dependency) | workspace and bundling                    |

## Where a rule lives

Every rule that changes an outcome (who may, what is stored, filters, sorting, counting, limits)
is a function in `packages/db/src/<topic>.ts`, taking a transaction (`Tx`) and the actor. The api
route, the worker and the CLI call the same function (Renato asked for shared logic in
05-accounts). Pure logic with no database goes to `packages/bot-engine` or `packages/ai`. Copy:
`packages/db/src/deals.ts` (rules) and `packages/db/test/deals.test.ts` (tests).

## A new api route

Copy `apps/api/src/sales-routes.ts`. The shape:

1. zod schema for params, query and body (`.strict()` for bodies); a failed parse is
   `InboxError(400, 'invalid_request')`.
2. Wrap the handler with `authed(...)` (401 without a session) and run the rule inside
   `scoped(auth, (tx) => rule(tx, auth.actor, ...))`, which opens `withTenant` with the session's
   `TenantContext` (AD-018). Master management routes use the manage scope (AD-024).
3. Refuse with `throw new InboxError(status, code)`: an id the caller cannot see is 404
   `not_found`; one they see but may not act on is 403. Codes are snake case English; the web maps
   each to a text in the person's language (`apps/web/lib/<area>.ts` `<area>ErrorText`). Any other
   text written for the panel goes out with a code and its values, never alone (AD-084).
4. The error handler answers `{ error: code, ...detail }`; never a stack or a query.
5. Non-GET routes need the `x-sb-csrf: 1` header (hook in `routes.ts`, AD-017): nothing to add.
6. After the commit, publish a realtime event (below). Register the file in `routes.ts`.
7. Test in `apps/api/test/<area>-api.test.ts` with `app.inject`, including 401, 403, 404 and a
   second workspace that must not see the row.
8. A route that spends a provider call is limited after the access check: `withinRate` (a
   fixed window per minute; check the narrowest key first, as the models list does per user,
   then per workspace) and, for calls that can run long, `takeSlot` from `@superbaileys/shared`
   (in-flight slots that free themselves after a lifetime longer than the slowest call; never a
   bare `INCR` counter, which leaks on a crash).

## A new table

1. Add it to `packages/db/src/schema.ts` with `workspace_id` when it belongs to a
   workspace, then `pnpm db:generate` for the drizzle migration.
2. Add a hand-written migration after it for what drizzle-kit does not emit: `ENABLE` and
   `FORCE ROW LEVEL SECURITY`, the tenant policy (workspace tables call `app_workspace_visible`),
   composite tenant foreign keys (`(id, workspace_id)`), CHECK constraints, grants. Copy
   `packages/db/migrations/0021_ai_tools_rls.sql`.
3. `findRlsGaps` (`src/rls-coverage.ts`) must stay empty: its test fails on a table with
   `workspace_id` and no forced RLS or policy (AD-003).
4. Instance-level tables (no tenant) are read through `withSystem` on the owner connection and
   usually only readable by the runtime role (REVOKE in `src/roles.ts`).
5. Migrations run while the previous release still serves (AD-030): add first, remove in a later
   release; never edit a migration that already ran. One that changes or removes what the version in
   production uses passes `pnpm compat:check` before it merges (AD-138). One that changes, drops or removes
   data on purpose adds its line to `infra/images/update-accepted.txt`, or the version tag fails (AD-147).

## A new queue or job

1. Name and zod payload schema in `packages/shared/src/<area>.ts`, with an `enqueue*` helper that
   validates before adding (AD-008). Per-number work uses a `<name>-<numberId>` queue consumed by
   the gateway holding the lock (AD-009).
2. Options: `removeOnComplete: true`, `removeOnFail: { age: 86400 }` (AD-011); a job that is the
   only copy of customer data retries like `WA_EVENT_JOB_OPTIONS` (AD-014).
3. The consumer is idempotent: a retry or a duplicate changes nothing twice. Use a deterministic
   `jobId` and re-check state under a row lock before acting (copy `applyAiTurn` in
   `packages/db/src/bot-ai.ts`). Test it by processing the same job twice.
4. Order inside a conversation comes from concurrency 1 (AD-013); open-source BullMQ only (AD-005).
5. Add the queue to `docs/architecture.md#queues` (`pnpm docs:check` fails otherwise).

## Realtime events

After the transaction commits, publish `{workspaceId, kind, ...ids}` with
`publishRealtime` (`packages/shared/src/realtime.ts`) on Redis `rt:events`. Ids only, never
names, phones or text (AD-016). A new `kind` goes into `realtimeEventSchema`; the screen that shows
the data listens and refetches. A failed publish never fails the request (routes catch it).

## Audit rows

Every configuration or account change writes one `audit()` row in the same transaction
(`packages/db/src/accounts.ts`), action `<entity>.<verb>` (AD-025). `audit()` drops `detail` keys
matching token, code, password or hash; still never put secrets or message text there. Put in
`detail` what the sentence needs (a name, `from`/`to`). Add the sentence, in both
languages, to `auditSentence` in `apps/web/lib/accounts.ts`; `apps/web/test/audit-sentences.test.ts` fails on an
action without one.

## Lists and paging

Lists return a page plus `nextCursor` (or a `page` number for board columns). Sort by a
timestamp and the id as a tie-break, and compare the cursor in the database, not in JavaScript
(timestamps have microseconds; a page boundary once skipped rows, 05-accounts review F3). Copy
`listAudit` in `packages/db/src/accounts.ts`. Filters and counts are rules: test both sides.

## Config, secrets and logs

- New env var: add it to the process schema in `packages/config/src/env.ts` and read it only via
  `loadConfig` (AD-008); then `.env.example` (a config test compares them), `docker-compose.yml`,
  the Coolify apps (AD-030) and the [self-hosting guide](../self-hosting.md). See [side effects](../side-effects.md#checklist).
- Logs only through `createLogger`; log ids, codes and counts, never message text, contact data,
  keys or a failed query's parameters (AD-006).
- A stored secret is encrypted with `createSecretCipher(APP_SECRET, '<table>/v1')`
  (`packages/db/src/wa-crypto.ts`, AES-GCM over HKDF). Pick a new `info` per use; changing
  `APP_SECRET` makes every such value unreadable (AD-010, AD-034).
- Outbound HTTP to a user-typed URL goes only through `packages/ai` and its guard (AD-034).

## A new package or dependency

Workspace packages are `@superbaileys/<dir>`, consumed as TypeScript source with no build step;
apps bundle them with tsup and list workspace deps as devDependencies and third-party runtime
deps in the app (AD-008). Pin a dependency whose behaviour the product relies on exactly
(`baileys`, `@playwright/test`). Check that a new import does not pull a network client into the
worker or gateway bundle (`packages/db` imports only `@superbaileys/ai/rules`). A new folder under
`apps/` or `packages/` needs an `AGENTS.md` and a mention in `docs/architecture.md`.
