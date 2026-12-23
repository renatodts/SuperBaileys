# 94-fast-ci

From a merge to the dev environment in about half the time, with one runner, and only the tests that are essential.

**Approved**: by proxy (fresh agent) under Renato's standing authorization of 2026-12-20, with conditions, all taken: a run started again
never cancels the newest one, the branch runs once on the self-hosted runner before the merge, filters work with tests of one size.

**Review:** approved with fixes - high 1, medium 2, low 2; `review.md`.

**Side effects check:** Deploy, Docs, Decisions - none open; Deploy is checked after the merge.

**Docs check:** testing patterns, `e2e`, `packages/db` and `packages/ui` `AGENTS.md`, self-hosted runner, architecture, decisions - updated;
CONTRIBUTING and self-hosting stay true.

## Problem

Renato, 2026-12-23 (translated): "Can it be fast?", about the tests and the publication to dev. Runs of `main` on the self-hosted runner, without
waiting in the queue, took 20 to 23 minutes:

| Part (run 51214198469)          | Time  | Why                                                                                      |
| ------------------------------- | ----- | ---------------------------------------------------------------------------------------- |
| `verify`: tests with a database | 365 s | one file at a time, and each file applies all migrations again                           |
| `verify`: everything else       | 131 s | 39 s of it fetches the packages from GitHub's cache                                      |
| `e2e`: browser tests            | 432 s | 316 tests one by one, desktop and then phone                                             |
| `e2e`: everything else          | 134 s | fetches packages (40 s) and browser (36 s); a build cache costs 26 s and saves under 2 s |
| `deploy-dev`                    | 279 s | the four images are built on the server, the api first                                   |

Renato, later the same day (translated): "Update it to optimize the tests. And have only essential tests."

Also, a run whose commit `main` has left behind goes on to the end and then deploys nothing: with several merges in a row the test runner is
busy with runs that publish nothing.

## Must never

| Must never                                        | Mechanism                                                                            | Criterion |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ | --------- |
| A test is lost                                    | the counts of each suite before and after are equal                                  | 1         |
| A tag's or a manual run is stopped by another run | their concurrency group is the run's own id                                          | 4         |
| A deploy is stopped half-way                      | `deploy-dev` and `deploy-production` are in no shared group                          | 4         |
| Files running together see each other's data      | a database each, a Redis server for each worker, a whole stack for each browser size | 2, 3      |
| A changed migration is tested on an old template  | the template's name is the hash of the migrations and of `roles.ts`                  | 2         |

## Criteria

1. The suites below the browser SHALL run the same tests as before: db 1244, api 439, wa-gateway 234, worker 142. They hold the rules, and in
   parallel they no longer cost much. The whole browser suite passed on the parallel stacks (296 passed, 22 skipped) before any test was removed
2. WHEN a test asks for a database THEN it SHALL get a copy of a migrated template, and files SHALL run in parallel: 4 at a time in `db`, one for
   each address of `TEST_REDIS_URLS` in `api`, `wa-gateway` and `worker` (one at a time without the variable). `migrate.test.ts` still applies
   the migrations from an empty database
3. `pnpm e2e` SHALL run desktop and phone at the same time, each on its own stack; `--project=phone` runs one; a failure of either fails the
   run, and everything is removed at the end
4. WHEN a newer push reaches `main` THEN `verify` and `e2e` of the older push SHALL be cancelled; tags, manual runs, runs started again and deploys are not
5. On a self-hosted runner a job SHALL NOT fetch packages or the browser from GitHub's cache; on GitHub's machines the caches stay
6. Both jobs SHALL fit in 3 GB of memory for the job and 1 GB for its Docker (AD-091)

7. The browser suite SHALL hold only essential tests, by the two questions of `docs/patterns/testing.md#what-is-essential`: from 158 tests at two sizes
   to 64, all but one on desktop and 9 also or only on the phone

## Out of scope

The build of the images on the server (`deploy-dev`): making it shorter means building on the runner and pulling, which changes how production
deploys too.

## Side effects

| Item      | Applies? | Where                                                                                    |
| --------- | -------- | ---------------------------------------------------------------------------------------- |
| Deploy    | yes      | criterion 4; checked on the run of the merge                                             |
| Docs      | yes      | `docs/patterns/testing.md`, `e2e/AGENTS.md`, `packages/db/AGENTS.md`, self-hosted runner |
| Decisions | yes      | AD-114                                                                                   |
