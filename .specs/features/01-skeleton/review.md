verified_sha: d5ae35cba665964e1d52f0eb1e722bae171e44a0
fix_pass_sha: 53b890e9e2f4af6b5c6a80d3d8f3869dc67cb9b3

# Review: 01-skeleton

**Verdict: not ready.** The skeleton runs as the plan says. A production `docker compose up` brought all seven
services to healthy, web `/` showed every service "ok", and the api returned 503 with only redis
"error" when Redis was stopped. Two problems stop it:

1. `pnpm verify` is red at HEAD: lint fails.
2. One `## Must never` row is not enforced: the example `POSTGRES_PASSWORD` is accepted in production.

## Findings

1. **`pnpm verify` fails at HEAD: `pnpm lint` exits 1.** The request makes typecheck, lint, tests
   and build all green a gate for every feature, and Q3 says the local `pnpm verify` "é quem segura
   mesmo". Commit d5ae35c edited `.specs/features/01-skeleton/plan.md` (the `**Review:**` line),
   and Biome now reports that file as unformatted (the `## Surface` table's column widths). The CI
   workflow runs the same `pnpm verify`, so it will fail on push as well.
   - Probe: `pnpm verify` at d5ae35c returned `.specs/features/01-skeleton/plan.md format ×
     Formatter would have printed the following content: ... Found 1 error.` and `ELIFECYCLE
     Command failed with exit code 1`. The other three gates are green when run on their own:
     typecheck 10/10, tests (config 17, db 28, api 10, worker 2, wa-gateway 2, web 3, shared 2) and
     build 4/4, with web `/` built as `ƒ (Dynamic)`.

2. **A production config with the example Postgres owner password is accepted.** The Must never
   row "Postgres, Redis or the object store is reachable from the internet with known credentials"
   says `loadConfig()` in production rejects example values for every secret and names
   `POSTGRES_PASSWORD`. `unsafeProductionSecrets` and the `APP_DB_PASSWORD`/`S3_SECRET_KEY` loop
   never look at `POSTGRES_PASSWORD`, nor at the password inside `DATABASE_OWNER_URL`, which is the
   only place compose passes it to the api. So a `.env` that leaves
   `POSTGRES_PASSWORD=examplepgpassword` boots, and the Postgres superuser keeps a password anyone
   can read in the repository. Postgres is not published on the host, which limits the exposure,
   but the row's mechanism is missing. Criterion 6 leaves `POSTGRES_PASSWORD` out of its list; the
   Must never row includes it.
   - Probe (`/tmp/sb-review/probe-pgpass.ts`, run with the api's tsx):
     `loadConfig(apiSchema, {NODE_ENV:'production', APP_SECRET:<40 random chars>,
     POSTGRES_PASSWORD:'examplepgpassword',
     DATABASE_OWNER_URL:'postgres://superbaileys:examplepgpassword@postgres:5432/superbaileys',
     DATABASE_URL:'postgres://superbaileys_app:RevApp8842xyz@…', APP_DB_PASSWORD:'RevApp8842xyz',
     REDIS_URL:'redis://:RevRedis9953q@redis:6379', S3_*:non-example})` returned
     `ACCEPTED, owner url = postgres://superbaileys:***@postgres:5432/superbaileys`; no error was
     thrown.

No captures bind this feature ("Differences from the source: None - no capture binds"), so there
are no capture tables and no `differs` rows.

## What was checked live

- Production compose: `docker compose --env-file /tmp/sb-review/prod.env -p sbreview up -d --build --wait`,
  with non-example secrets and `SUPERADMIN_EMAIL=Admin@Example.COM`. The stack was torn down after
  with `down -v`.
  - All seven services were healthy. Only `0.0.0.0:3000` and `0.0.0.0:3001` were published.
    Postgres, Redis and S3 had no host ports (criterion 18).
  - `GET :3001/health` returned `200 {"status":"ok","checks":{"postgres":"ok","redis":"ok","s3":"ok"},"version":"0.0.0"}`.
  - Web `/` listed `api: ok`, `postgres: ok`, `redis: ok` and `s3: ok`, each in green, under the
    heading "SuperBaileys" (criterion 4).
  - The `users` table held one row: `admin@example.com`, `is_super_admin = t`, with a hash starting
    `scrypt$16384$8$1$` (criterion 13).
  - Role `superbaileys_app` had `rolsuper = f` and `rolbypassrls = f` (criteria 12, 20).
  - The worker logged `job done` for `system.ping`, and its id was in `system:pings:processed`
    (criterion 17).
- With Redis stopped:
  - `/health` returned `503 {"status":"degraded","checks":{"postgres":"ok","redis":"error","s3":"ok"}}`
    after 2.02 s (criterion 3).
  - Web showed `redis: error` in crimson and the other rows "ok".
- With the api stopped: web returned 200 and showed `api: error`, with every dependency "error"
  (criterion 4).
- Dev infra is bound to 127.0.0.1 on 5432, 6379 and 8333 (criterion 1).
- I did not change any data the running dev infra holds. The production run used its own compose
  project and volumes. No browser stub or database copy was needed.

## Notes

- Must never rows point at the wrong criterion numbers. "Secret … written to a log" cites 7 and 24, but redaction is criterion 23. The migration race row cites 8 and 23, but the race is criterion 24. `apps/api/test/boot.test.ts` labels the redaction test "criterion 24".
- Every tenant row (Must never 1–4) holds on all paths read:
  - `withTenant` sets both settings with `set_config(..., true)` after validating the uuids.
  - With no tenant set, `nullif(current_setting(..., true), '')` matches nothing.
  - `WITH CHECK` blocks writes to another agency or company.
  - The composite FK `company_members(company_id, agency_id) -> companies(id, agency_id)` blocks cross-agency members.
  - The api exits when the runtime pool's role is superuser or has BYPASSRLS.
- `users` has no RLS by design (instance-level). The runtime role `superbaileys_app` can still read every user's email and password hash and can `UPDATE users SET is_super_admin = true` without a tenant context. Later features should keep `users` access out of tenant code paths or restrict that grant.
- `rls-coverage` only checks `relkind = 'r'`:
  - A partitioned tenant table (`relkind = 'p'`) is not inspected.
  - A table with `company_id` but no `agency_id` is not inspected at all.
  - The company check passes when the string `app_company_visible` appears in a policy, whatever column it is applied to.
- `loadConfig` does not reject the example `S3_ACCESS_KEY` in production. Neither criterion 6 nor the Must never row lists it, so this is not counted as a finding.
- During a Redis outage, `redis.ping()` with `maxRetriesPerRequest: null` never settles, so each health request leaves a pending promise behind after the 2 s timeout. That memory grows for the length of the outage.
- The worker's `job done` log line has two `name` keys: the logger name `worker` and the job name `system.ping`. JSON consumers keep only the last one.
- `SUPERADMIN_EMAIL` is only trimmed and lower-cased, never checked to be an email (`foo` is accepted).
- `createLogger` runs at module load, outside `runMain`. An invalid `LOG_LEVEL` therefore crashes with pino's raw stack instead of a ConfigError, though it still exits non-zero.
- In CI, the Redis service health command is `redis-cli ping` without a password. After the step that sets `requirepass`, that check would report unhealthy. It does not matter once the job has started.
- `version` comes from `APP_VERSION`, which nothing sets, so every image reports `0.0.0`. The vision asks for versioned images later, so this is not counted now.
- `pnpm dev` was not run against the shared dev database, to avoid changing its data. Api boot is covered by `apps/api/test/boot.test.ts` against throwaway databases.
- `ioredis` connection errors without a listener are printed by ioredis itself, bypassing the pino redaction. The messages seen (ECONNREFUSED, NOAUTH/WRONGPASS) contain no secret.
