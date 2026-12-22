# Docker images for each version

**Approved**: 2026-12-22 - product-owner proxy: "APPROVED WITH CONDITIONS" - Approved by proxy under Renato's standing
authorization of 2026-12-20. Conditions: 1 (guide without the repository) by 7 and 10; 2 (backup and restore of database and
files, tested) by 12; 3 (`next` to `stable`) by 13; 4 (local changes) by 10; 5 (update from the version before, in CI) to
the Backlog as an idea; 6 (README) by 10. Only the owner: public packages, the next version, who gets access
**Settled mid-build:** none
**Review:** sent at 58f6526 - 2 high, 1 medium, 2 low, see [review.md](review.md)
**Fix pass:** done - all five: `restore` refuses a folder that is not the install's own when the server has data of that name, and
reads the backup whole beside the live data before it replaces it (1, 2); `update` pulls every image of the new compose before
anything stops (3); `init` takes the files of the version it installs (4); a channel written by hand becomes an exact version (5).
Of the notes: a backup carries `docker-compose.override.yml`, a failed step inside it stops the update, quotes in `.env`
**Break the plan:** round 1 - critical: 2, high: 4, all taken - C1 a second install took over the first, same project name:
`init` refuses and takes a name (8); C2 packages inherit the repository's access, and adding an agency there would give it the
code: the owner's steps in the guide (4); H1 mixed versions after a failed pull: exact version in `.env`, all pulled first, api
channel last (13); H2 a registry error read as "not there": only "not found" pushes (5); H3 no way back: `restore` (12); H4 a
deleted tag let a channel go back: what it holds counts (6)

**Side effects check:** env var, deploy, logs, docs, decisions - gap found: the env var row did not name the generated compose
**Docs check:** self-hosting, architecture, self-hosted-runner, side-effects, docs-maintenance, decisions, README, AGENTS,
CONTRIBUTING - all but CONTRIBUTING updated

## Problem

Whoever installs SuperBaileys on a server of their own needs the source code, which is private, and compiles
it there: gigabytes of memory, several minutes at each update, and a result that nobody tested. Backlog item
`imagens-versionadas`, approved and queued by the owner: publish the images of each version in a registry
"so an agency installs or updates without compiling" (translated), with channel tags for stable and
pre-release, an example compose that migrates on start, and a guide to install and update.

When this ships, an agency with access to the images installs with one folder and two
commands, and updates with one.

## Must never

| Must never                                                                           | Mechanism                                                                                                                                                                          | Criterion |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A release candidate, a manual run or a push to `main` reaches production             | `deploy-production` refuses a ref name with `-`; `release-gate.sh` already refuses such a tag                                                                                      | 1         |
| Agencies get images of a version that production does not run                        | `images` waits for `deploy-production` and its output `deployed`                                                                                                                   | 2         |
| `v1.2.3` is one thing today and another tomorrow                                     | `publish.sh` pushes only what is missing, and fails on an image of another commit, or a registry that does not answer                                                              | 5         |
| A channel goes back to an older version, whose code meets a newer database           | `channels.sh` compares with every tag, and with what the channels hold; a rerun of an older version moves nothing                                                                  | 6         |
| Broken images are published                                                          | `smoke.sh` installs them in an empty folder, as the guide says, before the sign-in to the registry                                                                                 | 3         |
| The code becomes public                                                              | a new package on ghcr.io is private; nothing here changes visibility, which cannot be undone and stays the owner's choice; the guide says never to add an agency to the repository | 4         |
| A secret goes into an image or stays on the runner                                   | `.dockerignore`, no build argument, no secret in the job but its own token; sign-in in a temporary folder that is removed                                                          | 4         |
| An agency's `.env` or data is overwritten, or a test install takes over the live one | `init` stops when `.env` or the volume of that name exists; `update` changes one line; the archive holds no `.env`                                                                 | 8         |
| An update or a way back loses data                                                   | `update` makes a backup before it changes anything and refuses an older version; `restore` is tested before every publication                                                      | 12, 13    |

## External behavior

| Behavior relied on                                                                                                                 | Verified by | Evidence                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------- |
| Storage and bandwidth of ghcr.io are free, private too; a change is announced a month before                                       | doc         | https://docs.github.com/en/billing/concepts/product-billing/github-packages                                     |
| A new package is private; public cannot be undone; a person can get Read on one package                                            | doc         | https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility  |
| Pulling needs a classic token with `read:packages`; a workflow's own token may push                                                | doc         | https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry |
| The job's token may create the packages from the self-hosted runner                                                                | sandbox     | 2026-12-22, run 51178809482, see `Trial`                                                                        |
| The runner's Docker (1 GiB of memory, no root) packages and runs the seven services                                                | sandbox     | 2026-12-22, run 51178809482; locally they take about 730 MiB                                                    |
| `--build-context build=<folder>` replaces the stage `build` of the Dockerfile                                                      | sandbox     | 2026-12-22, buildx 0.39: the four images built and installed                                                    |
| Release API: `target_commitish` is unused when the tag exists; workflow files can need a permission that Actions tokens never have | doc         | https://docs.github.com/en/rest/releases/releases - that it caused the 403 of `v1.0.0` is likely, not proven    |

## Shape

It reuses the root `Dockerfile` and `docker-compose.yml`; nothing is described twice. The rules (which channel
moves, what may be pushed) are shell scripts tested by `pnpm ci:check`.

1. A tag `vX.Y.Z` -> `ci.yml` (exists): `verify`, `e2e`, `deploy-production` -> job `images` (new).
   A tag `vX.Y.Z-rc.N` -> `verify`, `e2e` -> `images`. A manual run with `images` -> the same without step 4.
2. `infra/images/build.sh` (new): compiles on the runner, which has 3 GiB, as the job `e2e` does, and packages in
   Docker, which has 1 GiB, giving the Dockerfile a folder in place of its stage `build`.
   On top: `APP_VERSION`, labels, and in the api image the files of the install at `/install`.
3. `infra/images/smoke.sh` (new): takes the files out of the image and runs `superbaileys.sh` in an empty folder.
4. `infra/images/publish.sh` (new): tag still on the tested commit and on `main`; pushes the four; then
   `infra/images/channels.sh` (new) says which channels move.
5. `infra/install/docker-compose.yml` (new) is made by `infra/install/generate.mjs` from the root one: images in
   place of `build`, the mounted files inside it, no LiteLLM. A test fails when it is not up to date.
6. `infra/install/superbaileys.sh` (new): `init`, `start`, `update`, `backup`, `restore`, for the operator.
7. The job `release` (exists) stops sending `target_commitish` (its thread handed the fix over).

```mermaid
flowchart LR
  T[1. tag] --> C[1. ci: tests, production] --> I[1. images] --> B[2. build.sh] --> S[3. smoke.sh] --> P[4. publish.sh] --> G[(ghcr.io)]
  C --> L[7. release]
  R[docker-compose.yml] --> M[5. generate.mjs] --> B
  G --> O[6. superbaileys.sh on the agency's server]
```

Data: none

States: none - the packages only gain tags; a tag or package that was removed is read as "not there" and published again by a rerun

**Changes underneath**

| Front       | What changes                                                                         |
| ----------- | ------------------------------------------------------------------------------------ |
| domain      | AD-085 said "no release candidates": they now exist for images only, never deployed  |
| stored data | nothing                                                                              |
| shared code | none: the root compose and Dockerfile do not change, so Coolify builds what it built |

## Landing

| One-way door                   | Literal shape                                                                          | Alternative rejected                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Names that installs write down | `ghcr.io/renatodts/superbaileys-<api, worker, wa-gateway, web>:<vX.Y.Z, stable, next>` | one package with the app in the tag: access and channels would mix; `latest`: people get it without choosing |

- `v1.0.0` gets no images: they start with the next version, which waits for the owner's go-ahead.

## Trial

Before the merge, a temporary commit on the topic branch lets the job push the tag `trial` once, to prove the
token, the runner and the pull; it is reverted. Done 2026-12-22 (run 51178809482): built, installed, restored and
pushed from the runner in four minutes; a package or tag that is missing answers "not found"; a visitor gets 401. The private tag `trial` stays, no document names it.

## Criteria

### S1: a version has images (P1)

1. A tag `vX.Y.Z-rc.N`, a manual run and a push to `main` SHALL never start `deploy-production`.
2. WHEN `vX.Y.Z` is tagged THEN `images` SHALL run only after `deploy-production` said `deployed=true`; for
   `vX.Y.Z-rc.N`, after `verify` and `e2e` passed. A failure of `images` SHALL not affect the deploy or the Release.
3. IF an image does not start, a service is not healthy, the panel or the api does not answer, FFmpeg is missing
   or an app says another version THEN nothing SHALL be pushed.
4. The job SHALL use only its own token, keep no sign-in on the runner and leave the packages private.
5. IF the tag moved, is not on `main`, or an image of that version exists from another commit THEN the job SHALL
   fail with nothing pushed over it; WHEN it exists from the same commit THEN it SHALL be kept.
6. Channels: `stable` is the highest version; `next` the highest of versions and candidates.
   - `v1.10.0` with `v1.9.0` there → both; `v1.3.0-rc.1` over `v1.2.0` → `next`; `v1.2.1` beside `v1.3.0-rc.1` →
     `stable`; `v1.3.0` over `v1.3.0-rc.10` → both; a rerun of `v1.2.0` after `v1.2.1` → none

### S2: an agency installs and updates with it (P1)

7. WHEN somebody with access follows the guide in an empty folder THEN the panel SHALL open, the database
   migrated, with only the files of the image.
8. IF `.env` exists, or the server has the data of an install of that name, THEN `init` SHALL change nothing and say what to do.
9. The install compose SHALL be what the generator makes of the root one, and need no other file.
10. The guide SHALL travel with the images and say how to sign in, install, choose a version or channel, keep own changes, update,
    back up and go back; the README and `docs/self-hosting.md` SHALL lead to it, and say how the owner gives access.

### S3: the Release page (P2)

11. The job `release` SHALL send no `target_commitish`, and still say why GitHub refused.

### S4: going back is possible (P1)

12. WHEN `backup` ran and data changed after it THEN `restore` SHALL bring back the database, the files and the version of
    the backup, and drop the queued work; IF the backup is of another install THEN it SHALL change nothing.
13. WHEN `update` runs THEN it SHALL write an exact version, after every image was pulled and a backup was made; IF an image is
    missing or the version is older than the one that runs THEN nothing SHALL stop or change.
    - `v1.3.0-rc.1` to `stable` = `v1.2.0` → refused; to `v1.3.0` → updated

## Side effects

| Item      | Applies? | Where                                                                        |
| --------- | -------- | ---------------------------------------------------------------------------- |
| Env var   | yes      | `SUPERBAILEYS_VERSION`, `IMAGE_PREFIX`: only the install compose             |
| Deploy    | yes      | 1, 2                                                                         |
| Logs      | yes      | names, commits; a failed smoke test prints the logs of a throwaway install   |
| Paid      | no       | ghcr.io is free                                                              |
| Docs      | yes      | self-hosting, architecture, README, self-hosted-runner, AGENTS, CONTRIBUTING |
| Decisions | yes      | AD-099, amends AD-085                                                        |
| Others    | no       | no route, table, queue, screen or WhatsApp change                            |

## Surface

None - no route. Outside: the image names of `Landing`, and the commands of `superbaileys.sh`.

## Out of scope

Images for ARM; signatures of images; public packages (the owner's choice); images of `v1.0.0`; Coolify using
the images (it goes on building, AD-030); LiteLLM in the install compose; an update from the version before as a test in CI (Backlog idea); updates that run by themselves.

## Assumptions

None left open: the product-owner proxy ruled on all six questions.

**Open questions:** none for the build.

## Answers

- Q1 to Q6, product-owner proxy, 2026-12-22: "APPROVED WITH CONDITIONS": candidates that only make images approved; private, Read per package approved; x86-64 only
  approved; no images of `v1.0.0` approved; trial push approved, "tag `trial` only, no channel moved, temporary commit reverted
  before merge"; images after production approved - criteria 1, 2, 4, Out of scope

## Differences from the source

None - the product matches the source

## Sources

- Backlog item `imagens-versionadas` of the factory dashboard - binding - scope
