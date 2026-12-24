# A version is updated from the one before, before anybody gets it

**Approved**: 2026-12-24 - product-owner proxy: "APPROVED WITH CONDITIONS" - Approved by proxy under Renato's standing
authorization of 2026-12-20. It covers no tag and no release. Conditions: the result of `update` is named in the `if` of `images`; no way around
a failed test; exact accepted lines with a reason, and one that loses people's data for good needs Renato; a name, port and folder of its own;
30 minutes at most; proof before the merge that it passes and that it can fail; if a version comes up first, it does not wait for this
**Break the plan:** round 1 - critical: 1, high: 4, all taken - C1 the gateway switches off a seeded number without a session, so no
flow starts: the numbers get a stored session, sealed as the old version does, and `desired_state` is always compared; H1 what the
services write is a list of its own, which may go unused; H2 only the tables and columns that the old version's schema declares are
compared, so what it kept for the one before may go, and `dropped` names the rest; H3 `images` has `!cancelled()`: its `if` names
`update`; H4 a run by hand had no usable version: it takes the next patch number with `-test.<run>`
**Settled mid-build:** a `written` line names no version, because the services write the same whichever version was before; the
session of the numbers is opened by both gateways, which no criterion asked (6)
**Review:** sent at 00243f8
**Fix pass:** all four findings, see the end of `review.md`; new `update-fill.mjs`

**Side effects check:** Migration, Deploy, Docs, Decisions - migration 0090 of main changes a preference on purpose: its line added
**Docs check:** self-hosting, architecture, testing, backend, side-effects, self-hosted-runner, decisions - AD number of the search
restored, the filler and private copies in the guide; CONTRIBUTING needed no change

## Problem

A version tag runs the tests on an empty database, deploys production and publishes images that
`infra/images/smoke.sh` installs in an empty folder. Nothing in CI updates an install that already has data, which is what production and everybody
with an install do. The coordinator rehearsed it by hand for the big change of 118-workspaces-only;
other people can install the public project now. A migration that loses a row, a secret that no longer opens or a file
that is not found would be known only after production has it.

Renato, 2026-12-24, on the coordinator's proposal of a test that "installs the old version with data, updates to the new one
and checks that everything is still there and working" (translated): "I liked it! but only for tag versions, right? not for any commit".

When this ships, a version that cannot take over an install of the version before stops before production and before
its images.

## Must never

| Must never                                                     | Mechanism                                                                                                       | Criterion |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| A version whose update fails reaches production or gets images | `deploy-production` and `images` need the job `update`                                                          | 1         |
| The test runs on an ordinary commit or pull request            | the job runs only on the push of a version tag; the workflow has no other trigger than by hand                  | 2         |
| The test talks to WhatsApp or to anybody's install             | the sessions are made up, and the gateway of the test cannot resolve WhatsApp's host; no secret, no environment | 3         |
| The test passes without having looked                          | it fails when the old install has no rows, conversations or file to compare, or when a step was not reached     | 9         |
| It tests from a version that nobody can have                   | the base is the highest version below this one whose images are published; an unreadable registry is an error   | 4         |

## External behavior

| Behavior relied on                                              | Verified by | Evidence                                                                     |
| --------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------- |
| the images of a published version are pulled without signing in | production  | run 51424594964 installed v0.1.0 on a clean GitHub machine, 2026-12-23       |
| a registry says "not found" for a tag that does not exist       | test        | `publish.sh` already reads it; `scripts/ci/images.test.ts`                   |
| a reusable workflow called by `uses:` keeps the ref of the tag  | doc         | https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows |

## Shape

It reuses what exists: `build.sh` makes the images, the old install is made and updated by its own `superbaileys.sh`
exactly as the guide says, and the data is the browser tests' seed **of the old version** (`e2e/seed.ts` at its tag), so
it always fits the old database and nobody maintains a second one. The rules that decide pass or fail are pure functions in
`infra/images/update-data.mjs`, tested by `pnpm ci:check`.

1. push of `vX.Y.Z` or `vX.Y.Z-rc.N` -> `ci.yml` (exists), job `update`, beside `verify` and `e2e`
2. `.github/workflows/update-test.yml` (new, reusable, also by hand) builds the images of the commit (`build.sh`, exists)
3. `infra/images/previous.sh` (new) picks the published version before, whose code is checked out beside for its seed
4. `infra/images/update.sh` (new) installs it from the registry, seeds it, adds files, a webhook and a call that waits in the queue
5. it notes what each person sees and every row, runs `./superbaileys.sh update`, and compares
6. it runs `./superbaileys.sh restore` with the backup of the update, and compares again
7. green -> `deploy-production` -> `images` -> `release` (exist)

```mermaid
flowchart LR
  T[1. version tag] --> V[verify] & E[e2e] & U[2 to 6. update]
  V & E & U --> P[7. deploy-production] --> I[images] --> R[release]
  U -- release candidate --> I
```

**How the rows are compared.** The tables and columns that the old version's schema declares are read before and after, by its own names
and with its own search path. Those names stay readable for one version (AD-085, AD-138), so nothing is mapped by hand. A row that is gone or a
column with another value is a failure, unless `infra/images/update-accepted.txt` names it with a reason: what a migration after
that version changes, drops or removes on purpose, and what the services write by themselves. A line of a migration that nothing uses is an error too.

**Changes underneath**

| Front       | What changes                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                               |
| stored data | nothing                                                                                            |
| shared code | `ci.yml` jobs `deploy-production` and `images` need one more job; tests in `scripts/ci/ci.test.ts` |

Data: none - only the throwaway install of the test. States: none - a run passes or fails.

## Surface

None - nothing consumed outside. By hand: Actions, `update test`, **Run workflow**, on any branch.

## Landing

| One-way door                                          | Literal shape                  | Alternative rejected                                                               |
| ----------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| every version is updated from the one before (AD-147) | `needs: [verify, e2e, update]` | after the deploy, beside `smoke.sh`: production would already have the bad version |

## Criteria

### S1: the update is tested from the version before (P1)

1. WHEN a version tag is pushed THEN production SHALL be deployed only after `update` passed, and `images` SHALL run only after it, for a release candidate too.
2. WHEN a commit reaches a branch, `main` included, or a pull request THEN `update` SHALL NOT run. By hand it runs on any branch and publishes nothing.
3. The test SHALL use no secret, no GitHub environment and no permission beyond reading the code, and its gateway SHALL NOT reach WhatsApp.
4. The version before SHALL be the highest `vX.Y.Z` below the tested one whose four images are published.
   - v0.3.0 with v0.2.0 tagged and never published, v0.1.0 published → v0.1.0; v0.10.0 over v0.9.0 → v0.9.0; candidates never count
   - registry does not answer → error; none published → error
5. The old install SHALL be made by the published files and updated by its own `./superbaileys.sh update <version> --yes`, with only a
   `docker-compose.override.yml` of the test.
6. After the update all four services SHALL be healthy and say the new version, the panel SHALL answer, and the gateway SHALL open
   the stored session of every number, which stays switched on.
7. After the update each seeded person SHALL sign in with the same password and see the same conversations, messages, contacts,
   numbers and flows as before, no fewer and no more.
8. After the update a stored file SHALL come back with the same bytes; the address of a webhook, kept encrypted, SHALL be the same;
   and a call that waited in the queue during the update SHALL start its flow, as SHALL a new one.
9. Every row of every table before SHALL be there after with the same values, except what `update-accepted.txt` names; IF there was
   nothing to compare THEN the test SHALL fail.
   - a row gone → fails with the table and its id; one column changed → fails with `table.column` and how many rows; an accepted line of a migration unused → fails
10. A failure SHALL say what differs and show the logs of the services, and the test SHALL remove all it started.

### S2: the way back (P1)

11. WHEN the backup of the update is restored THEN the version before SHALL run and the reads of 7, the file and every row SHALL be as before the update.

### S3: who releases knows it (P1)

12. `docs/self-hosting.md#releasing-a-version` SHALL say to run the test by hand on `main` before the tag, because a tag that fails loses its number, and
    what to do when it fails.

## Side effects

| Item      | Applies? | Where                                                                              |
| --------- | -------- | ---------------------------------------------------------------------------------- |
| Migration | yes      | a migration that changes data on purpose adds its line; `docs/patterns/backend.md` |
| Deploy    | yes      | order of the jobs of a version; `main` deploys dev as before; 1, 2                 |
| Docs      | yes      | self-hosting, architecture, testing; 12                                            |
| Decisions | yes      | new AD, amends AD-085 and AD-103                                                   |
| Others    | no       | no route, table, queue, screen, variable, contact data or WhatsApp change          |

## Out of scope

| Excluded                                             | Why                                                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Creating a tag or releasing                          | the next version waits for Renato's own go                                                          |
| Updating from versions older than the last published | each version is tested from the one before; the migrations are the same chain                       |
| The browser on the updated install                   | `pnpm e2e` proves the screens; here the same api that they read is asked                            |
| The Coolify deploy itself                            | `deploy.sh` waits for health and `pnpm compat:check` covers the old version beside the new database |
| Publishing the very images that were tested          | `images` builds the same commit again and installs them, as today                                   |
| A real number that reconnects                        | needs a phone; its keys are covered as rows and by the webhook secret, sealed with the same key     |

## Assumptions

| Assumption                                  | Chosen default                                                          | Rationale                                                           | Confirmed?   |
| ------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------ |
| do release candidates count as version tags | yes                                                                     | their images go to test installs that update too                    | y - by proxy |
| does the way back count                     | yes, S2                                                                 | the guide offers it as the answer to a bad update; about one minute | y - by proxy |
| when a version has to change data           | a line with the reason in `update-accepted.txt`, written before the tag | as `scripts/compat/*-exceptions.txt`                                | y - by proxy |

**Open questions:** none - all resolved or logged above.

## Answers

- "I liked it! but only for tag versions, right? not for any commit" (translated) - criteria 1, 2

## Sources

- Renato's message of 2026-12-24 and the coordinator's proposal that it quotes
