# Contributing to SuperBaileys

Every change reaches `main` through a pull request (AD-002), including docs and automation.
Agents follow the same process; their reading order is in [AGENTS.md](AGENTS.md).

To report a bug, suggest an idea or ask a question, [open an issue](https://github.com/renatodts/SuperBaileys/issues/new/choose).
Report security problems in private, as the [security policy](SECURITY.md) explains.

## Workflow

1. Fork the repository, or create a topic branch if you have write access. Branch from the
   latest `main`, or from the branch your change builds on (see [Stacked pull requests](#stacked-pull-requests)).
2. Implement the change. Code, docs and commits are in English; product text is in Portuguese (AD-041).
   Use [Conventional Commits](https://www.conventionalcommits.org/).
3. Run the relevant local checks. `pnpm verify` runs everything `pr-checks` runs plus the
   service-backed tests and the build; screens also need `pnpm e2e` and the
   [visual review](.specs/ui-guidelines.md#visual-review).
4. Push the branch and open a pull request. Fill in the template: summary, release notes (breaking changes above all), base branch, how you tested.
5. Wait for the required `pr-checks` job to pass. Fix failures on the same branch.
6. Address review comments. A new push dismisses earlier approvals and reruns the checks.
7. A maintainer merges the pull request once checks pass, an approval is in and every review
   conversation is resolved.

After a merge into `main`, the `ci` workflow runs the full suite (`verify`) and the browser
tests (`e2e`). When both pass, the commit they tested goes to the dev environment (AD-040). Production
receives only versions: a maintainer [releases one](docs/self-hosting.md#releasing-a-version) with a
tag `vX.Y.Z` (AD-085).

## Checks on every pull request

The `Pull request` workflow (`.github/workflows/pr.yml`) runs the job `pr-checks` on every
pull request, whatever its base branch, and again when commits are pushed, the base branch
changes, the PR is reopened or marked ready for review:

| Step                             | What it checks                                                   |
| -------------------------------- | ---------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | `pnpm-lock.yaml` matches every `package.json`                    |
| `pnpm lint`                      | Biome lint and formatting                                        |
| `pnpm typecheck`                 | TypeScript in every workspace                                    |
| `pnpm test:unit`                 | service-free unit tests (shared, config, ai, bot-engine, web)    |
| `pnpm ci:check`                  | tests of the CI and deploy scripts                               |
| `pnpm docs:check`                | links, anchors, AGENTS.md coverage, decision index, architecture |

The job runs on the [self-hosted runner](docs/self-hosted-runner.md) while the variable `CI_RUNNER` is set.
If it stays queued, that machine is off or busy.

Fork pull requests run with a read-only token and no secrets. A maintainer approves the first
workflow run of a new contributor.

## Stacked pull requests

Split a large change into a stack of small pull requests, each targeting the branch below it:

```text
feature/c --PR--> feature/b
feature/b --PR--> feature/a
feature/a --PR--> main
```

- Every PR in the stack runs `pr-checks` against its own base.
- Keep each layer up to date with its base (rebase or merge, then push; force pushes to your
  own topic branches are fine).
- Merge from the bottom up. When `feature/a` merges, GitHub deletes its branch and retargets
  the PR of `feature/b` to `main`, which reruns its checks.
- Branch protection on `main` is what finally gates the code: a stacked PR merged into its
  parent with red checks still cannot reach `main` until the PR into `main` is green.

## Branches and protection

| Branch                    | Rules                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`                    | pull request, 1 approval, stale approvals dismissed, conversations resolved, `pr-checks` passing on an up-to-date branch; no force push, no deletion |
| `release/**`, `hotfix/**` | pull request, 1 approval, `pr-checks` passing; no force push, no deletion; creating the branch needs no checks                                       |
| any other branch          | free for anyone with write access: create, push, rebase, force push, delete                                                                          |
| tags                      | created, moved and deleted by administrators only; `vX.Y.Z` deploys to production                                                                    |

Write access comes only from repository roles: contributors without it work from a fork.
