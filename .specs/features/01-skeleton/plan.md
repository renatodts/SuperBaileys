# Monorepo skeleton and local dev infra

**Approved**: 2026-12-20 - product-owner proxy: "Aprovado, pode construir o esqueleto assim e depois partir pro gateway do Baileys." - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** Renato, 2026-12-20: "Sim, pode ser por feature. mantenha elas, no entanto, atualizando o nosso painel de status =)" - each feature runs in its own thread; this one stops after the skeleton lands on main. Built mid-way: api health also checks S3 (added to Surface, criteria 2 and 4).
**Review:** sent at d0936f9
**Fix pass:** done - plan.md reformatted so `pnpm verify` lint is green; production `loadConfig()` now refuses the example Postgres owner password (`POSTGRES_PASSWORD` and the password in `DATABASE_OWNER_URL`), criterion 6 extended and tested; criterion numbers in Must never and test labels aligned (redaction 23, migration race 24). Notes left as notes (see review.md).
**Break the plan:** round 1 - critical: 1 - C1 app role never wired: added `DATABASE_OWNER_URL`/`APP_DB_PASSWORD`, `ensureAppRole()`, boot check (criterion 20); high: H1 bypass flag dropped for owner-pool `withSystem`, settings transaction-local; H2 company-level RLS (criterion 21); H3 `rls-coverage` test (22); H4 all secrets checked, only web/api published (6, 18); H5 MinIO archived -> SeaweedFS behind S3 API, asked as Q4; H6 migration advisory lock (24); H7 web rendered per request with `API_INTERNAL_URL` (4); H8 local `pnpm verify` is the gate, CI a signal (19, Problem)

## Problem

SuperBaileys exists only as a vision document: there is no code, no database, no way to run
anything, and no gate that tells a change is broken. Every later milestone (Baileys gateway,
inbox, CRM, sales, bot) would have to invent its own layout, its own config loading, its own
database access and its own tenant filtering, and a solo developer pays for each divergence later.
Agencies must be able to self-host it (vision doc, "Portabilidade"), and today nothing can be
installed at all. Evidence: the repository is empty (renatodts/SuperBaileys, 2026-12-20).

When this ships, a developer runs `pnpm install`, `pnpm infra:up` and `pnpm dev` and has the four
apps (web, api, worker, wa-gateway) running against Postgres, Redis and an S3-compatible object
store, with health checks green; an operator runs `docker compose up` on a fresh server, the
database migrates itself, the first super-admin is created from environment variables, and the
panel answers; and the factory refuses to push a commit to `main` unless typecheck, lint, tests
and build pass locally (CI on GitHub re-runs them after the push as a signal, not as a gate, since
pushes go straight to `main`).

## Must never

| Must never                                                                                         | Mechanism                                                                                                                                                                                                                                                                                                        | Criterion         |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| One agency reads or writes another agency's rows                                                   | Postgres Row Level Security with `FORCE ROW LEVEL SECURITY` on every tenant table, keyed on `app.agency_id` that `withTenant()` sets with `set_config(..., true)` (transaction-local); the app's runtime pool connects as `superbaileys_app`, a role that is not superuser and has no BYPASSRLS, checked at boot | 9, 10, 11, 12, 20 |
| A company admin or attendant sees another company's rows inside the same agency                    | company-scoped tables also carry `company_id` and their policy requires `company_id = ANY(app.company_ids)` unless `app.company_ids = '*'` (agency master)                                                                                                                                                       | 21                |
| A later milestone adds a tenant table without RLS                                                  | `rls-coverage` test reads `pg_catalog` and fails when any table with an `agency_id` column lacks RLS enabled, forced and a policy, or when `superbaileys_app` lacks DML on it                                                                                                                                    | 22                |
| A tenant query runs with no tenant set and sees every row                                          | RLS policy compares to `current_setting('app.agency_id', true)`; unset yields NULL and matches nothing                                                                                                                                                                                                           | 10                |
| A production install runs with the shipped default secrets                                         | `loadConfig()` refuses to start when `NODE_ENV=production` and `APP_SECRET` is missing, shorter than 32 chars or equal to the example value                                                                                                                                                                      | 6                 |
| A super-admin password is stored in clear or logged                                                | scrypt hash with per-user salt via `node:crypto`; bootstrap never logs the password                                                                                                                                                                                                                              | 13, 14            |
| Re-running the bootstrap replaces or duplicates the super-admin                                    | bootstrap runs only when no super-admin exists, inside one transaction guarded by an advisory lock                                                                                                                                                                                                               | 15                |
| A migration that fails half-way leaves the schema half-applied, or two booting replicas race on it | Drizzle migrator runs all pending migrations in one transaction, wrapped in `pg_advisory_lock`; the api refuses to start on failure                                                                                                                                                                              | 8, 24             |
| Postgres, Redis or the object store is reachable from the internet with known credentials          | production compose publishes only web (3000) and api (3001); `loadConfig()` in production rejects example values for every secret (`APP_SECRET`, `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `S3_SECRET_KEY`, `REDIS_PASSWORD`)                                                                                      | 6, 18             |
| A secret, password or connection string is written to a log, including config and boot errors      | config errors name variables only; the shared logger (pino) redacts known secret keys, and `redactSecrets()` replaces every configured secret value and URL password in any error message before it is logged                                                                                                    | 7, 23             |
| Secrets are committed to the repository                                                            | `.env` and `.env.*` (except `.env.example`) are git-ignored; compose reads secrets from `.env`                                                                                                                                                                                                                   | 5                 |

## External behavior

| Behavior relied on                                                                                                                                                           | Verified by | Evidence                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Postgres applies RLS to the table owner only with `FORCE ROW LEVEL SECURITY`; a superuser or `BYPASSRLS` role bypasses it always                                             | doc         | https://www.postgresql.org/docs/16/ddl-rowsecurity.html - hence a separate non-superuser `app` role                                                                            |
| A non-superuser role without BYPASSRLS is subject to RLS on tables it does not own; `CREATE ROLE` / `ALTER ROLE ... PASSWORD` can be issued by the owner (superuser) at boot | test        | criteria 12, 20 tests connect as `superbaileys_app`                                                                                                                            |
| MinIO community edition is archived and no longer publishes maintained images (late 2025)                                                                                    | doc         | https://itsfoss.com/news/minio-moves-away-from-open-source/ , https://lwn.net/Articles/1077739/ - so compose ships SeaweedFS (Apache-2.0) and code speaks only the S3 API (Q4) |
| SeaweedFS `weed server -s3` serves an S3-compatible API accepting path-style requests with static credentials from an S3 config file                                         | test        | criterion 1 test puts and gets an object through `@aws-sdk/client-s3` with `forcePathStyle`                                                                                    |
| `current_setting(name, true)` returns NULL (not an error) when the setting is unset; `set_config(name, value, true)` is local to the transaction                             | doc         | https://www.postgresql.org/docs/16/functions-admin.html#FUNCTIONS-ADMIN-SET                                                                                                    |
| Drizzle's `migrate()` for postgres-js applies pending migrations inside a single transaction and records them in `drizzle.__drizzle_migrations`                              | test        | criterion 8 test runs a broken migration and asserts nothing applied                                                                                                           |
| BullMQ queues and workers round-trip a job through Redis 7                                                                                                                   | test        | criterion 17 test                                                                                                                                                              |
| BullMQ "groups" (per-group ordering) are a BullMQ Pro (paid) feature, not open source                                                                                        | doc         | https://docs.bullmq.io/bullmq-pro/groups - not used; recorded as AD-005 so the inbox feature does not rely on it                                                               |

## Shape

This reuses nothing (empty repo); it creates the shared packages every later app imports instead
of duplicating: `@superbaileys/config` (env loading), `@superbaileys/db` (schema, migrations,
tenant helper), `@superbaileys/shared` (queue names and zod event schemas). The rules that change
an outcome (config validation, tenant isolation, super-admin bootstrap, password hashing) live in
those packages and are covered by Vitest suites that run against a real Postgres and Redis.

1. developer or operator -> compose (door 6) via `pnpm infra:up` or `docker compose up` - starts Postgres 17, Redis 7, SeaweedFS (S3)
2. `apps/api` (new) boots -> `@superbaileys/config` (new) validates env, refuses bad production secrets
3. `apps/api` -> `@superbaileys/db` (door 3) `runMigrations()` takes an advisory lock and applies pending migrations over `DATABASE_OWNER_URL`, then `ensureAppRole()` creates or updates role `superbaileys_app` with `APP_DB_PASSWORD` and grants DML plus default privileges, then `bootstrapSuperAdmin()` creates the first super-admin from env if none exists; then the runtime pool on `DATABASE_URL` asserts its role is not superuser and has no BYPASSRLS
4. `apps/api` serves `GET /health` -> pings Postgres (as `app` role), Redis and S3, answers `{status, checks}`
5. `apps/worker` (new) and `apps/wa-gateway` (new) boot -> validate env, connect Redis, expose `GET /health` on their own port; worker consumes the `system` queue
6. `apps/web` (door 1, Next.js) renders `/` dynamically on every request -> server-side fetch of `${API_INTERNAL_URL}/health` (no cache), shows each service status
7. out: tenant-scoped reads go through `withTenant(db, {agencyId, companyIds}, fn)` which sets `app.agency_id` and `app.company_ids` transaction-locally; RLS filters rows. Instance-level work (super-admin) uses `withSystem(fn)` on the owner pool, never a bypass flag

```mermaid
flowchart LR
    Compose[compose, door 6] -->|1. starts| Infra[(Postgres 17 / Redis 7 / SeaweedFS S3)]
    API[apps/api, door 1] -->|2. loadConfig| Config[@superbaileys/config, door 4]
    API -->|3. runMigrations + bootstrapSuperAdmin| DB[@superbaileys/db, door 3]
    DB --> Infra
    API -->|4. GET /health| Infra
    Worker[apps/worker, door 1] -->|5. consume system queue| Infra
    GW[apps/wa-gateway, door 1] -->|5. health + redis| Infra
    Web[apps/web, door 1] -->|6. fetch /health| API
    DB -->|7. withTenant sets app.agency_id, app.company_ids| Infra
```

**Changes underneath**

| Front       | What changes                                 |
| ----------- | -------------------------------------------- |
| domain      | none - nothing existing changes (empty repo) |
| stored data | nothing to migrate - first migration         |
| readers     | none                                         |
| shared code | none - nothing existing changes              |

```mermaid
erDiagram
    agencies ||--o{ companies : "owns"
    agencies ||--o{ agency_members : "has"
    users ||--o{ agency_members : "is"
    companies ||--o{ company_members : "has"
    users ||--o{ company_members : "is"
```

New: `agencies`, `users`, `agency_members`, `companies`, `company_members`. One-way constraints:
`users.email` unique case-insensitive (door 3); every table under `agencies` carries `agency_id`
and RLS (door 2); `company_members` carries both `agency_id` and `company_id` (door 2).

```mermaid
stateDiagram-v2
    [*] --> active : super-admin creates agency
    active --> blocked : super-admin blocks
    blocked --> active : super-admin unblocks
```

The `agencies.status` column is created here with `active`/`blocked`; the screens and rules that
move it belong to a later feature.

## Surface

| Route                                          | In   | Out                                                                                                        | Status                                        | Who                                                             |
| ---------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| `GET /health` (api :3001)                      | none | `{status, checks: {postgres, redis, s3}, version}` (status `ok` or `degraded`, each check `ok` or `error`) | `200` when all ok, `503` when any check fails | anyone (no tenant data)                                         |
| `GET /health` (worker :3002, wa-gateway :3003) | none | `{status, checks: {redis}, version}`                                                                       | `200`, `503`                                  | anyone; not published outside the compose network in production |
| `GET /` (web :3000)                            | none | HTML with each service status                                                                              | `200`                                         | anyone                                                          |

## Landing

| One-way door                   | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Alternative rejected                                                                                                                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Monorepo layout and tooling | pnpm workspaces + Turborepo; `apps/{web,api,worker,wa-gateway}`, `packages/{config,db,shared,channel,bot-engine,ui}` (vision doc folder list); package names `@superbaileys/<dir>`; internal packages consumed as TypeScript source (`exports` -> `src/index.ts`), apps bundled with tsup; lint and format with Biome; tests with Vitest                                                                                                                                                                                                                                                                                                                                                                                              | Nx (heavier, more config for a solo dev); ESLint+Prettier (two tools, slower, more config)                                                                                                                                       |
| 2. Tenant isolation pattern    | every table under `agencies` has `agency_id uuid not null`, RLS enabled and forced (hand-added `FORCE` in the migration SQL, enforced by the `rls-coverage` test), agency policy `agency_id = nullif(current_setting('app.agency_id', true), '')::uuid`; company-scoped tables add `company_id uuid not null` and `(current_setting('app.company_ids', true) = '*' or company_id = any(string_to_array(nullif(current_setting('app.company_ids', true), ''), ',')::uuid[]))`; app code reaches tenant tables only through `withTenant(db, { agencyId, companyIds: string[] or '*' }, fn)`; migrations and `withSystem` use the owner connection `DATABASE_OWNER_URL`, the runtime pool uses `DATABASE_URL` as role `superbaileys_app` | app-only `WHERE agency_id = ?` filters (one forgotten filter leaks a tenant); schema-per-tenant (migrations multiply per agency, cross-company inbox impossible); a `app.bypass` setting (any code on the app role could set it) |
| 3. Database stack and ids      | Postgres 17, Drizzle ORM with `postgres` (postgres.js) driver, drizzle-kit generated SQL migrations committed in `packages/db/migrations`; primary keys `uuid` default `gen_random_uuid()`; timestamps `timestamptz`; `users.email` stored lower-cased with a unique index                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Prisma (binary engine complicates self-hosting, vision doc recommends Drizzle); bigint serial ids (enumerable, leak counts across tenants)                                                                                       |
| 4. Config contract             | all config from environment variables validated by zod in `@superbaileys/config`; `.env.example` lists every variable; production refuses example secrets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | config files per app (operators must edit several files)                                                                                                                                                                         |
| 5. Queue transport             | BullMQ on Redis; queue names and job payload schemas live in `@superbaileys/shared` and are validated with zod by producer and consumer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | RabbitMQ/NATS (another service for agencies to run; Redis is already required)                                                                                                                                                   |
| 6. Container delivery          | one multi-stage `Dockerfile` with a target per app; `docker-compose.yml` runs postgres, redis (with password), seaweedfs (S3), `api` (migrates on boot), `worker`, `wa-gateway`, `web`, all `restart: unless-stopped`; only web and api ports published                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | per-app Dockerfiles (duplicated build steps)                                                                                                                                                                                     |
| 7. Object storage              | code talks only the S3 API (`@aws-sdk/client-s3`, `forcePathStyle`, `S3_ENDPOINT`/`S3_ACCESS_KEY`/`S3_SECRET_KEY`/`S3_BUCKET`); compose ships SeaweedFS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | MinIO (community edition archived, no maintained images)                                                                                                                                                                         |

- Nothing else in this change is hard to reverse

## Criteria

### S1: A developer boots the stack and sees it healthy (P1)

Infra up, api health reports real Postgres and Redis state, web shows it.

**Acceptance Criteria**

1. WHEN a developer runs `pnpm infra:up` THEN the system SHALL start Postgres 17, Redis 7 and SeaweedFS via the dev compose file bound to 127.0.0.1 on ports 5432, 6379 and 8333 (S3), and an object put through the S3 API SHALL be readable back
2. WHEN `GET /health` is called on the api and Postgres and Redis answer THEN the api SHALL respond `200` with `{status: "ok", checks: {postgres: "ok", redis: "ok"}}`
3. IF Postgres or Redis does not answer within 2 seconds THEN the api `GET /health` SHALL respond `503` with `status: "degraded"` and the failing check `"error"`
   - Redis stopped -> 503 `checks.redis = "error"`, `checks.postgres = "ok"`
4. WHEN a visitor opens web `/` THEN the system SHALL render it on that request (never prerendered at build) and show the product name "SuperBaileys" and one line per service (api, postgres, redis, s3) with "ok" or "error"; IF the api is unreachable THEN it SHALL show "api: error" and still render with 200
5. The repository SHALL git-ignore `.env` and every `.env.*` file except `.env.example`

### S2: Config refuses unsafe production setups (P1)

**Acceptance Criteria**

6. IF `NODE_ENV=production` and any secret (`APP_SECRET`, `APP_DB_PASSWORD`, `S3_SECRET_KEY`, the password in `REDIS_URL`, `POSTGRES_PASSWORD` or the password in `DATABASE_OWNER_URL`) is missing, equal to its `.env.example` value, or (for `APP_SECRET`) shorter than 32 characters THEN `loadConfig()` SHALL throw an error naming each offending variable, and the app process SHALL exit with code 1
   - 31 chars -> error; 32 random chars -> ok; example value -> error; `NODE_ENV=development` with example value -> ok
7. IF a required variable (`DATABASE_URL`, `REDIS_URL`; for the api also `DATABASE_OWNER_URL`, `APP_DB_PASSWORD`) is missing or malformed THEN `loadConfig()` SHALL throw an error listing every invalid variable by name, never its value

### S3: The database migrates itself and isolates agencies (P1)

**Acceptance Criteria**

8. WHEN the api boots THEN it SHALL apply every pending migration in `packages/db/migrations` before listening; IF a migration fails THEN no statement of that run SHALL remain applied and the api SHALL exit with code 1
9. WHILE inside `withTenant(db, {agencyId: A, companyIds: '*'}, fn)` the system SHALL return only rows of agency A from `companies`, `agency_members` and `company_members`
   - agency A with 2 companies, agency B with 1 -> 2 rows for A, 1 for B
10. IF a tenant table is queried by the `superbaileys_app` role outside `withTenant` and outside `withSystem` THEN the system SHALL return 0 rows and SHALL reject inserts
11. IF code inside `withTenant(db, {agencyId: A}, fn)` inserts or updates a row with `agency_id = B` THEN Postgres SHALL reject it with an RLS violation
12. The `superbaileys_app` role SHALL NOT be a superuser and SHALL NOT have `BYPASSRLS`

### S4: First super-admin and one-command install (P1)

**Acceptance Criteria**

13. WHEN the api boots with `SUPERADMIN_EMAIL` and `SUPERADMIN_PASSWORD` set and no super-admin exists THEN it SHALL create one user with `is_super_admin = true`, the email lower-cased, and the password stored as a scrypt hash `scrypt$<N>$<r>$<p>$<salt-b64>$<hash-b64>`
14. The system SHALL verify a password against that hash with a constant-time comparison, and SHALL never write the password to logs
    - correct password -> true; wrong password -> false; tampered hash string -> false
15. IF a super-admin already exists THEN the bootstrap SHALL change nothing, even when `SUPERADMIN_*` differ; WHEN two api processes boot at once THEN exactly one super-admin SHALL exist
16. IF no super-admin exists and `SUPERADMIN_EMAIL` or `SUPERADMIN_PASSWORD` is unset THEN the api SHALL log a warning naming the two variables and keep running; IF `SUPERADMIN_PASSWORD` is shorter than 12 characters THEN it SHALL exit with code 1
17. WHEN the api enqueues a `system.ping` job on the `system` queue THEN the worker SHALL consume it and record its id as processed; IF the payload fails the zod schema THEN the worker SHALL fail the job without retrying
18. WHEN an operator copies `.env.example` to `.env`, sets the secrets and runs `docker compose up --build` THEN all seven services SHALL become healthy, web `/` SHALL show every service "ok", and only ports 3000 and 3001 SHALL be published on the host
19. WHEN code is pushed to `main` THEN a GitHub Actions workflow SHALL run `pnpm lint`, `pnpm typecheck`, `pnpm test` (with Postgres and Redis services) and `pnpm build`, and fail if any fails; `pnpm verify` SHALL run the same four locally and is the gate before each push
20. WHEN the api boots THEN `ensureAppRole()` SHALL create `superbaileys_app` if absent or reset its password to `APP_DB_PASSWORD`, grant SELECT/INSERT/UPDATE/DELETE on all tables and default privileges for future tables; IF the runtime pool's `current_user` is superuser or has BYPASSRLS THEN the api SHALL exit with code 1
    - `DATABASE_URL` pointing at the postgres superuser -> exit 1
21. WHILE inside `withTenant(db, {agencyId: A, companyIds: [X]}, fn)` the system SHALL return only `company_members` rows of company X, and SHALL reject an insert into `company_members` for company Y of the same agency
    - agency A with companies X and Y, one member each -> 1 row; `companyIds: '*'` -> 2 rows; `companyIds: []` -> 0 rows
22. The `rls-coverage` test SHALL fail WHEN any table in schema `public` has an `agency_id` column and lacks `relrowsecurity`, `relforcerowsecurity`, at least one policy, or DML grants to `superbaileys_app`; and SHALL fail for a table with `company_id` whose policies do not reference `app.company_ids`
23. IF boot fails with an error whose message contains `DATABASE_URL`, `DATABASE_OWNER_URL`, `REDIS_URL` (or their passwords), `APP_SECRET`, `APP_DB_PASSWORD`, `S3_SECRET_KEY` or `SUPERADMIN_PASSWORD` THEN the logged line SHALL contain `[redacted]` in place of each value
    - error text with a postgres URL whose password is s3cret -> logged with the password replaced by [redacted]; an error with no secret -> logged unchanged
24. WHEN two api processes run `runMigrations()` at the same time on an empty database THEN both SHALL finish without error and each migration SHALL be applied once

## Out of scope

| Excluded                                                          | Why                                                                                |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Login, sessions, any screen beyond the status page                | belongs to the inbox milestone, which needs users                                  |
| Web first-install wizard for the super-admin                      | env-based bootstrap covers self-hosting now; wizard lands with login               |
| Baileys, wa_numbers, wa_auth_keys                                 | next milestone (Baileys gateway)                                                   |
| Helm chart                                                        | vision doc: after Docker Compose                                                   |
| Media upload/download code beyond the smoke check in criterion 1  | first consumer is media in the gateway/inbox milestones                            |
| `packages/channel`, `packages/bot-engine`, `packages/ui` contents | created as empty typed packages so the layout is fixed; filled by their milestones |

## Assumptions

| Assumption                           | Chosen default                                                                       | Rationale                                                                                                                               | Confirmed? |
| ------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| How the first super-admin is created | env vars `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` on first boot; web wizard later    | Q1                                                                                                                                      | y          |
| Node version                         | Node 22+ (engines), images on Node 24 LTS                                            | current LTS lines; Q3                                                                                                                   | y          |
| CI provider                          | GitHub Actions on the private repo (free minutes of the plan), as a post-push signal | repo lives on GitHub; no new paid service; branch protection unavailable on a free private repo, so the local `pnpm verify` is the gate | y          |
| Object storage shipped in compose    | SeaweedFS, code speaks S3 only                                                       | MinIO community edition archived; vision allows "S3 (ou MinIO)"; Q4                                                                     | y          |

**Open questions:** none - all resolved or logged above.

## Answers

Answers given by the product-owner proxy under Renato's standing authorization of 2026-12-20 (AD-001):

- Q1 super-admin bootstrap: "Pode ser por env (SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD, mínimo 12 caracteres) no primeiro boot. Isso já resolve o self-hosting agora, e o assistente de instalação da visão entra junto com o login." - criteria 13, 16 / Assumptions / Out of scope
- Q2 must never: "A tabela tá boa, mantém tudo. Acrescenta uma linha: nunca logar segredo, senha ou connection string, nem em erro de config nem em erro de boot. O resto já cobre o que me importa, que é dado de uma agência ou empresa vazando pra outra." - Must never rows, criteria 7, 23
- Q3 Node and CI: "OK. Node 22+ no engines e imagem no Node 24 LTS. O GitHub Actions fica só como sinal com os minutos grátis, e quem segura mesmo é o `pnpm verify` local, já que vai direto pra main." - criterion 19 / Assumptions
- Q4 object storage: "OK, SeaweedFS. A visão já diz 'qualquer armazenamento compatível com S3', então o código só fala S3 e quem quiser troca por outro." - criterion 1, Landing door 7
- Q5 scope: "Nada. O escopo tá enxuto e as tabelas de agência e empresa com RLS desde o começo seguem o modelo de dados da visão. Depois disso vem o gateway do Baileys, como tá no roteiro." - Out of scope (unchanged), criteria 9-12, 21

## Differences from the source

None - no capture binds; the vision doc is a spec, not a design.

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding as spec - folder layout, Postgres + RLS, Drizzle, compose with four apps + Postgres, Redis, MinIO, env config, auto migrations
