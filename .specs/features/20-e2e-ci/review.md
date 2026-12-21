verified_sha: ce50e868cf77b28aee8a67f75c295947ff0dc5b1
fix_pass_sha: 6da8dcc8797b83f2f1e22a5e273393b38aa1f080

# Review: 20-e2e-ci

Scope: `db12e7b..ce50e86` (7 commits), working tree clean. No screen and no `captures/` folder, so
there are no capture tables.

**Verdict: one finding.** The e2e job, its caches, retries, flaky warning, failure artifact and the
deploy gate do what the request, the criteria and the quoted replies ask, and the CI runs on the
branch prove criteria 1, 2, 3 (deploy skipped when e2e is red), 5, 6 and 10. One wrong refusal in
the new sha check of `infra/coolify/deploy.sh`: any line git writes to stderr on a successful
`git ls-remote` is read as the head of `main`, so the deploy is skipped while the job stays green.

## How it was checked

- Read the request, the plan (Must never, criteria 1-10, Answers Q1-Q6, Assumptions, Differences)
  against the diff of `.github/workflows/ci.yml`, `e2e/playwright.config.ts`, `e2e/ci-summary.mjs`,
  `infra/coolify/deploy.sh`, `e2e/run.mjs` (unchanged; passes `process.env`, so `CI`, to Playwright),
  `package.json`, `scripts/ci/*` and the docs.
- CI runs of the branch (read-only, `gh api`):
  - 50706169396 at 7300c05: e2e green, Playwright and Next caches missed and were saved, deploy skipped (not main)
  - 50706866437 at c3795ab: Playwright and Next caches hit; a real flaky test (keys.spec.ts "Enter sends…",
    desktop) passed on retry and gave `##[warning]Flaky browser tests: …`; e2e red from the proof test;
    artifact step "success" but no artifact (dot folder), deploy skipped
  - 50707310454 at c25f0c2: always-failing proof test failed twice -> e2e red, fail-then-pass test -> `flaky`,
    `##[warning]Flaky browser tests: 2` with both titles, artifact `e2e-results` (2.8 MB, expires 2026-12-28 = 7 days), deploy skipped
- `pnpm ci:check`: 8 passed.
- `pnpm e2e` locally with `CI` unset at HEAD: 32 passed, 10 skipped, exit 0, no retry lines, `list`
  output only, `e2e/.results` holds only `.last-run.json` (criterion 7); compose project removed; tree clean.
- One probe (below), in `/tmp/rv20/probe1`, against a throwaway bare git remote and a fake `curl`.

## Findings

1. **A stderr line from a successful `git ls-remote` makes the deploy skip, exit 0, with a false
   "main moved" notice.** `still_tested_commit` captures `git ls-remote origin refs/heads/main 2>&1`
   and takes the first field of the first line as the head. Any warning git prints on success
   (for example `warning: redirecting to …` after a repository rename or transfer, or other
   transport warnings) becomes the "sha", which never equals `EXPECTED_SHA`, so every deploy is
   skipped with `::notice::` and the deploy job is green. Nothing is queued, so production is not harmed,
   but a deploy that should pass is refused silently on every push. It also goes against 3b's rule
   that a check that cannot read `main` ends with `::error::` and exit 1, not a notice and exit 0.
   - Probe: bare remote with `main` at `9f1d883…`, `EXPECTED_SHA` = that sha, a `git` wrapper on
     PATH that writes `warning: redirecting to https://example.test/new.git/` to stderr and then
     runs the real git (exit 0, stdout `9f1d883…\trefs/heads/main`), fake `curl` recording calls.
   - Returned: `::notice::main moved past 9f1d8835c8346d3e80cd1dfd7709045c4005031c (now warning:); the newer run deploys it`,
     `deploy.sh exit=0`, `curl calls: 0`.
   - Direction (not applied): read stdout only (`2>/tmp/…` for the error message), pick the line
     ending in `refs/heads/main`, and treat a head that is not a 40-hex sha as the 3b error.

No `differs` rows: no screen in this feature.

## Notes

- Criterion 9 (merge run with verify, e2e and deploy green) cannot be checked before the merge; the `git ls-remote` in the deploy job (checkout token, no `permissions:` on that job) runs for the first time on that push.
- No CI run exists at d06cb97 or ce50e86 (after the proof tests were removed); the local run at HEAD is green, and 7300c05 was green in CI.
- Artifact contents could not be opened: the artifact download host is blocked by this sandbox's proxy; the logs list only `.results/…/test-failed-1.png`, traces and `report.json` paths, all of seeded fake data.
- The 3a notice reads `main moved past <sha> (now <head>); the newer run deploys it`; the criterion's text has no `(now <head>)` part. Small wording drift.
- "main moves after the api -> api only" leaves the api on A and web, worker and gateway on the earlier release until a newer run is green. Criterion 3a states this and Q6 accepts 3a, so it is approved, but when B fails, production is split for longer than one rolling update (Q6's "production stays on the previous version" is true only for the apps after the api).
- AD-031 in `.specs/STATE.md` still says "run by hand … Not in CI yet"; the plan's "readers" row lists the AD-031 text, criterion 8 does not. AD-040 now governs.
- `const ci = !!process.env.CI` treats `CI=false` as CI; harmless on GitHub, where `CI=true`.
- The flaky-only path (a job that passes with only a flaky test) was not run in CI on its own; in run 50706866437 the flaky warning came out together with a failing test. `ci-summary.mjs` exits 0 on every path, so the step cannot fail the job.
- Run 50706866437's `verify` failed on `apps/worker/test/bot.test.ts` ("schedules idle", `expected [] to deeply equal ['bot.idle']`) at a commit that changed only e2e tests: a flaky unit test outside this feature.
- The Next cache is saved only when the e2e job succeeds (`actions/cache` post step), so after a red run the next run reuses the last green key or the `restore-keys` prefix. Fine for "cache do build". The api build is not cached. The plan scopes the cache to Next.
- A push in the seconds between the sha check and Coolify's clone can still ship an untested commit. The plan records this as out of scope, Backlog `deploysha`.
- The request's "no job verify" became a separate `e2e` job. This is approved in `## Differences from the source` (Q1, AD-040). The Chat v2 note in STATE.md is marked done, as criterion 8 asks.
- Must never rows checked on every path: deploy `needs: [verify, e2e]` (skipped in all three red/branch runs); the e2e job has no `secrets.*` and no `environment:`, has `permissions: contents: read`, and runs `run.mjs` with an explicit environment and no worker or gateway; the artifact is only `e2e/.results` and is uploaded only `if: failure()`; local behaviour is unchanged; ls-remote failure or an empty result gives `::error::` and exit 1 (tests); flaky tests give a warning and a summary.
