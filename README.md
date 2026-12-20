# SuperBaileys

Multi-tenant WhatsApp customer-service SaaS for agencies: one agency, many managed companies,
shared inbox, CRM, sales pipeline and an optional bot. WhatsApp is reached through
[Baileys](https://github.com/WhiskeySockets/Baileys), isolated in its own gateway service.

## Layout

```
apps/
  web          panel (Next.js)
  api          REST + WebSocket (Fastify); migrates the database on boot
  worker       queues: bot, sends, scheduled jobs (BullMQ)
  wa-gateway   Baileys sessions
packages/
  config       env validation, logger with secret redaction, health helpers
  db           Drizzle schema, migrations, tenant isolation (RLS), super-admin bootstrap
  shared       queue names and zod job schemas
  channel      channel interface and the Baileys adapter
  bot-engine   flow execution, later AI agents
  ui           panel components
```

Specs and decisions: `.specs/STATE.md` and `.specs/features/<feature>/plan.md`.

## Develop

Requires Node 22+, pnpm 10 and Docker.

```sh
pnpm install
cp .env.example .env
pnpm infra:up      # Postgres 17, Redis 7, SeaweedFS (S3) on 127.0.0.1
pnpm dev           # web :3000, api :3001, worker :3002, wa-gateway :3003
pnpm verify        # lint, typecheck, tests, build: run before every push
```

Tests need the dev infrastructure running (`pnpm infra:up`).

## Install (self-hosted)

```sh
cp .env.example .env   # change every CHANGE ME value; set SUPERADMIN_EMAIL/PASSWORD
docker compose up -d --build
```

The api applies migrations, creates the restricted database role `superbaileys_app` and the first
super-admin on boot. In production every example secret is refused. Only ports 3000 (web) and
3001 (api) are published.

## Tenant isolation

Every table under `agencies` carries `agency_id` and has forced row level security; company-scoped
tables also carry `company_id`. Runtime code reaches them only through
`withTenant(db, { agencyId, companyIds }, fn)`. A test fails if a new table misses the policies
(see AD-003 in `.specs/STATE.md`).
