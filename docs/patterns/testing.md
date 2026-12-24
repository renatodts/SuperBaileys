# Testing patterns

Which test layer a rule belongs in, what each layer needs running, and how to run only what you changed.

| Section                                           | What                                |
| ------------------------------------------------- | ----------------------------------- |
| [Layers](#layers)                                 | what each kind of test covers       |
| [Services for tests](#services-for-tests)         | Postgres, Redis, S3, ffmpeg, Docker |
| [Where a rule is tested](#where-a-rule-is-tested) | picking the layer                   |
| [Running tests](#running-tests)                   | one file, one package, everything   |
| [What is essential](#what-is-essential)           | which tests to write, and which not |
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
| update     | `infra/images/update.mjs`, workflow `update-test.yml`; its rules in `scripts/ci/update.test.ts`                       | version tags and by hand: an install with data goes from the version before to this one and back (AD-146)                                                    |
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
`packages/db` is tested there with two workspaces; the route test checks only status, shape and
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
  every push to `main` and every version tag, desktop and phone at the same time (`--project=phone` runs one), and a red test stops the deploy; a failed run keeps screenshots and traces
  in the artifact `e2e-results`
- Test files run at the same time (AD-114): 4 in `packages/db`; in api, worker and wa-gateway one for each
  address in `TEST_REDIS_URLS` (four in CI, one without the variable), because a pub/sub channel belongs
  to the whole Redis server. `pnpm test` runs packages one at a time (`--concurrency=1`).
- A test database is a copy of a template with every migration, `sb_template_<hash>`, made again when a
  migration or `roles.ts` changes.

## What is essential

The owner wants only essential tests (AD-114). Before you add one, answer both questions; a test that
fails either is not written, and one you find that fails is deleted.

1. **Would its failure matter?** It protects one of these: who may see or do something, another workspace's
   data, money, a message lost, sent twice or sent to the wrong person, data lost, a number's safety on
   WhatsApp, or the main path of an area (sign in, answer, sell, build a bot, connect a store).
2. **Is this the cheapest layer that proves it?** A rule is proved in `packages/db`, a pure package or its
   route, once. The browser proves only that a person gets through the screens.

Browser tests cost the most, over a second each, so they have a tighter limit:

- One test for the main path of an area, not one for each criterion. A new screen inside an area extends the
  test of its path.
- Desktop only. Add ` @phone` to the title only when a phone does it another way (drawer, touch, the header's
  menu, the panel over the messages).
- Not in the browser: looks, focus, tooltips, shortcuts, the words of an error, a button that waits while it
  saves, a list that failed to load. Check them by hand while you build the screen.

## Writing a test

Write it from the criterion and its concrete value, not from the code: both sides of a filter,
the boundary of a limit, a tie in a sort, the second workspace that must not see the row, the
retry that must not act twice. A test changes only with the claim it proves; never edit one to
make a suite pass.

Other files run beside yours: use a random name or an id of your own database for a Redis key, a queue
prefix, an S3 key or a port, and never empty a server or count what the whole server holds.
