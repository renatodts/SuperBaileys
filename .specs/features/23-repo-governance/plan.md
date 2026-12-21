# Repository governance

## Scope

1. Fix "Cannot update this protected ref": remove the ruleset `Branches - Admin writes only`, whose `update` and `creation` rules on every branch failed every push and merge (rule suites show `update: fail`, saved only by admin bypass). Repository roles already decide who can write.
2. Keep `main - Preserve history` (no bypass) and `main - Pull requests and checks`, dropping its duplicate deletion and force-push rules. Keep `Tags - Admin writes only`.
3. Add `Release and hotfix branches - Pull requests and checks` for `release/**` and `hotfix/**`, with `do_not_enforce_on_create`.
4. Run `pr-checks` on every pull request whatever its base, including stacks and forks, and again on retargeting (`edited`). Supersedes PRs #2 and #3.
5. Document the workflow, stacked PRs and branch rules in `CONTRIBUTING.md`; add a PR template; AD-042.
6. Repository settings: auto-delete merged head branches (GitHub retargets stacked PRs), suggest updating branches, allow auto-merge, run fork PR workflows in this private repository with approval and without secrets or write tokens, `production` environment limited to `main`.

## Must never

- Never use `pull_request_target`, secrets, an environment or persisted credentials in `pr.yml`.
- Never require status checks on every branch: GitHub checks them on pushes, which would block pushing the commits that start the checks.
- Never document an administrator bypass as a normal workflow, or grant bypass to an app or agent.

## Side effects

CI and deploy rows apply. No application code, database, runtime dependency or Coolify change.

**Docs check:** AGENTS.md delivery and routing table, README contributing, `docs/docs-maintenance.md` map, `.specs/STATE.md`, `docs/decisions.md`, new `CONTRIBUTING.md`.
**Side effects check:** `ci.yml` unchanged (verify, e2e, deploy on `main` only, tested-SHA guard). The production environment now rejects deploy jobs from other refs. Coolify auto deploy cannot fire: no repository webhook, read-only deploy key.
**Break the plan:** A skipped `pr-checks` run counts as success, so the job never skips on `edited`. Stacked PRs merged into a red parent are caught by the PR into `main`. Several third-party GitHub Apps are installed with repository access; none is a bypass actor, so none can push to `main` or tags.
<!-- temporary stacked PR test, do not merge -->
