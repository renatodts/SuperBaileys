# SuperBaileys - instructions for coding agents

SuperBaileys is a self-hosted inbox for your WhatsApp conversations.
It includes CRM, sales pipelines, bots and AI agents. Everything belongs to a
workspace ([setup](docs/self-hosting.md#first-conversation)). TypeScript monorepo (pnpm + turbo):
Next.js panel, Fastify api, BullMQ worker, Baileys gateway, Postgres with row level security,
Redis, S3. This file routes you to what to read; it does not repeat the rules it links.

## Read this first

Read the rows that match your change, in order, and nothing else until you need it.

| Task                        | Read                                                                                                                                                                                                 |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Any change                  | this file, `docs/decisions.md` (find the AD ids of your area, then read only those rows in `.specs/STATE.md`), the `AGENTS.md` of each folder you touch (`apps/*/AGENTS.md`, `packages/*/AGENTS.md`) |
| Plan a feature or fix       | the TLC Spec Lean skill, `docs/side-effects.md`, the last `.specs/features/*/plan.md` of the same area                                                                                               |
| Backend route or rule       | `docs/patterns/backend.md`, `apps/api/AGENTS.md`, `packages/db/AGENTS.md`                                                                                                                            |
| Database table or migration | `docs/patterns/backend.md#a-new-table`, `packages/db/AGENTS.md`, `docs/architecture.md#data-model`                                                                                                   |
| WhatsApp gateway            | `apps/wa-gateway/AGENTS.md`, `docs/architecture.md#inbound-message`, `docs/self-hosting.md#whatsapp-numbers-baileys-gateway`                                                                         |
| Worker job or queue         | `apps/worker/AGENTS.md`, `packages/shared/AGENTS.md`, `docs/patterns/backend.md#a-new-queue-or-job`                                                                                                  |
| Bot or AI                   | `packages/bot-engine/AGENTS.md`, `packages/ai/AGENTS.md`, `docs/architecture.md#bot-turn-with-an-ai-step`                                                                                            |
| Screen or control           | `.specs/ui-guidelines.md`, `docs/patterns/web.md`, `apps/web/AGENTS.md`                                                                                                                              |
| Tests                       | `docs/patterns/testing.md`, `e2e/AGENTS.md` for browser tests                                                                                                                                        |
| Deploy, CI or infra         | `docs/architecture.md#production-deploy`, `docs/self-hosting.md#continuous-deployment-coolify`, `docs/self-hosted-runner.md`, `.github/workflows/ci.yml`, `CONTRIBUTING.md#branches-and-protection`  |
| Online store of a workspace | `docs/store-contract.md`, `packages/store/AGENTS.md`                                                                                                                                                 |
| Docs only                   | `docs/docs-maintenance.md`                                                                                                                                                                           |

## Rules

1. **Every change goes through TLC Spec Lean** (plan, build slice by slice, fresh reviewer, one
   fix pass). The skill decides how much a small change needs: under roughly three files with no
   one-way door it skips `plan.md`, but never the review. Plans live in `.specs/features/<nn>-<name>/`.
2. **Autonomous factory.** Product decisions and plan approval come from a product-owner proxy
   sub-agent for Renato (AD-001); gates and delivery are AD-002; one feature per thread (AD-007).
   Escalate to Renato only what contradicts the vision, adds a paid service or cannot be undone.
   **Every screen change also passes the visual review** before it merges: a fresh sub-agent looks at real
   screenshots and judges whether it is clear, easy to use and organized
   (`.specs/ui-guidelines.md#visual-review`).
3. **Docs change with the code.** A commit that makes a doc false fixes that doc in the same
   commit. Before the review, run the docs check of `docs/docs-maintenance.md` (re-read only the
   docs its map names for your paths) and write the plan's `**Docs check:**` line.
4. **Side effects, twice.** The plan copies the rows of `docs/side-effects.md` that apply into its
   `## Side effects` section (preventive); before the review, walk every row against the diff and
   write `**Side effects check:**` on the plan (corrective).
5. **Small change without `plan.md`:** still walk `docs/side-effects.md` and the doc map, and put
   two lines in the commit body: `Side effects check: <rows> - <gaps fixed>` and
   `Docs check: <docs re-read> - <what changed>`.
6. **Rules live where tests reach** (TLC Spec Lean rule 2): outcome rules in `packages/db/src` or
   another tested package, never only in a screen. A test changes only with the claim it proves.
7. **Decisions.** A choice a later feature must follow is a new `AD-NNN` row in `.specs/STATE.md`
   `## Decisions` and a line in `docs/decisions.md`, in the commit that makes it. Never restate an
   AD in another file: link it.
8. **Language (AD-041).** Everything in the repository (code, docs, markdown, commits, sub-agent
   output) is English, whatever language the chat uses. Customer messages and what the AI model
   reads are Portuguese (Brazil); every text of the panel is a key in the English and Portuguese
   catalogs (AD-084).
9. **Never** log secrets or message content (AD-006); never import `baileys` outside
   `apps/wa-gateway` (AD-012); never bypass RLS from a request path (AD-003, AD-018).

## Commands

| Command                                           | What it does                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm install`                                    | install (pnpm 10, Node 22+; CI uses Node 24)                                       |
| `pnpm infra:up`                                   | Postgres 17, Redis 7, SeaweedFS on 127.0.0.1 (needed by most tests)                |
| `pnpm dev`                                        | web :3000, api :3001, worker :3002, wa-gateway :3003 (reads `.env`)                |
| `pnpm verify`                                     | lint, typecheck, tests, build, CI script tests, docs check: the gate before a push |
| `pnpm test:unit`                                  | service-free unit suites used by the pull request workflow                         |
| `pnpm ci:check`                                   | tests of the CI scripts: deploy only the tested commit, flaky summary              |
| `pnpm docs:check`                                 | doc checks alone: links, anchors, AGENTS.md coverage, AD index, architecture names |
| `pnpm e2e`                                        | Playwright, desktop and phone; own compose project (see `e2e/AGENTS.md`)           |
| `pnpm screenshots`                                | the pictures of the README and `docs/screenshots.md` (see `e2e/AGENTS.md`)         |
| `pnpm --filter @superbaileys/<pkg> test [<file>]` | one package's tests, or one file (no `--`: it runs every file)                     |
| `pnpm db:generate`                                | drizzle migration from `packages/db/src/schema.ts`                                 |
| `pnpm store:sim`                                  | a simulated online store for development (`docs/store-contract.md`)                |
| `pnpm accounts`, `pnpm wa`                        | operator CLIs (`docs/self-hosting.md`)                                             |

## Delivery

- Every change requires a pull request (AD-002), including docs and automation; the full
  workflow, stacked PRs and branch rules are in `CONTRIBUTING.md` (AD-042).
  Branch from the intended base, usually `main`. Never push directly to `main`, and never use
  an administrator bypass unless the repository owner told you to in your own instructions.
  In a stack, target the preceding branch and keep each PR up to date with its own base.
- Use Conventional Commits. Name the slice and the criteria it closes. Run `pnpm verify`,
  push the topic branch and open a PR with a summary and test results.
- Wait for `pr-checks`, address review comments and leave the merge to a maintainer.
  After a merge into `main`, check `verify`, `e2e` and `deploy-dev` in the `ci` run for the merged commit.
- A merge reaches only the dev environment. Production changes only with a version tag (AD-085), which also publishes images (AD-103), and
  each version needs the repository owner's go-ahead: `docs/self-hosting.md#releasing-a-version`.
- Factory threads also keep the progress dashboard file `factory/status.json` and the dashboard
  Backlog item current (rules in the project's factory README, outside this repository).
- Ideas and deferred work go to the dashboard Backlog, not to a list in this repository
  (`.specs/STATE.md#backlog`).

## Where things are

| Path                  | What                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------ |
| `apps/web`            | panel (Next.js 16, App Router); `apps/web/AGENTS.md`                                 |
| `apps/api`            | REST + Server-Sent Events (Fastify), migrations on boot, CLIs; `apps/api/AGENTS.md`  |
| `apps/worker`         | queue consumers: inbox, bot, AI turns, expiries; `apps/worker/AGENTS.md`             |
| `apps/wa-gateway`     | Baileys sessions, sends, media download; `apps/wa-gateway/AGENTS.md`                 |
| `packages/db`         | schema, migrations, RLS, every domain rule; `packages/db/AGENTS.md`                  |
| `packages/shared`     | queue names, job and realtime schemas; `packages/shared/AGENTS.md`                   |
| `packages/config`     | env schemas, logger, redaction, health; `packages/config/AGENTS.md`                  |
| `packages/bot-engine` | flow JSON, runs, AI prompt and tools; `packages/bot-engine/AGENTS.md`                |
| `packages/ai`         | provider client, tool loop, SSRF guard, web tools; `packages/ai/AGENTS.md`           |
| `packages/store`      | store contract, its client, the simulated store (AD-088); `packages/store/AGENTS.md` |
| `packages/ui`         | shared React components of the panel (AD-054); `packages/ui/AGENTS.md`               |
| `packages/channel`    | placeholder; see its `AGENTS.md`                                                     |
| `e2e`                 | browser tests; `e2e/AGENTS.md`                                                       |
| `docs/`               | user, hosting and development guides, architecture, decisions and patterns           |
| `.specs/`             | TLC Spec Lean: `STATE.md` (decisions), `ui-guidelines.md`, `features/<nn>-<name>/`   |
| `infra/`              | Coolify stacks, LiteLLM config, health check, images, notes and install of a version |
