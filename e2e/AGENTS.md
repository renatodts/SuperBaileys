# e2e

Browser end-to-end tests with Playwright (Chromium) at 1280x800 and 390x844. `pnpm e2e` builds
the api and web, starts its own compose project `superbaileys-e2e` (no fixed host ports, removed
with `down -v` on every exit), seeds a test agency and runs the specs.

## Entry files

- `run.mjs` - build, stack, seed, run, tear down; explicit environment, never `.env`. No gateway and no worker, except its `store-send` and `store-check` queues alone, and its announcement of the flow keys it reads (AD-107)
- `compose.e2e.yml` - Postgres, Redis, S3 of the e2e project
- `seed.ts` - agency, companies and data; `fixtures.ts` names the users (`ana@`, `mara@`, `sara@`, `nina@e2e.test`)
- `playwright.config.ts` - the two projects (desktop, phone), CI-only retry, trace and reporters
- `ci-summary.mjs` - CI only: flaky tests to a warning and the job summary
- `tests/*.spec.ts` - chat, keys, ai, ai-step, ai-tools, ai-extra, mcp, knowledge, groups, history, reports, team, settings, no-company, agency-first-company, accounts, transcription, drawer, components, bot-typing, controls, board, canvas, builder, domains, number-bot, inbox-tools, queues, attachments, contact-merge, crm-tools, special, tag-suggestions, pipelines, store, store-orders, store-contacts, conversation-link, store-events, store-messages, store-sales, new-deal, deal-data, operation-mode (blocks the other agencies while it runs, then restores them), sales-panel, english (the panel for an English browser; the others run in Portuguese)

## Rules that bind it

- AD-031 - package, compose project, viewports, `@playwright/test` pinned exactly
- AD-040 - the CI `e2e` job gates the deploy
- AD-037 - every screen works at both sizes ([ui-guidelines](../.specs/ui-guidelines.md))
- Index and full text: [decisions](../docs/decisions.md)

## How to run it

- `pnpm e2e`; `E2E_SKIP_BUILD=1 pnpm e2e` reuses the build; `pnpm e2e -g "<title>"` filters
- Needs Docker. In the cloud sandbox start the daemon first (`sudo -n dockerd &`)
- CI runs it on every push to `main` in the `e2e` job, and the deploy waits for it (AD-040); still run
  it by hand for any screen change before pushing
- Under `CI` it retries once, keeps traces of failed attempts and writes `.results/report.json`;
  `ci-summary.mjs` turns tests that passed only on the retry into a warning

## Do not

- Do not point it at the dev stack or `.env`
- Do not leave traces or reports in the tree (`.results/` is ignored)
