verified_sha: d89d64481541cd344a298129308dd3994d894236
fix_pass_sha: 99a33602350782416dd92c603dd47de8ace86b46

# Review: 30-deploy-sha (`2189d66..d89d644` plus the uncommitted `plan.md` line)

**Verdict:** the script does what the request and the plan ask. It pins `git_commit_sha` to
`EXPECTED_SHA` on the api before queueing it. It pins web, worker and wa-gateway only after the api
finished at that sha, and it does not check `main` a second time. A pin that answers anything but
2xx or 401/403 stops the run red. A 401/403 on the api pin falls back to AD-040 while every app is
on `HEAD` and fails red once any app is pinned. In pinned mode it fails red when it cannot read the
api deployment. The Coolify v4.7.13 source backs the mechanism (details below). No probe confirmed
a behavior problem. One criterion is only partly met: criterion 7 (docs). Criteria 8 and 9 happen
outside the repository and are still open.

How it was checked: I read the request, the plan, every `## Answers` reply and the full diff. I ran
`pnpm ci:check` (23 passed) and `pnpm docs:check` (20 passed). I read the Coolify v4.7.13 source at
`/tmp/coolsrc/c`. I ran one probe in `/tmp/probe30` with the repository's fake Coolify. There is
no screen and no captures folder, so there are no capture tables.

## Findings

None. No probe confirmed a problem, and there is no capture, so no row can differ.

## Notes

- Criterion 7 is only partly met. It asks the `ci.yml` deploy comments and `docs/architecture.md#production-deploy` to describe the pin, the fallback and that a Redeploy rebuilds the last deployed sha. Both describe only the pin: `grep -i 'redeploy\|fallback\|HEAD'` finds nothing about this in either file. The README runbook covers all three.
- Criterion 8 (the steps sent to Renato, with Q2's five points) and criterion 9 (the checkout proved in production) are outside the repository. Neither can be seen here, and both are still open. Q1 makes criterion 9 mandatory before anyone considers another trigger.
- Q5 says the log carries "the app name". The script prints the app uuid, as the plan's Must-never row says. The README lists the four app names but not their uuids; Q2 wants both in Renato's steps.
- Until Renato's token step, production runs in fallback mode. There, the race between the `main` check and the clone remains, and so does the case where only the api ships, as the request describes. The fallback also reads four apps before queueing, which makes the race window a few seconds wider.
- Probe (one suspicion: a run by hand lets mixed pins through): fake Coolify `scripts/ci/fake-curl.sh` as `curl`, `EXPECTED_SHA` unset, `INITIAL_PIN_api1=web1=bbbb...`, `worker1=gw1=<A>`. Result: 4 deploys queued, exit 0, no warning, and each app builds its own pin. Not counted as a finding: CI always sets `EXPECTED_SHA`, and the run rebuilds only what each app already runs, plus web at the api's commit.
- Coolify v4.7.13 source supports the plan. `queue_application_deployment` stores `git_commit_sha` in the queue row when it queues (`bootstrap/helpers/applications.php:34`). The job checks out `$this->commit` (`ApplicationDeploymentJob.php:4547-4551`, `Application.php:2634`) and resolves the branch head only for empty or `HEAD` (`:4356-4361`). PATCH is allowed for `git_commit_sha` with `write` (`routes/api.php:273`, `ApplicationsController.php:3721`). A missing ability answers 403 (`ApiAbility.php`). `applications`, `deploy` and `deployments` accept a scoped token.
- With shallow clone and a 40-character sha, Coolify runs `git fetch --depth=1 origin <sha>` (`Application.php` near 2210). The fetch-the-branch-tips path is only for 7 to 39 characters. GitHub serves fetches by full sha, but if that fetch failed the deployment would fail, not build `main`.
- A second queue of the same sha while one is in progress returns the existing deployment uuid (`applications.php:78-84`, `DeployController.php:584`), which `wait_for` then follows, so this is not a problem. Status `skipped` is set only for PR webhooks, so the pinned-mode `skipped` branch without a commit check does not come up on this path.
- A run by hand without `EXPECTED_SHA` once the apps are pinned rebuilds the last pins with no warning. The README does not say this.
- In pinned mode a deployment-read 401/403 for web, worker or wa-gateway still ends with the notice, without the commit check. The api read already showed that the token can read.
- This is unchanged from AD-040: when a newer push is still in tests, the older tested run exits 0, and nothing deploys if the newer one then fails.
- This is unchanged: each `wait_for` waits up to 30 minutes, and there are two in sequence, against the job's `timeout-minutes: 45`.
- `plan.md` has an uncommitted change (the `**Review:**` line). `**Fix pass:**` is still pending.
