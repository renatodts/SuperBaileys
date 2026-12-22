# Testing patterns

Which test layer a rule belongs in, what each layer needs running, and how to run only what you changed.

| Section                                           | What                                |
| ------------------------------------------------- | ----------------------------------- |
| [Layers](#layers)                                 | what each kind of test covers       |
| [Services for tests](#services-for-tests)         | Postgres, Redis, S3, ffmpeg, Docker |
| [Where a rule is tested](#where-a-rule-is-tested) | picking the layer                   |
| [Running tests](#running-tests)                   | one file, one package, everything   |
| [Writing a test](#writing-a-test)                 | from the criterion, both sides      |

## Layers

| Layer      | Where                                                                                                                 | Covers                                                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules      | `packages/db/test/*.test.ts`                                                                                          | every domain rule against a real Postgres with RLS, a fresh database per file (`@superbaileys/db/testing`)                                                   |
| Pure logic | `packages/bot-engine/test`, `packages/ai/test`, `packages/config/test`, `packages/shared/test`, `packages/store/test` | flows, prompts, tools, guard, config, schemas; no services (ai uses local fake servers)                                                                      |
| api        | `apps/api/test/*-api.test.ts`                                                                                         | routes through `app.inject`: status codes, error codes, tenancy, realtime publishes                                                                          |
| worker     | `apps/worker/test`                                                                                                    | `process*` consumers with a test database and a realtime recorder; retries                                                                                   |
| gateway    | `apps/wa-gateway/test`                                                                                                | sessions with the FakeSocket harness `test/harness.ts` (WhatsApp is unreachable from the sandbox)                                                            |
| web        | `apps/web/test`                                                                                                       | pure `lib/` logic (texts, shortcuts, formatting); SSR of a component when needed                                                                             |
| docs       | `scripts/docs/docs.test.ts`                                                                                           | `pnpm docs:check`: links, anchors, AGENTS.md coverage, decisions index, architecture names                                                                   |
| CI scripts | `scripts/ci/ci.test.ts`, fake Coolify `scripts/ci/fake-curl.sh`                                                       | `pnpm ci:check`: `deploy.sh` pins and deploys only the tested commit, `release-gate.sh` and which run deploys where (AD-085), flaky summary (AD-040, AD-049) |
| browser    | `e2e/tests/*.spec.ts`                                                                                                 | screens end to end at 1280x800 and 390x844 (AD-031); CI job `e2e` gates the deploy (AD-040)                                                                  |

## Services for tests

- `pnpm infra:up` starts Postgres 17, Redis 7 and SeaweedFS on 127.0.0.1 (the defaults the tests
  use). CI sets `TEST_DATABASE_OWNER_URL`, `TEST_REDIS_URL`, `TEST_S3_ENDPOINT` instead.
- Tests reset the cluster-wide `superbaileys_app` password to `testAppPassword1`; a dev `.env`
  that uses another password stops working after a test run.
- ffmpeg on the PATH for api media tests. Docker for `pnpm e2e`.
- Cloud sandbox: the Docker daemon may be stopped (`sudo -n dockerd &`); Postgres and Redis
  binaries are also installed.

## Where a rule is tested

The layer that holds the rule holds its test (TLC Spec Lean rule 2): a permission or filter in
`packages/db` is tested there with two companies; the route test checks only status, shape and
that it calls the rule. A screen behaviour that has logic gets that logic in `apps/web/lib` with a
unit test; the gesture itself is an e2e test. A retried job is a worker test that processes the
same job twice.

## Running tests

- One file while you fix: `pnpm --filter @superbaileys/<pkg> test test/<file>.test.ts` (no `--`: with it vitest runs every file)
- One package: `pnpm --filter @superbaileys/<pkg> test`
- Pull requests to any branch: `.github/workflows/pr.yml` runs `pnpm lint`, `pnpm typecheck`,
  `pnpm test:unit` (shared, config, ai, bot-engine, store, ui and web), `pnpm ci:check` and `pnpm docs:check`.
  Each PR in a stack gets its own `pr-checks` run. After a parent changes, update the child
  branch or retarget its PR to test the new combination. A new run cancels only the previous
  run for that PR.
- After a merge into `main`, `verify` runs the full suite including service-backed tests and
  builds, in parallel with `e2e`. Merging into an intermediate branch does not deploy.
- Everything before pushing a topic branch: `pnpm verify` (lint, typecheck, tests, build, CI script tests, docs check)
- Browser: `pnpm e2e` (`E2E_SKIP_BUILD=1` reuses the build; `-g "<title>"` filters); CI runs it on
  every push to `main` and every version tag, and a red test stops the deploy; a failed run keeps screenshots and traces
  in the artifact `e2e-results`
- Database test files run one at a time (`fileParallelism: false`); `pnpm test` runs packages
  one at a time too (`--concurrency=1`).

## Writing a test

Write it from the criterion and its concrete value, not from the code: both sides of a filter,
the boundary of a limit, a tie in a sort, the second company that must not see the row, the
retry that must not act twice. A test changes only with the claim it proves; never edit one to
make a suite pass.
