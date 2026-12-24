# Docs maintenance

When and how the agent docs are updated, and which docs to re-read for a given change, so no one reads all of them.

| Section                                                        | What                            |
| -------------------------------------------------------------- | ------------------------------- |
| [The rule](#the-rule)                                          | docs change with the code       |
| [Doc map](#doc-map)                                            | changed path to docs to re-read |
| [Docs check before the review](#docs-check-before-the-review)  | the corrective step             |
| [Writing for agents](#writing-for-agents)                      | how these files are written     |
| [What pnpm docs:check enforces](#what-pnpm-docscheck-enforces) | the automatic part              |

## The rule

A commit that makes a doc false fixes that doc in the same commit. Docs route and explain; the
rule itself stays in one place (an AD row, the guideline, the code). When a doc and the code
disagree, the code is the fact: fix the doc, and if the code is wrong, that is a bug to report.

## Doc map

Re-read only the docs whose rows match the paths in your diff.
Keep the [README](../README.md) focused on what people can do with it.
Put commands, implementation details and decision references in the relevant guides.

| Changed path                                                | Re-read and update                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| a feature people can see or use                             | `docs/user-guide.md` and the README overview if the feature changes what users can do                              |
| `apps/<app>/**`, `packages/<pkg>/**`                        | that folder's `AGENTS.md` (entry files, rules, how to test)                                                        |
| a new folder under `apps/` or `packages/`                   | a new `AGENTS.md` there, root `AGENTS.md` "Where things are", `docs/development.md#layout`, `docs/architecture.md` |
| `packages/shared/src/**` (queues, jobs, realtime)           | `docs/architecture.md` (queues table and drawings), `packages/shared/AGENTS.md`                                    |
| `packages/db/src/schema.ts`, `packages/db/migrations/**`    | `docs/architecture.md#data-model`, `packages/db/AGENTS.md`                                                         |
| `apps/api/src/*-routes.ts`, `apps/api/src/routes.ts`        | `apps/api/AGENTS.md`; `docs/patterns/backend.md` if the route shape changed                                        |
| `apps/web/app/**`, `apps/web/lib/**`                        | `apps/web/AGENTS.md`, `docs/patterns/web.md`; `.specs/ui-guidelines.md` if a UI rule changed                       |
| `packages/config/src/env.ts`, `.env.example`, compose files | `docs/self-hosting.md`, `packages/config/AGENTS.md`                                                                |
| `infra/**`, `.github/workflows/**`, `Dockerfile`            | `docs/architecture.md#production-deploy`, `docs/self-hosting.md#continuous-deployment-coolify`, `CONTRIBUTING.md`  |
| `infra/install/**`, `infra/images/**`                       | `infra/install/README.md` (the guide of who installs), `docs/self-hosting.md#install-from-published-images`        |
| `infra/release/**`, `CHANGELOG.md`                          | `docs/self-hosting.md#releasing-a-version`                                                                         |
| `infra/runner/**`                                           | `docs/self-hosted-runner.md`                                                                                       |
| a screen shown in `docs/screenshots.md`                     | `pnpm screenshots <name>`, then look at the picture                                                                |
| `e2e/**`                                                    | `e2e/AGENTS.md`, `docs/patterns/testing.md`                                                                        |
| `.specs/STATE.md` `## Decisions`                            | `docs/decisions.md` (one line per AD)                                                                              |
| `package.json` scripts, test setup                          | root `AGENTS.md` "Commands", `docs/development.md`, `docs/patterns/testing.md`                                     |
| a new use, copy or recipient of contact data                | `docs/privacy.md`: the duty's row, or what the software does not reach                                             |
| `docs/**`, `AGENTS.md`                                      | this file's [writing rules](#writing-for-agents)                                                                   |

## Docs check before the review

1. List the paths of the diff (`git diff <base>..HEAD --name-only`).
2. Re-read only the docs the [doc map](#doc-map) names for them.
3. Fix every sentence the change made false: a path, a file name, a queue, a rule, a drawing.
4. Run `pnpm docs:check`.
5. Write on the plan: `**Docs check:** <docs re-read> - <what changed, or nothing was false>`.
   Without a plan, put `Docs check: ...` in the commit body.

## Writing for agents

- Every `docs/**/*.md` opens with its title, one purpose line, and a `| Section | What |` table
  linking each `##` heading. Root `AGENTS.md` opens with `## Read this first` and stays within 150
  lines; a folder `AGENTS.md` stays within about 80 lines.
- Route, do not copy: link an AD id, `.specs/ui-guidelines.md`, a README anchor or a file path.
  A rule written twice drifts.
- Name real paths in backticks and real modules in drawings; `pnpm docs:check` checks what it can.
- Prefer a table or a short list; one fact per line; no history unless it explains a rule.
- English (AD-041), with no Portuguese: name a screen, control or message by its English
  meaning, also when it comes from the panel or from a vendor; code paths hold the real text.
  A text of the panel is cited by its English catalog text (`apps/web/lib/i18n/en`).
- Biome formats markdown in `.specs` and renumbers ordered lists: a criterion numbered out of order
  needs a paragraph line before it.

## What pnpm docs:check enforces

`pnpm docs:check` (`scripts/docs/`, run last by `pnpm verify`, so CI fails too) checks: every
relative link and `#anchor` in `AGENTS.md` files and `docs/` resolves; every folder of `apps/`,
`packages/` and `e2e` has an `AGENTS.md`; root `AGENTS.md` starts with `## Read this first`, stays
within 150 lines and names only paths that exist; every `docs/` file has its purpose line and
section table; `docs/decisions.md` lists each AD of `.specs/STATE.md` exactly once;
`docs/architecture.md` names every queue of `packages/shared` and every app and package; and no
comment, test name or markdown file has Portuguese (`scripts/docs/english.ts`: accented words and a
list of common ones; strings are not read, a product token goes between backticks, and a name of a place
or person goes on its list). Quotes in `.specs/` older than 2026-12-23 were translated from
Portuguese. It cannot
tell whether a sentence is still true: that is the [docs check](#docs-check-before-the-review).
