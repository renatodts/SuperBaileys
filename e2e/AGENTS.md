# e2e

Browser end-to-end tests with Playwright (Chromium) at 1280x800 and 390x844. `pnpm e2e` builds
the api and web, then runs both sizes at the same time, each on a stack of its own: compose project
`superbaileys-e2e-<desktop|phone>` (no fixed host ports, removed with `down -v` on every exit), api, web
and seeded test workspaces (AD-114). Inside a stack the specs run one by one.

## Entry files

- `run.mjs` - build, stack, seed, run, tear down; explicit environment, never `.env`. No gateway and no worker, except its `store-send` and `store-check` queues alone, and its announcement of the flow keys it reads (AD-107)
- `compose.e2e.yml` - Postgres, Redis, S3 of the e2e project
- `seed.ts` - workspaces, people and data; `fixtures.ts` names the users (`ana@`, `mara@`, `sara@`, `nina@`, `duda@e2e.test`, the only one who did not see the tour yet)
- `demo/` - the pictures of `docs/screenshots.md` and the README: `seed.ts` and `setup.ts` make the invented shop, `provider.ts` is its scripted AI, `shots.ts` takes each picture, `frame.ts` frames it
- `playwright.config.ts` - the two projects (desktop, phone), CI-only retry, trace and reporters
- `ci-summary.mjs` - CI only: flaky tests to a warning and the job summary
- `tests/*.spec.ts` - one file for each area; `english` opens every screen for an English browser, the others run in Portuguese

## What belongs here

Only the main path of an area, and what would lose or repeat a message, money or data:
[what is essential](../docs/patterns/testing.md#what-is-essential). Tests run on desktop; ` @phone` in the title
also runs one on the phone.

## Rules that bind it

- AD-031 - package, compose project, viewports, `@playwright/test` pinned exactly
- AD-114 - a stack for each size, so a test never relies on what the other size left
- AD-040 - the CI `e2e` job gates the deploy
- AD-037 - every screen works at both sizes ([ui-guidelines](../.specs/ui-guidelines.md))
- Index and full text: [decisions](../docs/decisions.md)

## How to run it

- `pnpm e2e`; `E2E_SKIP_BUILD=1 pnpm e2e` reuses the build; `pnpm e2e -g "<title>"` filters; `--project=phone` starts only that stack
- Needs Docker. In the cloud sandbox start the daemon first (`sudo -n dockerd &`)
- `pnpm screenshots` takes every picture again, `pnpm screenshots <name>` only some; never in CI. It refuses Portuguese text and phones outside the 555-01xx range; look at each picture before committing it
- CI runs it on every push to `main` in the `e2e` job, and the deploy waits for it (AD-040); still run
  it by hand for any screen change before pushing
- Under `CI` it retries once, keeps traces of failed attempts and writes `.results/<project>.json`;
  `ci-summary.mjs` turns tests that passed only on the retry into a warning

## Do not

- Do not point it at the dev stack or `.env`
- Do not leave traces or reports in the tree (`.results/` is ignored)
