# AI review follow-ups (13-ai-agents notes)

**Approved**: 2026-12-21 - product-owner proxy (answered in Portuguese before AD-041; translated): "APPROVED, with conditions: 1. Rate limit: reuse the existing `withinRate` in `ai-routes.ts` (keys `ai:models:user:<id>` and `ai:models:agency:<id>`), no second fixed-window mechanism. 2. Redaction tests: include a negative case of a key with hyphens and short segments (e.g. `abcd1234-efgh5678-...`), redacted or recorded as an accepted risk. 3. Assumptions: record that a third-party UUID-shaped string that is not the connection's own key passes unredacted, and that this is accepted." Conditions 1 and 2 are criteria 8 and 7; condition 3 is moot after the break-the-plan round: UUIDs are now replaced (stricter than the proxy accepted). (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Side effects check:** all 18 rows walked against `a2c447e..HEAD` - applied: access (limit after the 404/403 checks, api test with a second agency), error texts (`models_rate_limited` in `aiErrorText`), screen and copy (one line under the model field, no new control), docs, deploy; no table, migration, queue, realtime, env var (`AI_TIMEOUT_MS` read only), audit, contact data, log line, dependency, WhatsApp behaviour or paid service - gap found and fixed: the api `timeoutMs` reaches the routes through `InboxDeps.ai.timeoutMs` (absent in tests = the 300 s maximum)
**Docs check:** re-read `packages/shared/AGENTS.md` (entry `src/slots.ts` added), `packages/ai/AGENTS.md` (errors line), `apps/api/AGENTS.md`, `apps/worker/AGENTS.md`, `apps/web/AGENTS.md`, `docs/patterns/backend.md` (route step 8: `withinRate`, `takeSlot`), `docs/architecture.md` (no queue change) - `pnpm docs:check` green
**Review:** sent at c4baec4 - fresh reviewer sub-agent on `a2c447e..c4baec4`
**Fix pass:** done - finding 1 not a bug: bot-turn calls are capped at `AI_BOT_TIMEOUT_MS` (30 s) whatever `AI_TIMEOUT_MS` says, so 240 s covers the worst turn (comment added); findings 2-4: the models test asserts the agency counter is 30 after the refusals and that a limited user still gets 404 for an unknown id, the redaction test lists the plan's exact strings; 5-7 recorded under Assumptions; 8 noted in `packages/shared/AGENTS.md`
**Break the plan:** round 1 - critical: 0 - high: 2 - H1 add-then-count lets a burst refuse every call: one Lua script prunes, counts, then adds (criterion 1); H2 `ZADD` on the old string counters answers WRONGTYPE during the deploy: new key names (criterion 5); medium: Redis `TIME` instead of each instance's clock, the worker test that seeds the counter, user limit checked before the agency counter is touched, the editor reads `ApiError.code`; low: exact redaction rule with test rows (UUID and grouped keys replaced, all-letter mixed-case keys too), key expiry = largest score, `::ffff:0:0/96` added (criteria 1, 5-10)

## Problem

The review of 13-ai-agents (`.specs/features/13-ai-agents/plan.md`, review notes) left five
notes, queued by Ingest as the dashboard Backlog item `review13`. Two are already closed on `main`:

| Note                                                                    | Status on `main` (a2c447e)                                                                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| NAT64 / IPv4-compatible IPv6 not blocked by the URL guard               | closed by 18-ai-tools review finding 7 (`packages/ai/src/guard.ts`: `64:ff9b::/96`, `64:ff9b:1::/48`, `2002::/16`, `::/96`)    |
| `@superbaileys/db` imports `@superbaileys/ai` (worker loads the client) | closed by 563dad2: db imports only `@superbaileys/ai/rules`, which never loads `undici` (`packages/ai/test/boundary.test.ts`)  |
| In-flight slot TTL (90 s) shorter than `AI_TIMEOUT_MS` (up to 300 s)    | **open** - and every attempt refreshes the TTL, so a counter leaked by a restart never clears while the company keeps retrying |
| Secret redaction also hides long model ids and request ids              | **open** - "gpt-4o-mini-2024-07-18" in a provider message becomes `•••`                                                        |
| `GET /ai-connections/:id/models` has no rate limit                      | **open** - any company admin can make unbounded provider calls                                                                 |

Who pays: masters and company admins testing agents (a wrong `test_busy`, unreadable model-not-found errors) and the instance, whose outbound calls a company admin can multiply. MCP
(next in the AI line) opens more network access, so the guard work lands first.

When this ships: an in-flight slot always frees itself after the longest call it can cover, even
after a crash; a provider message keeps model ids readable while keys stay hidden; listing models
is rate-limited per user and per agency. Request ids such as UUIDs and `req_...` stay hidden
(they look like keys); only model-id-shaped text becomes readable.

## Must never

| Must never                                                           | Mechanism                                                                                    | Criterion |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------- |
| A 4th AI test call in flight for a company (`TEST_IN_FLIGHT` = 3)    | one Lua script prunes, counts and adds atomically on Redis time; no counter to go below 0    | 1, 2      |
| A slot expires while its call can still be running                   | member lifetime = loop deadline + `AI_TIMEOUT_MS` + 60 s                                     | 3         |
| A deploy breaks AI tests or bot turns                                | new key names, no WRONGTYPE against the old string counters                                  | 5         |
| A key-like string reaches the UI or a log through a provider message | the connection's own key is always replaced; the heuristic keeps only identifier-shaped runs | 6, 7      |
| Unbounded provider calls from the models list                        | fixed-window limits per user, then per agency, before any call                               | 8, 9      |

## Criteria

1. WHEN a call takes an in-flight slot THEN one Lua script SHALL, atomically and with `now` from
   Redis `TIME`: remove members whose expiry score has passed, and IF fewer than the limit remain
   add one member (random id, score = now + lifetime) and set the key's expiry to its largest score;
   ELSE add nothing and refuse. 6 concurrent takes with limit 3 and none in flight SHALL admit
   exactly 3.
2. WHEN the call ends, successfully or not, THEN its member SHALL be removed; releasing twice SHALL
   be harmless and SHALL NOT free another call's slot.
3. The api's agent-test and flow-test slots SHALL live `TURN_LIMITS.deadlineMs + AI_TIMEOUT_MS +
   60 s` (180 s with the default 60 s timeout, 420 s at 300 s); the worker's bot-turn slot SHALL use
   the same helper with its current 240 s lifetime (same bug class, same fix).
4. A slot leaked by a crash SHALL stop counting once its lifetime passes, even while the company
   keeps trying (no refresh of other members' expiry).
5. The slots SHALL use new key names (`ai:test:slots:<companyId>`, `bot-ai:slots:<companyId>`), so a
   string counter left by the release still serving never meets a sorted-set command (WRONGTYPE).
   The worker test that seeded the old counter is rewritten: 2 live members make the turn wait;
   after a turn the set is empty.
6. `redactProviderMessage` SHALL still replace the connection's key wherever it appears and `sk-`,
   `rk-`, `pk-` tokens. Every other run of 20+ characters of `[A-Za-z0-9+/_=.:-]` SHALL be replaced
   IF it contains `+` or `=`, or IF any of its segments (split on `-`, `_`, `.`, `:`, `/`) is
   longer than 12 characters and has a digit or both cases, or is 6+ characters and mixes letters
   and digits. Otherwise it is kept.
7. Unit tests SHALL show kept: `gpt-4o-mini-2024-07-18`, `claude-sonnet-4-5-20250929`,
   `meta-llama/Llama-3.3-70B-Instruct`, `mistralai/Mixtral-8x7B-Instruct-v0.1`,
   `anthropic.claude-3-5-sonnet-20240620-v1:0`, `gemini-2.5-flash`, `deepseek-ai/DeepSeek-R1`,
   `invalid_request_error`; and replaced: `AIzaSy...` (39 chars), `gsk_...`, `xai-...`,
   `tvly-...`, a 32-character hex key, a 32-character all-letter mixed-case key, a JWT, a UUID, and
   a grouped key `abcd1234-efgh5678-ijkl9012-mnop3456`.
8. IF a user has listed models 30 times in the current minute THEN
   `GET /ai-connections/:id/models` SHALL answer 429 `models_rate_limited` without calling the
   provider and without counting against the agency; ELSE IF the agency has listed 120 times in the
   current minute THEN the same 429. Both use the existing `withinRate` (keys
   `ai:models:user:<id>`, `ai:models:agency:<id>`). A test: user A makes 40 calls, user B of the
   same agency still gets 200.
9. The limit SHALL be checked after access (404/403 stay as today) and before the provider call.
   The agent editor's `loadModels` SHALL read `ApiError.code` and show `aiErrorText` of it (too
   many model lookups, wait a minute) under the model field, keeping it a plain text field;
   any other failure keeps today's text.
10. The URL guard SHALL also block the IPv4-translated range `::ffff:0:0/96` (`::ffff:0:a.b.c.d`)
    when the IPv4 address it carries is private (break-the-plan note 9, one line, same file).

## Side effects

| Item                                                                           | Applies? | Where                                                                                                                     |
| ------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| Access                                                                         | yes      | criterion 9: rate limit after the existing 404/403 checks; api test                                                       |
| Error texts                                                                    | yes      | `models_rate_limited` in `apps/web/lib/ai.ts` `aiErrorText`                                                               |
| Screen                                                                         | yes      | editor message under the model field (criterion 9); existing states, no new control                                       |
| Copy                                                                           | yes      | one new Portuguese line                                                                                                   |
| Logs                                                                           | no       | no new log line                                                                                                           |
| Env var                                                                        | no       | `AI_TIMEOUT_MS` read, not changed                                                                                         |
| Queue, table, migration, realtime, audit, contact data, paid service, WhatsApp | no       | -                                                                                                                         |
| Dependency                                                                     | no       | the helper uses the `ioredis` type already in api and worker                                                              |
| Docs                                                                           | yes      | `docs/patterns/backend.md` (in-flight slots), `packages/shared/AGENTS.md`, `packages/ai/AGENTS.md` if it states redaction |
| Decisions                                                                      | no       | follows AD-034/AD-036; no new AD                                                                                          |
| Deploy                                                                         | yes      | CI deploy job after push                                                                                                  |

## Slices

- **S1 slots** (criteria 1-5): `inFlightSlot(redis, key, limit, lifetimeMs)` in
  `packages/shared/src/slots.ts` (structural Redis type, no new dependency); api and worker use it;
  tests against the local Redis (concurrency, release twice, expired member stops counting).
- **S2 redaction and guard** (6, 7, 10): `packages/ai/src/errors.ts`, `guard.ts` + unit tests.
- **S3 models rate limit** (8, 9): `apps/api/src/ai-routes.ts`, `apps/web/lib/ai.ts`, editor; api test.

## Answers

- Scope from the backlog item `review13` notes (Ingest 2026-12-20): the 5 points, security first,
  check what 18-ai-tools fixed and do only the rest.

## Assumptions

- Per-user 30/min and per-agency 120/min are well above what the editor does (one list per
  connection change).
- Fixed windows allow up to 2x the limit across a minute boundary and use each api instance's
  clock for the bucket; accepted (same as the existing test limits).
- Accepted residual: an all-lowercase grouped key with no digits, or a key split into short
  single-case segments, is kept unless it is the connection's own key.
- A fine-tuned model id (`ft:gpt-4o-mini-...:org::A1b2C3d4`) is replaced whole, since its
  suffix mixes letters and digits; nearby `.` or `:` can join a replaced run. Accepted (review 5, 6).
- During the deploy, old and new instances count different keys (old string counter, new sorted
  set), so for up to the old 90 s / 240 s expiry a company can have up to 3+3 test calls and 2+2
  bot turns in flight. Short and self-healing; accepted (review 7).
- The 16-ai-step review notes (budget checked once per turn, etc.) are not in this item.
