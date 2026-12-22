# Production only by version, main to a dev environment

**Approved**: 2026-12-22 - product-owner proxy: "APPROVED WITH CONDITIONS": 1 (refused pin or missing sha fails a version) by criterion 3, 2 (migration rule means a later version) and 3 (dev has its own secrets and test data only) by 6 and 9, 4 (tell Renato production is frozen until setup and a version) by Landing, 5 (stale-version warning) by 5, 6 (versioned images) to the Backlog; first version `v1.0.0`; no release candidates; version for the super admin and `/health`; every version needs Renato's go - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1 - critical: 1, high: 4, all fixed - C1 a refused pin fell back to the head of `main`: a version is strict (3); H1 a Release for something not deployed: only after all four apps finished (4); H2 batched merges break "remove later": means a later version (9); H3 the domain runbooks redeployed production through `ci` on `main`: Coolify Redeploy of the pinned app (9); H4 `APP_VERSION` as a build variable would void the image cache: `envs/bulk`, runtime only (5). Medium: checkout depth, `FROM web`, event condition on the production job, one tag at a time: taken. Not taken: `concurrent_builds` stays 2, it is a server-wide setting that already served three parallel builds per merge
**Settled mid-build:** Renato chose the dev hosts: `superbaileys-dev` and `painel-dev` on criadordetecnologia.com.br, `painel-dev` on riviera.example.com
**Review:** at ecd0c73 - fresh reviewer sub-agent: 0 critical, 1 high, 2 medium, 4 low, see [review.md](review.md)
**Fix pass:** all seven fixed: dev apps back on `main` before the merge; the runbook tags with git only; the dev webhook route names exact hosts; tests pin `needs`, the tag trigger and the production uuids; comment of `pr.yml`, the four amended decisions and the `read` permission line corrected
**Side effects check:** env var, screen, copy, deploy, logs (codes and uuids only), docs, decisions - gap found: the migration row said "later release", now a later version
**Docs check:** self-hosting, architecture, CONTRIBUTING, AGENTS, testing, development, side-effects, decisions, `pr.yml` comment - all updated; `pnpm docs:check` green

## Problem

Every merge into `main` goes straight to production, so customers get each change as soon as its
tests pass and nobody can try it first. Renato decided on 2026-12-22: "it keeps publishing, to a dev
environment; to production, ONLY with a version", and then: "in the DevOps Coolify, you can create a
dev environment there and set up another domain". Backlog item `o00y6it4ewxg1fvunz5l`.

When this ships, a merge into `main` updates a separate dev installation on its own domain, and
production changes only when an administrator creates a version tag `vX.Y.Z`; the running version
shows in Admin and in the health answers, and each version has a GitHub Release with notes.

## Must never

| Must never                                                                  | Mechanism                                                                                                                                                                                                           | Criterion |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A push to `main` or a manual run changes production                         | the production job runs only on a push of a `v*` tag; the dev job has other app uuids and another secret, and the dev token is limited to the dev apps                                                              | 1, 2      |
| Production gets a commit that is not on `main`, a pre-release or an old tag | `release-gate.sh` before anything is queued: strict `vX.Y.Z`, commit reachable from `main`, highest version tag, tag still on the tested commit                                                                     | 3         |
| Dev reads or writes production data, or runs a production WhatsApp session  | own Postgres, Redis, S3, secrets and Docker network; no production variable is copied; numbers are linked by hand in dev                                                                                            | 6         |
| Dev takes production's web traffic                                          | the `web-coolify` labels name one global Traefik router for `/api/hooks/` on every host: two apps with them would share it. Dev builds another target with other names, bound to the dev host, with higher priority | 7         |
| Dev starves production on the shared server (2 vCPU, 8 GB)                  | memory limit on every dev container, lower CPU share                                                                                                                                                                | 8         |

## External behavior

| Behavior relied on                                                               | Verified by | Evidence                                                                                                                     |
| -------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| The server has room: 3.7 of 8.3 GB memory in use, CPU about 20%, disk 33%        | observation | Coolify server metrics, 24 h to 2026-12-22 06:15 UTC (peak 4.0 GB during builds)                                             |
| Traefik merges routers of the same name from several containers into one service | doc         | https://doc.traefik.io/traefik/providers/docker/ ; labels of target `web-coolify` in `Dockerfile`                            |
| A GitHub environment limited to `main` refuses a job that runs on a tag          | doc         | https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#deployment-branches-and-tags |
| Only administrators can create, move or delete tags in this repository           | observation | ruleset 30082005 `Tags - Admin writes only`                                                                                  |

## Shape

1. Push to `main` -> `ci.yml`: `verify` and `e2e` (exist) -> `deploy-dev` (new; environment
   `development`, secret `DEVOPS_DEV_TOKEN`) -> `deploy.sh` with the dev app uuids and
   `APP_VERSION=dev-<sha7>`. No token: notice, skip.
2. Push of a tag `v[0-9]+.[0-9]+.[0-9]+` -> the same `verify` and `e2e` on the tag's commit ->
   `deploy-production` (was `deploy`; environment `production`, secret `DEVOPS_TOKEN`) ->
   `release-gate.sh` (new) -> `deploy.sh` with `EXPECTED_REF=refs/tags/<tag>`, `APP_VERSION=<tag>`
   -> job `release` (new; the only job with `contents: write`) creates the GitHub Release with
   generated notes, or leaves an existing one.
3. `deploy.sh` compares `EXPECTED_SHA` with `EXPECTED_REF` (default `refs/heads/main`; an annotated
   tag is read through `^{}`), and sets the `APP_VERSION` variable of each app before it queues it.
   A failure to set it warns and never stops a deploy. For a tag the script is strict (criterion 3).
4. `/health` already returns `APP_VERSION`; Admin (super admin only) shows it, read by the server page.
5. Coolify environment `development`: `infra/coolify/infra.dev.yml` (Postgres, Redis, S3 on network
   `superbaileys-dev`), and four Dockerfile apps like production's; web target `web-coolify-dev`.
   The dev hosts are one level deep, so a proxied Cloudflare certificate covers them.

One-way doors: none. Tags can't be reused, but a bad version is followed by the next one.

## Criteria

1. A push to `main` with green tests deploys that commit to the four dev apps, and queues, pins or
   sets nothing on a production app.
2. The production job is skipped for a push to `main` and for `workflow_dispatch`.
3. A version tag deploys its commit to production; the gate fails, with nothing queued, for: a
   pre-release or malformed tag, a commit not on `main`, a tag lower than an existing version, a tag
   that moved or was deleted, a repository that cannot be read, a refused pin, a missing sha.
4. Only after the four production apps finished at the tag's commit, a GitHub Release exists for the tag with notes; an incomplete deploy is red and creates none; a rerun or a Release
   made by hand before is not an error.
5. `/health` and Admin show `vX.Y.Z` in production and `dev-<sha7>` in dev; without the variable
   Admin shows no version line; a refused variable write warns and the deploy goes on.
6. No secret value is shared between the two environments and no dev app is on the production network.
7. `/api/hooks/` on production hosts reaches production web and on the dev host reaches dev web.
8. Every dev container has a memory limit.
9. The guides explain dev, how to release and how to undo a bad version.

## Undoing a version

Migrations only go forward, so production never goes back to an older tag: revert on `main`, tag the
next patch. In an emergency an operator uses Coolify's own Rollback on the app.

## Side effects

| Item      | Applies? | Where                                                                                           |
| --------- | -------- | ----------------------------------------------------------------------------------------------- |
| Env var   | yes      | `APP_VERSION` (exists in health), set by `deploy.sh`; a plain Docker install leaves it unset; 5 |
| Screen    | yes      | Admin version line; 5                                                                           |
| Copy      | yes      | one key, both catalogs                                                                          |
| Deploy    | yes      | everything here                                                                                 |
| Docs      | yes      | self-hosting, architecture, CONTRIBUTING, AGENTS, testing, README                               |
| Decisions | yes      | AD-085, amends AD-030, AD-040, AD-042 and AD-049                                                |
| Others    | no       | no route, table, queue, realtime, contact data or WhatsApp change                               |

## Out of scope

Images in a registry (Coolify builds the tag's commit, as today); release candidates (dev already
gets `main`); copying production data to dev; choosing versions automatically.

## Landing

1. Set the branch of the dev apps to `main` (they were built from the topic branch to test them), then
   merge: `main` stops deploying to production, which stays at its pinned commit. Dev deploys start
   when its token exists.
2. Renato, once: the DNS record of the dev domain; a Coolify token limited to the four dev apps, saved
   as secret `DEVOPS_DEV_TOKEN` of the GitHub environment `development`; and in the environment
   `production` a tag rule `v*` in place of the branch rule `main`.
3. The first version waits for Renato's go-ahead.
