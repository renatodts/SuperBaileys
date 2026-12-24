# Development

Run SuperBaileys locally, test changes and find the services behind the inbox.

| Section                               | What                              |
| ------------------------------------- | --------------------------------- |
| [Develop](#develop)                   | Local setup and test commands     |
| [Layout](#layout)                     | Services and shared packages      |
| [Tenant isolation](#tenant-isolation) | How workspace data stays separate |

## Develop

Read the [contribution guidelines](../CONTRIBUTING.md) before opening a pull request.

Use Node.js 22+, pnpm 10 and Docker Compose. Install FFmpeg locally for audio conversion.
In a fresh checkout, run the following commands.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm infra:up
pnpm dev
```

The development stack starts PostgreSQL 17, Redis 7 and SeaweedFS (S3) on loopback.
Open [the panel](http://localhost:3000) and follow [first setup](self-hosting.md#first-conversation) using the
API output in the development terminal. Keep the infrastructure running for tests.

| Command                                      | Purpose                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm test:unit`                             | Run the unit suites used by pull requests without starting infrastructure.                                                     |
| `pnpm verify`                                | Run lint, type checks, tests, builds, CI script tests and documentation checks before a push.                                  |
| `pnpm docs:check`                            | Check documentation links, headings, coverage and the decision index.                                                          |
| `pnpm compat:check`                          | Run the suites of the version in production on this branch's migrations (by hand, needs `redis-server` and the version's tag). |
| `pnpm --filter @superbaileys/<package> test` | Run one package's tests. Append a test file path to narrow the run.                                                            |
| `pnpm e2e`                                   | Run the browser suite at desktop and mobile sizes.                                                                             |
| `pnpm screenshots`                           | Take the pictures of the README and [Screenshots](screenshots.md) again.                                                       |
| `pnpm store:sim`                             | Run a simulated online store for the store connection ([contract](store-contract.md)).                                         |
| `pnpm infra:down`                            | Stop the development infrastructure.                                                                                           |

<details>
<summary>Browser test infrastructure, filtering and failure artifacts</summary>

Browser end-to-end tests (Playwright, Chromium, desktop and phone sizes) run with `pnpm e2e`. They
build the api and web, start their own Postgres, Redis and S3 in the compose project
`superbaileys-e2e` (never the dev one, never `.env`), seed test workspaces and remove everything when
they end. `E2E_SKIP_BUILD=1 pnpm e2e` reuses the last build; extra arguments go to `playwright test`
(for example `pnpm e2e -g "contact tab"`). CI runs them on every push to `main` and on version tags in the `e2e` job;
the deploy waits for them, and a failed run keeps the screenshots and traces as the artifact
`e2e-results` for 7 days.

</details>

## Layout

The [architecture guide](architecture.md) traces a message through the services, queues
and stores. Start with [AGENTS.md](../AGENTS.md) for contribution instructions and
[the decision index](decisions.md) for design constraints.

| Service                                | Local port | Responsibility                                                           |
| -------------------------------------- | ---------- | ------------------------------------------------------------------------ |
| [Web](../apps/web)                     | 3000       | Next.js panel and same-origin API proxy                                  |
| [API](../apps/api)                     | 3001       | Fastify REST endpoints, Server-Sent Events, migrations and operator CLIs |
| [Worker](../apps/worker)               | 3002       | BullMQ consumers for inbox events, flows, AI turns and expirations       |
| [WhatsApp gateway](../apps/wa-gateway) | 3003       | Baileys sessions, outbound messages and media downloads                  |

<details>
<summary>Shared packages and project directories</summary>

```text
packages/
  config       env validation, logger with secret redaction, health helpers
  db           Drizzle schema, migrations, tenant isolation (RLS), every domain rule
  shared       queue names, zod job schemas, realtime events
  bot-engine   flow execution, AI prompt and tools (pure)
  ai           model provider client, tool loop, SSRF guard, web tools
  store        store contract, its client and a simulated store (`pnpm store:sim`)
  channel      placeholder (Baileys lives only in apps/wa-gateway)
  ui           shared panel components (side drawer, swipe rules; AD-054)
e2e/           browser tests (Playwright)
docs/          user and operator guides, architecture, decisions index, patterns, side-effects checklist
```

See [project state](../.specs/STATE.md) and [feature plans](../.specs/features) for implementation history.

</details>

## Tenant isolation

Every table of a workspace carries `workspace_id` and has forced row level security. Runtime code reaches them only through
`withTenant(db, { workspaceIds }, fn)`. A test fails if a new table misses the policies
(see AD-003 in `.specs/STATE.md`).
