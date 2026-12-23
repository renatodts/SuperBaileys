# E2E tests in CI

**Approved**: 2026-12-21 - product-owner proxy: "I APPROVE, with conditions: 1. Create a criterion for the failure of the sha check. If `git ls-remote` fails or comes back empty when `EXPECTED_SHA` is set, the script exits with `::error::` and enqueues nothing. Test: `EXPECTED_SHA` set and an unreachable remote gives an error and no deploy. 2. Declare `permissions: contents: read` in the `e2e` job and put that in criterion 4. 3. Add the line \"e2e never calls a real external service\" to the Must never table, pointing to criterion 4 or a new one. 4. In slice S2, prove the block for real before the merge: dispatch on the branch with a test that fails on purpose, confirm that the `e2e-results` artifact is uploaded, and then revert the test. 5. Update the plan's Answers and Assumptions sections with these answers." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** builder's calls: the proof run (criterion 10) found `actions/upload-artifact@v4` skips the dot folder `e2e/.results`, so the step sets `include-hidden-files: true`; it also found a real flaky test (keys.spec.ts "Enter sends and the cursor stays", desktop, passed on retry), noted as the Backlog idea `e2eflaky-enter`; full commit pinning noted as Backlog idea `deploysha`
**Side effects check:** all 18 rows walked against `db12e7b..HEAD` - applied: deploy (needs and sha gate), docs, decisions (AD-040 + index line), dependency (CI actions `actions/cache@v4`, `actions/upload-artifact@v4`, no package); no audit, table, route, error text, queue, realtime, env var of the apps, migration, screen, copy, WhatsApp, contact data, log line or paid service touched - gap found and fixed: root `AGENTS.md` commands and README `pnpm verify` line now name `pnpm ci:check`
**Docs check:** re-read `e2e/AGENTS.md`, `docs/patterns/testing.md`, `docs/architecture.md#production-deploy`, README tests and `## Continuous deployment (Coolify)`, root `AGENTS.md` Commands, `docs/side-effects.md`, `docs/decisions.md` - all updated for AD-040; `pnpm docs:check` green
**Review:** sent at d06cb97 - fresh reviewer sub-agent on `db12e7b..d06cb97`
**Fix pass:** done - finding 1: `deploy.sh` reads only stdout of `git ls-remote`, takes the `refs/heads/main` line and fails with `::error::` when the head is not a 40-character sha; test with a git wrapper that warns on stderr; AD-031 text says it runs in CI since AD-040 (note); other notes left as notes
**Break the plan:** round 1 - critical: 1 - high: 1 - C1 Coolify builds `main` HEAD, not the commit the run tested (`deploy.sh` sends no sha; web app `git_commit_sha: HEAD`), so a green older run could deploy a newer, untested push: criterion 3a makes `deploy.sh` skip when `main` moved past the run's commit (checked before each queue), External behavior row added, residual window out of scope; H1 the Chat v2 note in `.specs/STATE.md` stays: criterion 8 marks it done, and moving the tests out of the `verify` job the source names is a `## Differences from the source` row

## Problem

The browser tests (`pnpm e2e`, AD-031: 42 Playwright tests at 1280x800 and 390x844, 32 run and 10
skipped on the phone) run only when a thread remembers to run them by hand. The `ci` workflow on
`main` runs `pnpm verify` (lint, typecheck, unit and integration tests, build, docs check) and then
deploys to production (AD-030); nothing in it opens a browser. `e2e/AGENTS.md` says "Not in CI yet"
and `docs/side-effects.md` marks the screen row "by hand until it runs in CI". So a push that breaks
a screen gesture (sending a voice note, the deals dialog, focus and shortcuts, the AI screens)
passes CI and reaches production. Who pays: Renato's agencies, who meet the broken screen first,
and the next feature threads (WhatsApp groups touches the gateway, inbox and bots), which lose their
safety net. Evidence: the backlog item "E2E tests in CI" (Ingest 2026-12-20) and the Chat v2
review note "run `pnpm e2e` in CI"; no incident is recorded.

When this ships, every push to `main` runs the browser tests on GitHub, a red browser test stops
the deploy, and a failure leaves the screenshot and the trace of the failing test on the run.

## Must never

| Must never                                                                | Mechanism                                                                                                                                                                              | Criterion |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Production deploys while a browser test fails                             | `deploy.needs: [verify, e2e]` in `ci.yml`; `infra/coolify/deploy.sh` queues nothing when `main` is no longer the run's commit, so an older green run never ships a newer untested push | 3, 3a     |
| The e2e job reaches production, Coolify or a real secret                  | the job references no `secrets.*`, no `environment:`, and `run.mjs` builds an explicit environment with fixed e2e-only values (AD-031)                                                 | 4         |
| A failure artifact carries a real secret or customer data                 | artifacts hold only `e2e/.results` of the seeded e2e database (fake people, fake keys); traces only of failing tests                                                                   | 4, 6      |
| Local `pnpm e2e` changes behaviour (traces, retries, reports in the tree) | the CI-only settings key on `process.env.CI`; `.results/` stays ignored                                                                                                                | 7         |
| The e2e job talks to WhatsApp, an AI provider or any real outside service | `run.mjs` never starts the worker or wa-gateway (AD-031) and the AI tests use the fake provider on 127.0.0.1; the job has `permissions: contents: read`                                | 4         |
| A failed sha check deploys "just in case"                                 | `deploy.sh` exits with `::error::` and queues nothing when `git ls-remote` fails or returns nothing (tested with a fake `curl`)                                                        | 3b        |
| A flaky test hides as green with nobody told                              | Playwright marks a test passed on retry as `flaky`; the job writes a warning annotation and the step summary names it                                                                  | 5         |

## External behavior

| Behavior relied on                                                                                                                                                        | Verified by | Evidence                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub `ubuntu-latest` runners have Docker with Compose v2 (`docker compose`), so `run.mjs` can start `superbaileys-e2e`                                                  | doc         | https://github.com/actions/runner-images (Ubuntu 24.04 image lists Docker and Docker Compose v2); also proved by the S3 step of the current `verify` job, which runs `docker run` |
| A job with `needs` does not run when a needed job fails, so `deploy` is skipped                                                                                           | doc         | https://docs.github.com/actions/using-jobs/using-jobs-in-a-workflow ("If a job fails or is skipped, all jobs that need it are skipped")                                           |
| Coolify deploys the branch HEAD at clone time, not the commit of the run: `POST /api/v1/deploy` takes no sha and the apps have `git_branch: main`, `git_commit_sha: HEAD` | production  | 2026-12-21, read-only read of the web app through the Coolify connector (break round C1); `infra/coolify/deploy.sh:20-21` sends only uuid, force, cancel_previous                 |
| `git ls-remote origin refs/heads/main` works in a job after `actions/checkout@v4` on the private repo (the checkout keeps the token in the git config)                    | doc         | https://github.com/actions/checkout (`persist-credentials: true` default)                                                                                                         |
| `workflow_dispatch` on a non-main ref runs `verify` and `e2e` and skips `deploy` (`if: github.ref == 'refs/heads/main'`)                                                  | sandbox     | to be dispatched on branch `claude/project-thread-ij1tn2` before merging (slice S1); the deploy job's `if` is unchanged                                                           |
| Playwright with `CI` set: `retries` from config, `flaky` status for a test that passes on retry, `trace: 'retain-on-failure'` keeps traces only of failed attempts        | doc         | https://playwright.dev/docs/test-retries , https://playwright.dev/docs/api/class-testoptions#test-options-trace                                                                   |
| `playwright install --with-deps chromium` installs the browser for the pinned 1.63.0 into `~/.cache/ms-playwright`                                                        | doc         | https://playwright.dev/docs/ci#github-actions ; the cache key uses the pinned version                                                                                             |
| Next.js reuses `apps/web/.next/cache` between builds                                                                                                                      | doc         | https://nextjs.org/docs/app/guides/ci-build-caching (GitHub Actions example with `actions/cache`)                                                                                 |

## Shape

Reuses `pnpm e2e` (`e2e/run.mjs`, AD-031) as it is: CI calls the same command a thread runs by hand,
so there is one way to start the stack. The rules that change an outcome are workflow and
Playwright configuration; the workflow run itself is their test (slice S1 dispatches it on the
branch and S2 proves a failure blocks).

1. push to `main` (or a manual dispatch) -> `.github/workflows/ci.yml` (exists) starts `verify` (exists) and `e2e` (new) in parallel
2. `e2e` job (new) - checkout, pnpm, Node 24, ffmpeg, restores the Playwright browser cache and the Next build cache, `pnpm install --frozen-lockfile`, installs Chromium, runs `pnpm e2e` with `CI=true`
3. `e2e/run.mjs` (exists) - builds api and web, starts the compose project `superbaileys-e2e`, seeds, runs `playwright test`, removes everything
4. `e2e/playwright.config.ts` (exists) - under `CI`: 1 retry, traces on failure, `list` + `github` reporters, JSON results for the summary
5. on failure: `actions/upload-artifact` (exists, GitHub action) uploads `e2e/.results` (screenshots, traces) for 7 days; on flaky: a warning annotation and the step summary
6. `deploy` (exists) - now `needs: [verify, e2e]`; runs only when both passed on `main`; `infra/coolify/deploy.sh` (exists) gets `EXPECTED_SHA` and, before queueing the api and again before the other apps, skips with a notice when `main` has moved on

```mermaid
flowchart LR
  P[1. ci.yml on push to main] --> V[1. verify job]
  P --> E[2. e2e job]
  E --> R[3. e2e/run.mjs]
  R --> W[4. e2e/playwright.config.ts]
  W -->|fail| A[5. actions/upload-artifact]
  W -->|flaky| F[5. e2e job summary]
  V --> D[6. deploy job]
  W -->|pass| D
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                      |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                              |
| stored data | none - CI only                                                                                                                                                                                                                                                                    |
| readers     | the deploy job now waits for `e2e`; the docs that say "not in CI": `e2e/AGENTS.md`, `docs/side-effects.md` (screen row), `docs/architecture.md#production-deploy`, `docs/patterns/testing.md`, `README.md` (tests and CI paragraphs), AD-031 text                                 |
| shared code | `e2e/playwright.config.ts` - its only caller is `e2e/run.mjs` (`grep -rn "playwright.config" --include=*.mjs --include=*.ts --include=*.json .`); `infra/coolify/deploy.sh` - its only caller is the `deploy` job of `ci.yml` (`grep -rn deploy.sh`), README runbook describes it |

Data: none - nothing stored is touched.

States: none - a CI job has no state the product reads.

## Surface

None - nothing consumed outside. The workflow gains a job; no route, env var or package changes.

## Landing

| One-way door                                                           | Literal shape                                      | Alternative rejected                                                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Deploy gated on the browser tests (a new rule for every later feature) | `deploy: needs: [verify, e2e]`; recorded as AD-040 | e2e as a report only (deploy does not wait): the point of the item is to stop a broken screen before production |

- Nothing else in this change is hard to reverse

## Side effects

| Item                                                                                                               | Applies?                                                                                               | Where         |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------- |
| Deploy                                                                                                             | yes - the deploy job's needs change                                                                    | criteria 3, 9 |
| Docs                                                                                                               | yes - five docs say e2e is not in CI                                                                   | criterion 8   |
| Decisions                                                                                                          | yes - AD-040 (deploy waits for e2e)                                                                    | criterion 8   |
| Dependency                                                                                                         | yes - CI actions `actions/cache@v4`, `actions/upload-artifact@v4`; no package                          | criterion 2   |
| Env var                                                                                                            | no - `CI` is set by GitHub; no app variable                                                            | -             |
| Paid service                                                                                                       | no - GitHub Actions minutes of the private repo; the job runs a few minutes per push (see Assumptions) | -             |
| All others (audit, tenant, access, errors, queue, realtime, migration, screen, copy, WhatsApp, contact data, logs) | no - no app code changes                                                                               | -             |

## Criteria

### S1: browser tests run on every push to main (P1)

A push to `main`, or a manual run, shows an `e2e` job that runs all browser tests.

**Acceptance Criteria**

1. WHEN a commit is pushed to `main` or the `ci` workflow is dispatched THEN the workflow SHALL run a job named `e2e` that runs `pnpm e2e`, in parallel with `verify`, with a 30-minute timeout
2. The `e2e` job SHALL restore a cache of the Playwright Chromium keyed on the pinned `@playwright/test` version and a cache of `apps/web/.next/cache` keyed on the lockfile and the web sources, and SHALL install ffmpeg when the runner lacks it (the voice-note tests convert audio, AD-021)
   - first run: both caches miss and the job still passes; a second run with no change: both caches hit
3. WHEN `verify` or `e2e` fails on `main` THEN the `deploy` job SHALL NOT run
   - e2e fails, verify passes -> deploy skipped; both pass -> deploy runs as today

The deploy ships only the commit that was tested:

3a. IF `main` on GitHub no longer points at the run's commit (`github.sha`) when `deploy.sh` is about to queue the api, or later the other apps, THEN it SHALL queue nothing more, print the notice `main moved past <sha>; the newer run deploys it` and exit 0

- A pushed, then B pushed before A's deploy: A's deploy skips, B's run deploys B only if its own verify and e2e pass; no newer push: deploys as today; `EXPECTED_SHA` unset (manual run of the script): no check

A failed check never deploys:

3b. IF `EXPECTED_SHA` is set and `git ls-remote origin refs/heads/main` fails or prints nothing THEN `deploy.sh` SHALL print `::error::` with the reason, queue nothing and exit 1; the script's sha rules SHALL have tests in `pnpm verify` that run it with a fake `curl` and a local git remote

- remote unreachable -> exit 1, no `curl` call; main moved before the api -> exit 0, no call; main moves after the api -> api only; same sha -> api then the other apps

4. The `e2e` job SHALL reference no repository secret and no GitHub environment, SHALL declare `permissions: contents: read`, SHALL start no worker or wa-gateway, and its failure artifact SHALL hold only `e2e/.results`

### S2: a failure explains itself (P1)

A failing browser test leaves what is needed to see why, without rerunning it.

**Acceptance Criteria**

5. WHILE `CI` is set, WHEN a test fails THEN Playwright SHALL retry it once; IF it passes on the retry THEN the job SHALL pass and SHALL write a warning annotation `Flaky browser tests: <n>` and list their titles in the job summary
   - fails twice -> job fails; fails then passes -> job passes with the warning; passes -> no warning
6. IF a browser test fails in CI THEN the job SHALL upload the artifact `e2e-results` (screenshot and trace of the failed attempts) kept for 7 days, and the job log SHALL show the failing test's title and error (`list` and `github` reporters)
7. WHILE `CI` is not set the e2e run SHALL behave as before this change: no retry, no trace, `list` reporter only, nothing written outside `e2e/.results`

Proof before merging (PO condition 4):

10. Before the merge, a `workflow_dispatch` run on the feature branch with one deliberately failing browser test SHALL end with `e2e` red and the artifact `e2e-results` uploaded, and the failing test SHALL be reverted before the merge

### S3: docs and decision (P1)

The project says the truth about where the browser tests run.

**Acceptance Criteria**

8. The docs that said the browser tests run only by hand (`e2e/AGENTS.md`, `docs/side-effects.md`, `docs/architecture.md#production-deploy` drawing and list, `docs/patterns/testing.md`, `README.md`) SHALL say they run in the CI `e2e` job and gate the deploy, and AD-040 SHALL be a row in `.specs/STATE.md` and a line in `docs/decisions.md`, and the Chat v2 note "run `pnpm e2e` in CI" in `.specs/STATE.md` SHALL say it was done by 20-e2e-ci; `pnpm docs:check` passes
9. WHEN this change is merged to `main` THEN the run of that push SHALL show `verify`, `e2e` and `deploy` green

## Out of scope

| Excluded                                                                           | Why                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pinning each Coolify deploy to the tested commit (set `git_commit_sha` per deploy) | needs a Coolify token with write permission and changes the app settings on every deploy; criterion 3a closes the common case, a push landing in the seconds between the check and Coolify's clone remains; noted as a Backlog idea |
| Running e2e on pull requests                                                       | Pull requests run fast checks (AD-002). The browser suite runs after merge, before deployment (AD-040).                                                                                                                             |
| Sharing the build between `verify` and `e2e` (artifact of `dist/` and `.next`)     | the two jobs run in parallel, so e2e cannot wait for verify's build without making the run longer; the Next cache covers most of the build time                                                                                     |
| Sharding or more browsers (Firefox, WebKit)                                        | AD-031 fixes Chromium at two sizes; 42 tests finish in under a minute                                                                                                                                                               |
| New browser tests                                                                  | this item wires the existing suite; screens add their own tests with their features                                                                                                                                                 |
| Starting the worker or wa-gateway in e2e                                           | AD-031: e2e never starts them                                                                                                                                                                                                       |

## Assumptions

| Assumption             | Chosen default                                                  | Rationale                                                                                                                                                                           | Confirmed?              |
| ---------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Job layout             | separate `e2e` job in parallel with `verify`; deploy needs both | the backlog note said "no job verify", but a separate job keeps the total time near the slower of the two instead of their sum, and a failure names which suite broke               | y (PO proxy 2026-12-21) |
| Retries in CI          | 1 retry, flaky reported as a warning and in the summary         | a single flaky failure should not block a deploy at night, and should not hide either                                                                                               | y (PO proxy 2026-12-21) |
| Failure artifacts      | `e2e/.results` uploaded only on failure, 7 days                 | enough to debug the next morning; fake data only                                                                                                                                    | y (PO proxy 2026-12-21) |
| GitHub Actions minutes | accepted: a few minutes per push to `main`                      | private repo minutes; already spent by `verify` (about 8 min); the e2e job adds about 5 to 8 minutes per push; if the quota runs out CI stops and nothing deploys, no silent charge | y (PO proxy 2026-12-21) |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 job layout: "I approve a separate `e2e` job, in parallel with `verify`, and `deploy` needs both. The request was 'before the deploy'. 'In the verify job' described the means, not the rule. Record it as AD-040 and in the Differences from the source line." - criteria 1, 3 / AD-040 / Differences
- Q2 retries: "Yes, 1 retry in CI. If a test only passes on the retry, the job passes, but with the warning `Flaky browser tests: <n>` and the titles in the summary. If it fails twice, the deploy is blocked." - criterion 5
- Q3 artifacts: "Yes. Upload `e2e/.results` only on failure, keep it for 7 days, and only with data of the fake seed." - criteria 4, 6
- Q4 minutes: "Accepted. It is not a new paid service, it is the GitHub plan that already exists. I won't escalate. If the quota runs out, CI stops and the deploy does not happen, so it does not turn into a silent charge. Even so, note the extra cost per push in the Assumptions." - Assumptions
- Q5 must never: "The e2e job never talks to WhatsApp, an AI provider or a real external service. It uses only the fake provider and starts neither worker nor wa-gateway (AD-031)." / "If the sha check fails, the deploy does not go out. If `git ls-remote` errors, `deploy.sh` enqueues nothing and ends with an error. Never deploy 'just in case'." / "The e2e job runs with `permissions: contents: read`, nothing beyond that." - Must never, criteria 3b, 4
- Q6 tested commit: "I accept criterion 3a. If the newer run B fails, production stays on the previous version, and that is right. Pinning the commit in each Coolify deploy goes to the Backlog as an idea." - criterion 3a / Out of scope

## Differences from the source

| Source shows               | Product shows                                                     | Confirmed                |
| -------------------------- | ----------------------------------------------------------------- | ------------------------ |
| `pnpm e2e` "no job verify" | a separate `e2e` job in parallel with `verify`; deploy needs both | y - AD-040 (PO proxy Q1) |

## Sources

- Dashboard Backlog item `e2eci` "E2E tests in CI" (Ingest 2026-12-20) - binding - scope: `pnpm e2e` in CI before deploy, build cache, failure artifacts (trace/screenshot)
