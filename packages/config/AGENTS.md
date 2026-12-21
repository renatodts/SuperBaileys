# packages/config

Environment schemas for each process, `loadConfig`, the logger with secret redaction, the main
runner and health helpers. Every process reads configuration only through this package.

## Entry files

- `src/env.ts` - one zod schema per process (api, worker, wa-gateway, CLIs); example secrets
  refused in production; must match `.env.example` (a test checks it)
- `src/logger.ts` - `createLogger(name)`, `runMain(fn)`
- `src/redact.ts` - `redactSecrets()` for boot errors
- `src/health.ts` - `runChecks`, `startHealthServer` for processes without an HTTP api

## Rules that bind it

- AD-006 - never log secrets: config errors name variables only
- AD-008 - config only via `loadConfig(<schema>)`; logs only via `createLogger`
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/config test` (no services needed)

## Do not

- Do not read `process.env` outside this package
- Do not add an env var without `.env.example`, compose, the Coolify apps and the [self-hosting guide](../../docs/self-hosting.md) (see
  [side effects](../../docs/side-effects.md#checklist))
