# Deploy only the tested commit

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE, on these conditions: 1. Criterion 9 is mandatory. If it fails, escalate to Renato and do not switch trigger or orchestrator on your own. 2. Renato's steps include the five points in Q2. 3. In pinned mode, a 401/403 when reading the api deployment fails red before the other three are pinned, and this is tested. 4. Add the Must-never rows and the criterion-5 case from Q5, and align the Out-of-scope webhook reason with Landing. 5. The README runbook explains the Redeploy behavior and the unpin rollback." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** sent at d89d644 - fresh reviewer sub-agent on `2189d66..d89d644`
**Fix pass:** done - review had no findings; from its notes, closed criterion 7 gaps: `ci.yml` comments and `docs/architecture.md#production-deploy` now name the fallback and the Redeploy behavior, README names where the app uuids are and what a run by hand without `EXPECTED_SHA` builds; no script change
**Side effects check:** all rows of `docs/side-effects.md` walked against `2189d66..HEAD` - applied: deploy (`deploy.sh` pins and checks the commit), docs (README runbook, `docs/architecture.md#production-deploy`, `docs/patterns/testing.md`, `ci.yml` comments), decisions (AD-049 row + index line, AD-040 pointer), secret (`DEVOPS_TOKEN` needs `write`, Renato's step, no change by the thread); no app code, table, route, queue, realtime, env var, migration, screen, copy, WhatsApp, contact data, log line of the apps, dependency or paid service touched
**Docs check:** re-read `docs/architecture.md#production-deploy`, README `## Continuous deployment (Coolify)`, `docs/patterns/testing.md`, `.github/workflows/ci.yml`, `docs/decisions.md`, `CONTRIBUTING.md#branches-and-protection` (no deploy text to change) - updated for AD-049; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 once an app is pinned, the 403 fallback and a script revert rebuild the stale pin forever while CI shows green: criterion 6 now reads each app's `git_commit_sha` and fails red when one is pinned while the token cannot write, Landing gives the unpin step before a revert; H2 pinning all four before the api deploys leaves web, worker and gateway pinned to a commit the api may never get (a Redeploy or Restart would build it): criterion 1 now pins the api, deploys and waits, and only then pins the other three; H3 Coolify 4.7.13 tokens can be scoped to chosen resources, so team-wide `write` is not needed: new Must-never row and criterion 8 ask Renato for a token scoped to the four apps with `read`, `deploy`, `write` only; H4 the deployed-`commit` check only repeats Coolify's queue record and the source says pinning did not work: the source's note is reconciled under `## Differences from the source` (it was an inference, no run recorded), criterion 3 is named a consistency check, and new criterion 9 proves the checkout in production from the first pinned deployment's log after Renato's step; also corrected the webhook rejection reason (per-app secrets and auto deploy on, not "every app at once")

## Problem

Coolify builds whatever `main` points at when it clones, not the commit the CI run tested. Today
`infra/coolify/deploy.sh` (AD-040) reads `main` before it queues the api and again before it queues
web, worker and wa-gateway, and stops when `main` has moved on. Two gaps remain. A push that lands
in the seconds between that check and Coolify's clone ships an untested commit to production. And
when pushes follow each other, the second check stops the run after the api: the api runs the new
commit while web, worker and wa-gateway stay on the old one until the next quiet push. Who pays:
Renato's agencies, who meet an untested build or a panel whose api and web disagree, and every
feature thread, because the factory merges several PRs an hour. Evidence: backlog item `deploysha`
(found by 20-e2e-ci, Ingest 2026-12-21); no incident is recorded.

When this ships, each production deploy builds exactly the commit whose `verify` and `e2e` jobs
passed, and api, web, worker and wa-gateway end on that same commit, however many pushes follow.

## Must never

| Must never                                                                       | Mechanism                                                                                                                                                                            | Criterion |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Production builds a commit whose `verify` or `e2e` did not pass                  | `deploy.sh` sets `git_commit_sha` = `EXPECTED_SHA` on each app right before it queues that app; Coolify clones and checks out that sha (proved once in production, criterion 9)      | 1, 3, 9   |
| An app is left pinned to a commit the api never got                              | the api is pinned, deployed and waited for first; web, worker and gateway are pinned only after the api deployment finished at that sha                                              | 1         |
| Production silently stops shipping (a stale pin rebuilt while CI is green)       | without the write permission the script reads every app's `git_commit_sha` and fails red when one is pinned; the unpin step is in the runbook                                        | 6         |
| A secret or a full app or deployment body is printed in the CI log (AD-006)      | the script prints only the app uuid, the HTTP code, `git_commit_sha` and the deployment `commit`/`status`; bodies stay in temp files                                                 | 1, 5, 6   |
| The infra app (`0ecz64xdutjoihtdjmlriphr`) is pinned or deployed                 | the script only touches `API_APP` and `OTHER_APPS` (AD-030); the token Renato makes does not select the infra app                                                                    | 1, 8      |
| The CI credential reaches more than the four apps                                | the token Renato makes is scoped to the four app resources with `read`, `deploy`, `write` only (no `root`, `delete` or `:sensitive`)                                                 | 8         |
| Production goes back to an older commit                                          | the run still stops before queueing anything when `main` has moved past its commit (an older run finishing late never deploys); runs are serialized by the `deploy-production` group | 4         |
| Only some apps get the new commit while the others keep an old one (pinned mode) | in pinned mode no check runs between the api and the other apps: once the api is queued, the other three are queued at the same sha                                                  | 2         |
| A deploy goes out "just in case" when a step fails                               | any pin answer other than 2xx or 401/403 fails the run with `::error::` before anything is queued; a deployed commit that differs from `EXPECTED_SHA` fails the run                  | 3, 5      |
| The deploy breaks while the token lacks the write permission (before any pin)    | a 401/403 on the first pin, with every app still on `HEAD`, falls back to today's behavior (AD-040 checks before each queue) with a `::warning::` that names the missing permission  | 6         |
| A production secret, webhook or Coolify setting is changed by this thread        | the change is code only; giving the token the write permission is Renato's step (escalated with exact steps)                                                                         | 8         |

## External behavior

| Behavior relied on                                                                                                                                                                                                                      | Verified by | Evidence                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/deploy` passes no commit, and `queue_application_deployment` then uses the app's `git_commit_sha` (`$commit ?: ($application->git_commit_sha ?: 'HEAD')`)                                                                 | doc         | Coolify v4.7.13 source (tag `cd400c4`, read 2026-12-21): `app/Http/Controllers/Api/DeployController.php:572-581` (no `commit:` argument), `bootstrap/helpers/applications.php:34`                                                  |
| The deployment job resolves the branch head only when the commit is empty or `HEAD`; otherwise it clones and runs `git checkout <sha>` (with shallow clone it fetches the branch tips, then the full history when the sha is not a tip) | doc         | v4.7.13 `app/Jobs/ApplicationDeploymentJob.php:4285-4297` and `shouldResolveBranchHeadCommit()` at 4356-4361; `app/Models/Application.php:2200-2222` (checkout of `$commitToUse`)                                                  |
| `PATCH /api/v1/applications/{uuid}` accepts `git_commit_sha` and needs the token ability `write`                                                                                                                                        | doc         | v4.7.13 `routes/api.php:273` (`api.ability:write`), `ApplicationsController.php:3721` (`git_commit_sha` in the allowed fields)                                                                                                     |
| A token without `write` gets 403 (missing ability) from that route, not a silent success                                                                                                                                                | doc         | Laravel Sanctum ability middleware used by `api.ability`; the fallback also treats 401 the same way                                                                                                                                |
| `GET /api/v1/deployments/{uuid}` returns the deployment's `commit` (the sha it built) and `status`                                                                                                                                      | production  | 2026-12-21 read-only Coolify connector `list_deployments` of the api app: each deployment carries `commit` (`2189d66b...` for the 08:42 UTC deploy) and `status: finished`; `deploy.sh` already reads `status` from the same route |
| The production apps are Dockerfile apps on `git_branch: main` with `git_commit_sha: HEAD` today                                                                                                                                         | production  | 2026-12-21 read-only `get_application zm8n6umblcrh2fwc63kovgsy`                                                                                                                                                                    |
| Coolify tags the built image with the commit, so deploying the same sha again reuses it                                                                                                                                                 | doc         | v4.7.13 `ApplicationDeploymentJob.php:1873` (`dockerImageTag` = commit)                                                                                                                                                            |
| Coolify 4.7.13 API tokens can be limited to selected projects, environments or resources, and the `applications`, `deploy` and `deployments` routes accept such a token                                                                 | doc         | v4.7.13 `app/Livewire/Security/ApiTokens.php:274-293` (`scopeMode` `team` or `selected`), `app/Http/Middleware/ApiAbility.php:16-26` (`SCOPED_ACCESS_ROUTES`)                                                                      |
| `GET /api/v1/applications/{uuid}` returns `git_commit_sha` with the `read` ability                                                                                                                                                      | production  | 2026-12-21 read-only `get_application` shows `git_commit_sha: HEAD`; `routes/api.php:271` (`api.ability:read`)                                                                                                                     |
| The deployment's `commit` is the queue row's value (set from `git_commit_sha` at queue time; rewritten only when it was `HEAD`), so it is Coolify's record, not proof of the checkout                                                   | doc         | v4.7.13 `bootstrap/helpers/applications.php:34`, `ApplicationDeploymentJob.php:4285-4290`; the checkout itself is proved by criterion 9                                                                                            |
| GitHub keeps at most one pending job per concurrency group and does not cancel the running one with `cancel-in-progress: false`                                                                                                         | doc         | https://docs.github.com/actions/using-jobs/using-concurrency                                                                                                                                                                       |

## Shape

Reuses `infra/coolify/deploy.sh` and its fake-`curl` tests in `scripts/ci/ci.test.ts`; adds no
trigger, webhook or secret. The rules (pin, fallback, commit check) live in the script, which
`pnpm ci:check` runs against a fake Coolify.

1. `deploy` job of `.github/workflows/ci.yml` (exists) - unchanged inputs: `EXPECTED_SHA`, `API_APP`, `OTHER_APPS`, `DEVOPS_URL`, `DEVOPS_TOKEN`
2. `deploy.sh` (exists) - checks `main` once (AD-040 rule, unchanged), then pins the api: `PATCH /applications/<api>` `{"git_commit_sha": EXPECTED_SHA}`
3. `deploy.sh` - queues the api, waits, checks the deployed `commit`; then pins web, worker and gateway, queues them at once, waits, checks each `commit`
4. fallback - when the api pin answers 401/403: reads every app's `git_commit_sha`; all `HEAD` -> warning, then today's path (check before each queue); any pinned -> error, nothing queued

```mermaid
sequenceDiagram
    participant J as CI deploy job
    participant G as GitHub (main)
    participant C as Coolify API
    J->>G: 1. ls-remote main (stop if moved)
    J->>C: 2. PATCH git_commit_sha (api)
    J->>C: 3. POST /deploy api, poll, check commit
    J->>C: 3. PATCH git_commit_sha (web, worker, gateway)
    J->>C: 3. POST /deploy web,worker,gateway, poll, check commits
```

**Changes underneath**

| Front       | What changes                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                   |
| stored data | Coolify apps' `git_commit_sha` becomes the last deployed tested sha instead of `HEAD`; a "Redeploy" in the Coolify panel then rebuilds that sha, not the newest `main` |
| readers     | README runbook and `docs/architecture.md#production-deploy` describe the pin and the Redeploy behavior; AD-040 text gets a pointer to AD-049                           |
| shared code | `infra/coolify/deploy.sh` - only caller the `deploy` job (`grep -rn deploy.sh`)                                                                                        |

Data: none in the app database.

States: none - a deployment's states (queued, in_progress, finished, failed, cancelled, skipped) are read exactly as `wait_for` reads them today; this change adds only the `commit` comparison on `finished`.

## Surface

None - no route, env var or package. The Coolify token needs the `write` ability for pinned mode.

## Landing

| One-way door | Literal shape | Alternative rejected |
| ------------ | ------------- | -------------------- |
| none         | -             | -                    |

- Nothing in this change is hard to reverse. To go back to AD-040: first set Git Commit SHA back to `HEAD` on the four apps in Coolify (Renato's step, in the README runbook), then revert the script; reverting the script alone would rebuild the last pin
- Rejected trigger: Coolify's manual GitHub webhook (`/webhooks/source/github/events/manual`) carries the commit, but it needs a webhook secret per app (four new production secrets) and the apps' auto deploy turned on (`Application.php:1875-1881`), which the runbook keeps off so nothing deploys before CI
- Rejected: building images in CI and deploying by tag: a new registry and pull credentials on the server (new production secret, bigger change)

## Side effects

| Item                                                                                                                           | Applies?                                                                             | Where        |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------ |
| Deploy                                                                                                                         | yes - the deploy script pins the commit                                              | criteria 1-6 |
| Docs                                                                                                                           | yes - README runbook, `docs/architecture.md#production-deploy`                       | criterion 7  |
| Decisions                                                                                                                      | yes - AD-049                                                                         | criterion 7  |
| Env var / secret                                                                                                               | no new one; `DEVOPS_TOKEN` needs the `write` ability for pinned mode (Renato's step) | criterion 8  |
| Paid service                                                                                                                   | no                                                                                   | -            |
| All others (audit, tenant, access, errors, queue, realtime, migration, screen, copy, WhatsApp, contact data, logs, dependency) | no - no app code changes                                                             | -            |

## Criteria

### S1: every app builds the tested commit (P1)

A push to `main` deploys api, web, worker and wa-gateway at the sha its tests passed on.

**Acceptance Criteria**

1. WHEN `EXPECTED_SHA` is set and `main` is still that commit THEN `deploy.sh` SHALL send `PATCH /api/v1/applications/<api>` with `{"git_commit_sha":"<EXPECTED_SHA>"}` before it queues the api, and the same PATCH for web, worker and wa-gateway only after the api deployment finished at that sha and before it queues them
   - api deployment fails -> web, worker and gateway are neither pinned nor queued
   - IF reading the api deployment answers 401/403 in pinned mode THEN `deploy.sh` SHALL print `::error::`, pin and queue nothing more and exit 1 (fallback mode keeps today's warning)
2. WHILE pinned, WHEN the api deployment finished THEN `deploy.sh` SHALL queue the other three apps without reading `main` again, so a push that lands while the api deploys does not stop them
   - B pushed while A's api deploys: A still queues web, worker, gateway at A; B's run then deploys B
3. (consistency check of Coolify's record) WHEN a deployment ends `finished` and its `commit` is not `EXPECTED_SHA` THEN `deploy.sh` SHALL print `::error::deployment <id> built <commit>, not <EXPECTED_SHA>` and exit 1 (after waiting for the other deployments already queued)
4. IF `main` has moved past `EXPECTED_SHA` when the run starts THEN `deploy.sh` SHALL pin nothing, queue nothing and exit 0 with the AD-040 notice (unchanged)

### S2: failures stop safely (P1)

A failed pin never deploys, and a token without the write permission keeps today's deploy.

**Acceptance Criteria**

5. IF a pin answers anything other than 2xx, 401 or 403 (network error, 404, 422, 5xx), or a pin of web, worker or wa-gateway answers 401/403, THEN `deploy.sh` SHALL print `::error::` naming the app and the HTTP code, queue nothing more and exit 1
   - the worker pin fails after web was pinned -> nothing of the three is queued; web is pinned to the sha the api already runs, so nothing mixed is ever built
6. IF the api pin answers 401 or 403 THEN `deploy.sh` SHALL read `git_commit_sha` of every app (`GET /api/v1/applications/<uuid>`): WHEN all are `HEAD` (or empty) it SHALL print `::warning::DEVOPS_TOKEN cannot write apps, so Coolify builds the head of main; give the token the write permission` and continue exactly as AD-040 (check before each queue, no commit check); IF any app holds another value, or a read fails, THEN it SHALL print `::error::<app> is pinned to <value> but DEVOPS_TOKEN cannot write apps, so a deploy would rebuild it; give the token the write permission or set Git Commit SHA back to HEAD`, queue nothing and exit 1
   - the script's pin rules SHALL have tests in `pnpm ci:check` with the fake `curl`: pinned happy path, push during the api, api deployment fails (others not pinned), 403 fallback with `HEAD`, 403 with a stale pin, 500 pin, wrong deployed commit, `EXPECTED_SHA` unset (no pin, as today)

### S3: docs, decision, and the token (P1)

7. README `## Continuous deployment (Coolify)`, `docs/architecture.md#production-deploy` and the deploy comments in `.github/workflows/ci.yml` SHALL describe the pin, the fallback and that a Coolify Redeploy rebuilds the last deployed sha; AD-049 SHALL be a row in `.specs/STATE.md` and a line in `docs/decisions.md`; `pnpm docs:check` passes
8. The thread SHALL NOT change the Coolify token, GitHub secrets or Coolify settings; it SHALL send Renato the exact steps to create a Coolify API token scoped to the four app resources (named with their uuids, the infra app not selected) with only `read`, `deploy` and `write`, to replace `DEVOPS_TOKEN` under the same name where it lives today, saying that the script will then set Git Commit SHA on those four apps on every deploy, asking him to revoke the old token after the first green pinned deploy, and giving the unpin rollback; and WHEN this is merged THEN the `main` run SHALL show `verify`, `e2e` and `deploy` green (in fallback mode until Renato's step)
9. WHEN the first deploy runs after Renato's step THEN its api deployment log in Coolify SHALL show the checkout of `EXPECTED_SHA` (the "Importing ... (commit sha <sha>)" line and no branch-head lookup), checked read-only through the Coolify connector; the result goes on `**Settled mid-build:**` or, if it fails, to Renato

## Out of scope

| Excluded                                         | Why                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Coolify GitHub webhook trigger                   | one webhook secret per app and auto deploy turned on; see Landing                     |
| Images built in CI and pushed to a registry      | new registry credentials on the server; much larger change                            |
| Deploying intermediate commits skipped by pushes | the newest tested commit contains them; GitHub drops the pending older deploy         |
| Resetting `git_commit_sha` to `HEAD` after a run | the pinned sha is the truth of what runs; Redeploy rebuilding it is the safer default |

## Assumptions

| Assumption               | Chosen default                                                                 | Rationale                                                                                                     | Confirmed?              |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Trigger                  | keep the API deploy, pin `git_commit_sha` first                                | keeps api-first order and the existing waits; no new secret                                                   | y (PO proxy 2026-12-21) |
| Token permission         | ask Renato for a new token scoped to the four apps (`read`, `deploy`, `write`) | a production credential change, so Renato decides; scoping keeps the infra app, servers and keys out of reach | y (PO proxy 2026-12-21) |
| Fallback without `write` | keep the AD-040 behavior with a warning                                        | merging must not break deploys before Renato's step; a stale pin fails red                                    | y (PO proxy 2026-12-21) |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 trigger and the source difference: "Accepted. The backlog item's real requirement is 'the build uses exactly the commit that passed verify and e2e', and the webhook was only offered as an example. [...] Because the departure rests on reading the code, criterion 9 (checking the real checkout in production) is mandatory, not optional. If criterion 9 shows a branch-head lookup or any sha other than `EXPECTED_SHA`, that is the case where Coolify 4.7.13 does not allow it. It goes to Renato before any other trigger or orchestrator is tried." - criteria 1, 9 / Differences / AD-049
- Q2 token: "Agreed. A production credential is Renato's call, and scoping it to the four apps keeps the infra app, servers and keys out of reach. The steps sent to Renato must also: say exactly where `DEVOPS_TOKEN` lives today and replace it there under the same name; name the four resources by app name and uuid, and state that the infra app `0ecz64xdutjoihtdjmlriphr` must not be selected; tell him that the deploy script will change Git Commit SHA on those four apps on every deploy; ask him to revoke the old token once the first pinned deploy is green and criterion 9 is checked; include the unpin steps as the rollback." - criterion 8
- Q3 fallback rules: "Agreed. [...] In pinned mode, a 401/403 when reading the api deployment must fail red without pinning or queueing the other three. [...] The only exception is fallback mode, which keeps today's warning. Add that case to the fake-`curl` tests." - criteria 1, 6
- Q4 pin after a deploy: "Keep pinned. Resetting to HEAD would make a Coolify-panel Redeploy build an untested head of `main` [...] The README runbook must say this plainly: Redeploy rebuilds the last tested sha, and to ship newer code you push to `main`." - criterion 7 / Out of scope
- Q5 must never: "Add: no secrets or app bodies in the log (AD-006) [...] it prints only the app name, the HTTP code, `git_commit_sha` and the deployment `commit`/`status`; no operational changes to the infra app; mixed apps from a partial pin failure named in criterion 5. Also align the Out of scope webhook reason with Landing." - Must never, criterion 5, Out of scope
- Q6 escalations: "None. Nothing contradicts the vision; no paid service; reversible (unpin, then revert the script); it stays on Coolify. Only the token step goes to Renato, plus the result of criterion 9 if it fails." - criterion 8

## Differences from the source

| Source shows                                                                                                                                                   | Product shows                                                                                                                                                                                                                                                                   | Confirmed                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| the note that pinning `git_commit_sha` does not change what is built, and the scope "swap the deploy trigger, for example for Coolify's manual GitHub webhook" | the trigger stays the API deploy and the app's `git_commit_sha` is pinned per deploy: the v4.7.13 source checks out a pinned sha (External behavior rows 1-2); the note came from 20-e2e-ci's out-of-scope reasoning, with no run recorded; criterion 9 proves it in production | y - AD-049 (PO proxy Q1; criterion 9 mandatory) |

## Sources

- Dashboard Backlog item `deploysha` (deploy only the tested commit, a follow-up of the zero-downtime deploy) (Ingest 2026-12-21) - binding - scope: a trigger that carries the commit so the build uses the tested commit; api, worker, web and wa-gateway deployed together even with consecutive pushes; escalate before changing orchestrator; reuse `deploy.sh`
