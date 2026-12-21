# Community contributions

## Scope

1. Require a pull request for every change in AGENTS.md, the decisions, guides and affected plans. Contributors work on branches in forks. Maintainers review and merge.
2. A pull request to any branch, including a parent branch in a stack, runs a required GitHub Actions job named `pr-checks`. Run lint, workspace type checks, unit tests for shared, config, ai, bot-engine and web, docs and CI script tests. Use a read-only token and a frozen lockfile. Cancel superseded runs on the same PR. Recheck the PR when its target changes.
3. A merge to `main` runs the existing `ci` workflow with the full verification suite and browser tests in parallel. Both must pass before production deployment. Preserve the tested-SHA guard and manual production workflow.
4. Verify GitHub settings separately. Protect the main branch against deletion and history rewrites. Require PRs and the fast check for contributions. Only repository maintainers can merge.

## Must never

- Never deploy PR code or expose production secrets to its checks. Use the pull_request event with no environment, no persisted Git credentials and read-only contents.
- Never cancel a production run when a PR changes. Keep its workflow separate.
- Never use commit author names or email addresses for access control.

## Side effects

Docs, decisions and deployment checks apply. No product, runtime dependency, database or infrastructure changes.

**Docs check:** Reviewed delivery instructions, decisions, deployment and testing guides, and earlier plans. Removed obsolete delivery instructions.
**Side effects check:** No changes to production triggers, deploy dependencies, credentials or application code. The existing Coolify branch checkout can still race a later merge after the SHA check.
**Break the plan:** Verify the authenticated push actor in GitHub separately from repository documentation. Deployment checks apply before queueing, with the existing branch checkout limitation.
