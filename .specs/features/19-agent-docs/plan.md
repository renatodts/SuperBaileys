# Documentation for agents: AGENTS.md, docs/ and patterns

**Approved**: 2026-12-21 - product-owner proxy: "I APPROVE the 19-agent-docs plan with conditions: (1) before writing `docs/patterns/*`, `plan.md` gains a section `## Pattern catalog` that lists the patterns found in `.specs/features/*/plan.md`, `.specs/STATE.md` and `.specs/ui-guidelines.md`, each with its origin and destination (\"doc in <file>\", \"already in AD-NNN/ui-guidelines, link only\" or \"discarded: <reason>\"), and only what is marked as doc goes into the patterns; (2) every file in `docs/**/*.md` opens with a line of purpose and a table of sections with anchors right below the title, `pnpm docs:check` fails when the table is missing or points to an anchor that does not exist, and the root `AGENTS.md` has at most 150 lines, also checked; (3) `pnpm docs:check` fails when a queue name of `packages/shared/src/queues.ts` or a directory of `apps/*` or `packages/*` does not appear in `docs/architecture.md`, so that the architecture does not get out of date silently; (4) the root `AGENTS.md` says that a small change, when the skill dispenses with `plan.md`, still goes through `docs/side-effects.md` and the map of `docs/docs-maintenance.md`, and records the lines `Side effects check:` and `Docs check:` in the commit body; add the three items of Q4 to Must never. Approved by proxy under Renato's standing authorization of 2026-12-20." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** `apps/web/AGENTS.md` commits both blocks `next dev` writes (rules and upgrade reminders) and tells agents to note an upgrade reminder as a Backlog idea instead of acting on it mid-feature (builder's call, within criterion 3); Renato 2026-12-21: "in this documentation phase, pay attention to the repo's README.md too, after all it is important to keep it updated" (translated) - README reviewed whole: new `## What it does`, `## CRM and sales`, `## Bots and AI agents`, `## Accounts and access`, first super-admin by `/setup` code, stale "until the panel has these screens" and "agents answer only in Test" lines fixed; the doc map routes visible features to the README
**Review:** sent at d3dc14e - fresh reviewer sub-agent on `775c133..d3dc14e`
**Fix pass:** done - F1: `checkArchitecture` now needs each queue as a whole code span and each unit as a whole path (sample test with `wa-send-expiry`, `bot-ai.ts`, `packages/aix`); notes left as notes
**Break the plan:** round 1 - critical: 0 - high: 2 - H1 STATE.md backlog items with no dashboard entry (Accounts v2 security gaps among them) would leave every queue: criterion 24 now adds them to the dashboard as `ideia` first, with a Must never row; H2 the audit guard read only `action: '<x>'` literals in two folders and missed ternaries and other packages: criterion 23 collects every quoted `'x.y'` in any `action:` expression in all apps and packages, count corrected to 61, and `deal.*` sentences reuse `dealActivityText` (criterion 22)
**Side effects check:** all 18 rows of `docs/side-effects.md` walked against `775c133..HEAD` - applied: audit sentence (26 added, guard test), screen (Audit texts only, no layout change), copy (Portuguese sentences), dependency (none added), docs, decisions (AD-039 + index line), deploy (CI after push); no table, queue, realtime, env var, migration, WhatsApp, contact data, log or paid service touched - gap found and fixed: `pnpm --filter <pkg> test -- <file>` runs every file, docs now say `test <file>`
**Docs check:** re-read README `## Layout` (fixed: SSE, ai, placeholders), root and folder `AGENTS.md`, every `docs/` file, `.specs/STATE.md` Backlog and Progress - `pnpm docs:check` green

## Problem

Every feature thread of the factory starts cold. To know how the project works it has to read
`.specs/STATE.md` (112 KB, 38 decisions of up to 1,500 characters each in one table), the
266-line `README.md`, the previous `plan.md` (75 KB for 18-ai-tools) and the code. There is no
`AGENTS.md`, so a coding agent gets no project instructions on start, and nothing says which part
of that material a given change needs. The material that exists is partly wrong: the README
`## Layout` says the api serves "REST + WebSocket" (it is Server-Sent Events since AD-016) and that
`packages/channel` holds "the Baileys adapter" (it is a 2-line placeholder; Baileys lives only in
`apps/wa-gateway`, AD-012). No file draws the architecture.

Side effects that a change owes elsewhere are remembered by nobody. Renato's example in the
backlog: "if something with auditing was touched, see whether its translation is in the panel" (translated). It already
happened: 26 of the 61 `audit_log` actions the code writes (`deal.*`, `stage.*`, `bot_agent.*`,
`ai_*`, `contact.bot`) have no sentence in `apps/web/lib/accounts.ts` `auditSentence`, so
Audit shows them raw, e.g. "Renato: deal.create" (every quoted `'x.y'` inside an
`action:` expression in `apps/*/src` and `packages/*/src`, against the `case` labels, 2026-12-21).

Who pays: Renato, through threads that spend their context reading everything, repeat decisions
differently, and ship side-effect gaps the review does not look for.

When this ships, an agent that opens the repository is told in one table where to read for the
change it was given, reads a short `AGENTS.md` per app or package, finds the architecture drawn
and true, follows written backend, testing and UI patterns, walks one side-effects checklist when
it plans and again before the review, and cannot merge docs that point at files that do not exist
or an audit action without a Portuguese sentence.

## Must never

| Must never                                                                                                              | Mechanism                                                                                                                                                                                                                                              | Criterion |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A doc points an agent at a file, section or decision that does not exist (an agent then guesses)                        | `pnpm docs:check` (run by `pnpm verify`, so by CI) fails on a broken relative link or anchor in any `AGENTS.md` or `docs/**/*.md`                                                                                                                      | 6, 7, 9   |
| A second copy of a rule drifts from the first (two truths)                                                              | docs link to `.specs/STATE.md` (AD-NNN) and `.specs/ui-guidelines.md`, never restate them; `docs/decisions.md` holds one line per AD (title only), and the check fails when an AD of STATE.md is missing from it or the index names one STATE.md lacks | 4, 5      |
| An audit action shows raw ("Renato: deal.create") in Audit                                                              | web test collects every quoted `'<x>.<y>'` inside any `action:` expression (ternaries and row lists included) in `apps/*/src` and `packages/*/src` and fails when `auditSentence` returns the raw fallback for it                                      | 22, 23    |
| A deferred idea or open review gap in STATE.md `## Backlog` drops out of every queue when the section becomes a pointer | each item is added to the dashboard backlog as `ideia` (or recorded as already absorbed, with the dashboard id) before the pointer lands; the moved notes keep a `-> backlog/<id>` tag per item                                                        | 24        |
| The docs change break the running app or a deploy                                                                       | only `.md` files, one root script, one test file and `auditSentence` cases change; `apps/web/AGENTS.md` keeps the block `next dev` manages, so `next dev` leaves the tree clean                                                                        | 3, 9      |
| The root `AGENTS.md` becomes a second STATE.md (rules copied instead of routed)                                         | at most 150 lines, checked by `pnpm docs:check`; content is routing and links                                                                                                                                                                          | 26        |
| A small change made without `plan.md` skips the side-effects and docs steps                                             | root `AGENTS.md` rule: the commit body carries `Side effects check:` and `Docs check:` lines                                                                                                                                                           | 2, 29     |
| Replacing STATE.md `## Backlog` loses or changes a Decisions or Progress row                                            | the AD index check fails on a missing AD either way (criterion 5); only `## Backlog` and the last Progress line are edited, checked in the diff                                                                                                        | 5, 24, 25 |
| Next's managed block overwrites the project's own `apps/web/AGENTS.md` text                                             | verified: `next dev` upserts only between its `<!-- BEGIN:nextjs-agent-rules -->` markers (see External behavior)                                                                                                                                      | 3         |

## External behavior

| Behavior relied on                                                                                                                                                                                                             | Verified by   | Evidence                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next dev` (16.5.3) creates `AGENTS.md` in the app root when missing and, when present, replaces only the text between `<!-- BEGIN:nextjs-agent-rules -->` and `<!-- END:nextjs-agent-rules -->` (appends the block if absent) | doc + sandbox | `node_modules/next/dist/server/lib/generate-agent-files.js` `writeAgentFiles` / `upsertAgentRulesBlock`, read 2026-12-21. Sandbox 2026-12-21: the first `next dev` also appended a second managed block, `<!-- BEGIN:nextjs-agent-upgrade -->` (default `experimental.agentUpgrade`); with both blocks committed a second `next dev` left the file byte-identical (criterion 3) |
| Claude Code reads `AGENTS.md` when the directory and its parents have no `CLAUDE.md` (default "Project instructions" mode `claude-md-or-agents-md`), and loads a subfolder's `AGENTS.md` when it reads a file there            | doc           | [devops.com, Claude Code 2.1.277, 2026-09-18](https://devops.com/claude-code-adds-agents-md-fallback-cutting-instruction-file-sprawl/); the repo has no `CLAUDE.md` (`find`, 2026-12-21)                                                                                                                                                                                        |
| GitHub renders mermaid in `.md` files                                                                                                                                                                                          | doc           | GitHub docs "Creating diagrams" (mermaid code blocks)                                                                                                                                                                                                                                                                                                                           |

## Shape

This reuses `.specs/STATE.md` (decisions), `.specs/ui-guidelines.md` (UI rules) and the README
(operator runbooks) as the single source of each rule; the new files only route to them and add
what no file holds yet (architecture drawing, code patterns, side-effects checklist, doc rules).
Rules that change an outcome run in tests: the doc checks in `scripts/docs/docs.test.ts`
(vitest, run by `pnpm docs:check` inside `pnpm verify`) and the audit-sentence rule in
`apps/web/test/audit-sentences.test.ts`.

1. agent opens the repo -> `AGENTS.md` (new) - "Read this first" table: task kind -> files to read; golden rules; commands
2. `AGENTS.md` -> `apps/*/AGENTS.md`, `packages/*/AGENTS.md`, `e2e/AGENTS.md` (new) - what the unit owns, entry files, rules (AD ids), how to test it, what not to do
3. `AGENTS.md` -> `docs/` (new): `architecture.md` (diagrams), `decisions.md` (AD index by topic), `patterns/backend.md`, `patterns/testing.md`, `patterns/web.md` (code patterns of the panel; look and behaviour stay in `.specs/ui-guidelines.md`), `side-effects.md` (checklist), `docs-maintenance.md` (when and how docs are updated, doc map by path)
4. TLC Spec Lean plan (exists, `.specs/features/<n>/plan.md`) - gets a `## Side effects` section from `docs/side-effects.md` (preventive); before the review, a `**Side effects check:**` line (corrective) and a `**Docs check:**` line
5. `pnpm verify` (exists) -> `pnpm docs:check` (new) - link, anchor, AGENTS.md coverage and AD-index checks; CI runs `pnpm verify` (exists), so a broken doc fails CI
6. `apps/web/test/audit-sentences.test.ts` (new) - every audit action written in code has a sentence

```mermaid
flowchart LR
  A["1. AGENTS.md (door 1)"] --> B["2. apps/*, packages/*, e2e AGENTS.md (door 1)"]
  A --> C["3. docs/ (door 2)"]
  C --> D["4. plan.md Side effects (door 4)"]
  C -. links .-> S[".specs/STATE.md, ui-guidelines.md, README (exists)"]
  E["5. pnpm verify (exists)"] --> F["pnpm docs:check (door 3)"]
  E --> G["6. apps/web/test/audit-sentences.test.ts (new)"]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                                                                                                                                         |
| stored data | nothing to migrate                                                                                                                                                                                                                                                                                                                                                                           |
| readers     | Audit (`apps/web/app/audit.tsx`, via `auditSentence`) shows a sentence for the 26 actions that were raw                                                                                                                                                                                                                                                                                      |
| shared code | `package.json` `verify` gains `&& pnpm docs:check` - callers: `.github/workflows/ci.yml` (`pnpm verify`), every thread's gate run; `.gitignore` drops `apps/web/AGENTS.md` (it is committed now); README `## Layout` corrected and points at `AGENTS.md`; `.specs/STATE.md` `## Backlog` replaced by a pointer to the dashboard backlog (Ingest note), `## Decisions` gains one row (AD-039) |

Data: none - no table or stored value changes.

States: none - documents and a dev check; no entity moves through states (Next's file has no lifecycle beyond the upsert).

## Surface

None - nothing consumed outside. (`pnpm docs:check` is a dev command: prints vitest output, exit 0 when every check passes, 1 otherwise.)

## Landing

| One-way door                                                                            | Literal shape                                                                                                                                                           | Alternative rejected                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent instructions live in `AGENTS.md` (root + one per app/package/e2e), no `CLAUDE.md` | root `AGENTS.md` opens with a `## Read this first` table (`Task` / `Read`) ahead of everything else                                                                     | `CLAUDE.md` importing `AGENTS.md`: Claude Code reads `AGENTS.md` by default when there is no `CLAUDE.md`, other agents read only `AGENTS.md`, and a `CLAUDE.md` would load the text twice in `claude-md-and-agents-md` mode |
| `docs/` tree for agent docs; `.specs/` stays the TLC Spec Lean store                    | `docs/architecture.md`, `docs/decisions.md`, `docs/patterns/{backend,testing,web}.md`, `docs/side-effects.md`, `docs/docs-maintenance.md`                               | moving `STATE.md` or `ui-guidelines.md` into `docs/`: the TLC Spec Lean skill reads `.specs/STATE.md`, and AD-037 names the guideline's path                                                                                |
| Doc checks are a test suite run by `pnpm verify`                                        | root script `"docs:check": "vitest run --config scripts/docs/vitest.config.ts"`; `verify` = `pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm docs:check` | a separate CI step: threads run `pnpm verify` locally before pushing (AD-002), so a check outside it is skipped                                                                                                             |
| Every plan carries `## Side effects` and two lines before review                        | `## Side effects` table (`Item` / `Applies?` / `Where`) after `## Landing`; `**Side effects check:**` and `**Docs check:**` lines under `**Break the plan:**`           | editing the TLC Spec Lean skill: it is a third-party skill fetched per thread; extra sections and lines are allowed by its `validate_plan.py` (it checks only required sections)                                            |

- Nothing else in this change is hard to reverse

## Criteria

### S1: an agent knows where to read, and the docs cannot point nowhere (P1)

Root `AGENTS.md`, `docs/decisions.md` and `pnpm docs:check` in `pnpm verify`.

**Acceptance Criteria**

1. The repository SHALL have `AGENTS.md` at the root whose first section after the title is `## Read this first`, a table with one row per task kind (at least: any change; backend route or rule; database table or migration; WhatsApp gateway; worker job or queue; bot or AI; screen; tests; deploy or infra; docs only) naming the files to read, in order, and nothing else above it but a one-paragraph summary
2. The root `AGENTS.md` SHALL state these rules, each in at most three lines with a link to where it is detailed: every change goes through TLC Spec Lean and the skill decides how much of it a small change needs (the skill's own "under roughly three files, no one-way door" rule); docs are updated in the same commit as the code they describe; before review the docs-maintenance check and the side-effects check run; code, docs and commits in English, UI text in Portuguese; the gate commands (`pnpm verify`, `pnpm e2e` for screens); open a pull request to the intended base after the local checks (AD-002)
3. WHEN `next dev` starts in `apps/web` with the committed `apps/web/AGENTS.md` THEN `git status` SHALL stay clean (the file already holds Next's managed block) and the project's own text SHALL remain
4. The file `docs/decisions.md` SHALL list every `AD-NNN` of `.specs/STATE.md` exactly once, grouped under topic headings (process, tenancy and security, WhatsApp, inbox and media, accounts and white-label, CRM and sales, bot and AI, web and UI, infra and deploy), each line: id link, one-line title of at most 120 characters, and status when not active
5. IF an `AD-NNN` exists in `.specs/STATE.md` and not in `docs/decisions.md`, or the index names an id STATE.md lacks, THEN `pnpm docs:check` SHALL fail naming the id
   - AD-039 added to STATE.md only -> fails "AD-039 missing from docs/decisions.md"; AD-040 only in the index -> fails
6. IF a relative link in `AGENTS.md`, any `*/AGENTS.md` or `docs/**/*.md` targets a file that does not exist THEN `pnpm docs:check` SHALL fail naming the file and the link
   - `[x](docs/nope.md)` -> fails; a link to another site -> ignored; `[x](../README.md)` from `docs/` -> passes
7. IF such a link carries `#anchor` and the target `.md` has no heading whose GitHub slug equals it THEN `pnpm docs:check` SHALL fail
   - `README.md#tenant-isolation` -> passes; `README.md#tenant` -> fails; `.specs/STATE.md#decisions` -> passes
8. IF a directory under `apps/` or `packages/`, or `e2e/`, has a `package.json` and no `AGENTS.md` THEN `pnpm docs:check` SHALL fail naming it
9. The command `pnpm verify` SHALL run `pnpm docs:check` after build, so CI (`.github/workflows/ci.yml`, which runs `pnpm verify`) fails on a broken doc
10. The checker's rules (criteria 5-8, 11) SHALL have tests that feed them sample files and assert both the passing and failing case
11. IF a line of the root `## Read this first` table names a path that does not exist THEN `pnpm docs:check` SHALL fail (paths in backticks, globs with `*` checked for at least one match)

### S2: each app and package explains itself (P1)

**Acceptance Criteria**

12. Each of `apps/api`, `apps/web`, `apps/worker`, `apps/wa-gateway`, `packages/ai`, `packages/bot-engine`, `packages/channel`, `packages/config`, `packages/db`, `packages/shared`, `packages/ui` and `e2e` SHALL have an `AGENTS.md` of at most 80 lines (Next's managed block not counted) with, in this order: what it owns (one paragraph), entry files (path - role), rules that bind it (AD ids with one line each, linking `docs/decisions.md` or STATE.md, never restating the decision), how to test it (command and what it needs running), and "Do not" lines; `packages/channel` and `packages/ui` SHALL say they are placeholders today and where the real code lives
13. The README `## Layout` SHALL match the code (api: REST + Server-Sent Events; `packages/ai` listed; `channel` and `ui` as placeholders; `e2e/` listed) and point to `AGENTS.md` for agents

### S3: the architecture is drawn and the patterns are written (P1)

**Acceptance Criteria**

14. The file `docs/architecture.md` SHALL hold mermaid drawings, each followed by a numbered list naming real modules, of: (a) the services and stores (web, api, worker, wa-gateway, Postgres, Redis, S3, LiteLLM/AI providers) with who talks to whom; (b) an inbound WhatsApp message to the browser (gateway -> `wa-inbound` -> worker -> Postgres -> `rt:events` -> api SSE -> web refetch); (c) an outbound send (web -> api -> `wa-send-<numberId>` -> gateway -> `wa-message-update`); (d) a bot turn with an AI step (worker `bot-ai` job, `@superbaileys/ai`, tools); (e) production deploy (CI verify -> Coolify apps, AD-030); and an `erDiagram` of the main tables grouped by tenancy level (instance, agency, company), with every queue name taken from `packages/shared/src/queues.ts`
15. The file `docs/patterns/backend.md` SHALL describe, each with the file to copy from and the AD it comes from: a new api route (session, tenant context, 404/403 rule AD-018, CSRF header, zod input, error shape), a rule in `packages/db/src/<topic>.ts` shared by api, worker and CLI, a new table (RLS, `rls-coverage`, composite tenant FKs, migration via `pnpm db:generate`), a new queue/job (schema in `@superbaileys/shared`, job options AD-011/AD-014, idempotent consumer), audit rows (AD-025), realtime events (AD-016), config and secrets (AD-006, AD-008)
16. The file `docs/patterns/testing.md` SHALL describe the test layers (package vitest, api with real Postgres/Redis/S3 env vars `TEST_*`, web unit tests, FakeSocket gateway harness, `pnpm e2e`), how to start the services locally, and which layer a rule belongs in (TLC Spec Lean rule 2)
17. The file `docs/patterns/web.md` SHALL describe the panel's code patterns (api client and `/api` proxy AD-017, `useRunner`/`ErrorLine`, CSS files per area, shortcuts registry, `Modal`, `Tip`, Portuguese copy) and SHALL link `.specs/ui-guidelines.md` for look, focus and keyboard without copying its rules

### S4: side effects are checked before and after (P1)

**Acceptance Criteria**

18. The file `docs/side-effects.md` SHALL hold a checklist table (`Item` / `When it applies` / `What to check` / `Guard`), with at least: audit action -> Portuguese sentence in `auditSentence`; new table -> RLS + `rls-coverage`; new queue or job -> schema in shared, job options, idempotency; realtime kind -> SSE filter and the screen that refetches; new env var -> config schema, `.env.example`, compose, Coolify apps (AD-030), README; new screen or control -> ui-guidelines, both e2e viewports, shortcut registry and keycap tooltip; new user-facing error code -> Portuguese text in the web error map; role or permission change -> both api checks and hidden controls; new dependency -> pinned, bundled per AD-008, image; WhatsApp behaviour -> README real-phone check step; data about a contact -> LGPD backlog item; deploy-visible change -> CI deploy job ran; docs -> `docs/docs-maintenance.md` map
19. The file `docs/side-effects.md` SHALL say how it is used: a plan copies the rows that apply into its `## Side effects` section (preventive), and before the review the builder walks every row against the diff and writes `**Side effects check:** <rows checked> - <gaps fixed>` on the plan (corrective); the reviewer is pointed at the plan's section through the plan itself
20. The file `docs/docs-maintenance.md` SHALL hold the doc map (changed path glob -> docs to re-read and update), the rule that a doc changes in the same commit as the code it describes, and the before-review step: re-read only the docs the map names for the diff's paths, fix what the change made false, run `pnpm docs:check`, and write `**Docs check:** <docs re-read> - <what changed>` on the plan
21. The plan of this feature SHALL carry a `## Side effects` section and both lines, as the first use

### S5: the audit gap is closed and guarded (P1)

**Acceptance Criteria**

22. WHEN Audit lists a row whose action is any of the 61 actions the code writes THEN it SHALL show a Portuguese sentence, never `<name>: <action>`; `deal.*` rows SHALL reuse `dealActivityText` from `apps/web/lib/sales.ts` (one set of deal sentences)

- `deal.create` -> "Renato created the deal in New"; `ai_connection.delete` -> a sentence naming the connection when `detail` holds its name

23. IF a quoted `'<entity>.<verb>'` appears inside an `action:` expression anywhere in `apps/*/src` or `packages/*/src` without a sentence in `auditSentence` THEN `apps/web/test/audit-sentences.test.ts` SHALL fail naming the action (the test reads the source files, so no list is kept by hand)

- `action: on ? 'contact.bot_on' : 'contact.bot_off'` with no case -> fails naming both; `rows.push({ action: 'deal.move' })` -> collected

### S6: the backlog has one home (P2)

**Acceptance Criteria**

24. The file `.specs/STATE.md` `## Backlog` SHALL be replaced by a short pointer to the dashboard Backlog (artifact db collection `backlog`, rules in the factory README) plus the existing deferred notes moved under a `## Deferred notes (history)` heading unchanged; before that, every item there that the dashboard does not hold SHALL be added to the dashboard as state `ideia` (source "Factory", notes = the STATE.md text), and each moved note SHALL end with `-> backlog/<id>`, so nothing leaves the queue Renato reads and no second queue is kept
25. The file `.specs/STATE.md` `## Progress` SHALL drop its stale last line ("Next feature: the CRM ... paused") and gain the 19-agent-docs line after merge

### S7: the product owner's conditions (P1)

**Acceptance Criteria**

26. IF the root `AGENTS.md` is longer than 150 lines THEN `pnpm docs:check` SHALL fail
27. The file of each `docs/**/*.md` SHALL open, under its title, with a one-line purpose and a `| Section | ... |` table linking each `##` heading by anchor; IF the table is missing or names an anchor the file lacks THEN `pnpm docs:check` SHALL fail
    - table linking `#shape` with a `## Shape` heading -> passes; no table -> fails; `#gone` -> fails
28. IF a queue name exported by `packages/shared/src/queues.ts` (literal or `<prefix>-<numberId>` family), or a directory of `apps/*` or `packages/*`, is not named in `docs/architecture.md` THEN `pnpm docs:check` SHALL fail naming it
29. The root `AGENTS.md` SHALL say that a small change for which the skill skips `plan.md` still walks `docs/side-effects.md` and the `docs/docs-maintenance.md` map and writes `Side effects check:` and `Docs check:` lines in the commit body
30. The plan of this feature SHALL hold a `## Pattern catalog` (pattern, source, destination: `doc in <file>`, `already in AD-NNN / ui-guidelines - link only`, or `dropped: <reason>`), written before `docs/patterns/*`, and only rows marked `doc in` SHALL become pattern text

## Side effects

| Item                        | Applies?                                 | Where              |
| --------------------------- | ---------------------------------------- | ------------------ |
| audit action -> sentence    | yes - 26 missing today                   | S5, criteria 22-23 |
| new table / RLS             | no                                       | -                  |
| queue / job / realtime      | no                                       | -                  |
| env var / compose / Coolify | no                                       | -                  |
| screen or control           | no new screen; Audit shows new sentences | S5, criteria 22-23 |
| dependency                  | no (vitest already a root devDependency) | -                  |
| `pnpm verify` / CI          | yes - verify gains docs:check            | criterion 9        |
| docs                        | yes - this is the feature                | all                |

## Pattern catalog

Survey of `.specs/STATE.md` (AD-001..AD-038), `.specs/ui-guidelines.md`, every `plan.md` `## Landing`
(01-18) and every `review.md` `## Findings` (01-18), 2026-12-21 (PO condition 1). Destination
`doc in <file>` becomes pattern text; `link only` is routed to its AD or guideline; `dropped` is
not documented.

| Pattern                                                                                                                         | Source                                | Destination                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------- |
| Packages as TS source, apps bundled by tsup, workspace deps as devDependencies                                                  | AD-008, 01 door 1                     | doc in `docs/patterns/backend.md` (how to add a package), rule link AD-008        |
| Config only via `loadConfig(<schema>)`, schemas in `packages/config/src/env.ts`; never log secrets                              | AD-006, AD-008, 01 door 4             | doc in `docs/patterns/backend.md` (adding an env var)                             |
| Tenant isolation: `agency_id`/`company_id`, forced RLS, `withTenant`/`withSystem`, `rls-coverage`                               | AD-003, 01 door 2                     | doc in `docs/patterns/backend.md` (new table), rule link AD-003                   |
| Hand-written RLS/FK migration next to the drizzle-generated one                                                                 | 05, 13, 18 migrations                 | doc in `docs/patterns/backend.md`                                                 |
| Composite tenant FKs (`(id, agency_id[, company_id])`)                                                                          | AD-028, 18 door 1                     | doc in `docs/patterns/backend.md`                                                 |
| Route shape: `authed` + `scoped`, zod parse to 400 `invalid_request`, `InboxError(status, code)`, 404 invisible / 403 forbidden | AD-018, AD-024, 03, 09                | doc in `docs/patterns/backend.md`                                                 |
| CSRF header `x-sb-csrf: 1` on non-GET; browsers only via `/api` proxy                                                           | AD-017                                | doc in `docs/patterns/web.md` + backend (one line each), rule link AD-017         |
| Rules in `packages/db/src/<topic>.ts`, shared by api routes, worker and CLI                                                     | 05 (Renato), 08, 09, 13, 18           | doc in `docs/patterns/backend.md`                                                 |
| Queue names + zod job schemas in `@superbaileys/shared`; job options; idempotent consumers; concurrency 1 for order             | AD-005, AD-011, AD-013, AD-014        | doc in `docs/patterns/backend.md`                                                 |
| Retried job must not repeat a side effect (AI reply twice, send twice)                                                          | 16 review 1-3, 02 review 4            | doc in `docs/side-effects.md` (recurring findings)                                |
| Realtime: ids-only event on `rt:events`, browser refetches                                                                      | AD-016, 08 door 3, 09 door 2          | doc in `docs/patterns/backend.md` + `docs/architecture.md`                        |
| Audit row per configuration change, `<entity>.<verb>`, no secrets in `detail`, sentence in `auditSentence`                      | AD-025, 09 door 3, 11 door 4          | doc in `docs/patterns/backend.md`; guard in `docs/side-effects.md`                |
| Secrets encrypted with HKDF(`APP_SECRET`, info `<table>/v1`) AES-GCM                                                            | AD-010, AD-034, AD-038                | doc in `docs/patterns/backend.md`                                                 |
| Outbound HTTP only through `@superbaileys/ai` guard (SSRF), `AI_PRIVATE_HOSTS`                                                  | AD-034, AD-038                        | link only (AD-034) from `packages/ai/AGENTS.md`                                   |
| Baileys pinned and only in `apps/wa-gateway`; real-phone check                                                                  | AD-012                                | link only from `apps/wa-gateway/AGENTS.md`; side-effects row                      |
| Session control by desired state + lock                                                                                         | AD-009                                | link only from `apps/wa-gateway/AGENTS.md`                                        |
| Media through gateway, S3 key layout, served only by api                                                                        | AD-019, AD-020, AD-021                | link only; drawn in `docs/architecture.md`                                        |
| Per-area Portuguese error map `<area>ErrorText(code)` in `apps/web/lib`                                                         | 05, 08, 09, 11, 13                    | doc in `docs/patterns/web.md`; side-effects row                                   |
| `useRunner` / `ErrorLine`, `Modal`, `Tip`, shortcuts registry, CSS per area, glass tokens                                       | AD-037, ui-guidelines                 | `useRunner`/CSS doc in `docs/patterns/web.md`; the rest link only (ui-guidelines) |
| Screen shows done only after the api accepted; stale controls after an action                                                   | 09 review 1, 10 review, 13 review 2-3 | doc in `docs/side-effects.md` (recurring findings)                                |
| Concurrent edits must not overwrite a colleague's change                                                                        | 08 review 1-2                         | doc in `docs/side-effects.md` (recurring findings)                                |
| Archived company / blocked agency drop out of access                                                                            | AD-018, 03 review 2                   | doc in `docs/side-effects.md` (role and access row)                               |
| Pagination by cursor with stable tie-break                                                                                      | 05 review F3                          | doc in `docs/patterns/backend.md` (lists)                                         |
| Tests: real Postgres/Redis/S3 via `TEST_*`, files one at a time, FakeSocket harness, e2e compose project                        | AD-008, AD-031, 02                    | doc in `docs/patterns/testing.md`                                                 |
| Browser e2e at 1280x800 and 390x844                                                                                             | AD-031, ui-guidelines                 | link only from `docs/patterns/testing.md`                                         |
| Zero-downtime deploy as five Coolify resources; CI deploy order                                                                 | AD-030                                | link only from `docs/architecture.md` (drawing) and README                        |
| Factory process (PO proxy, gates, one thread per feature, status.json)                                                          | AD-001, AD-002, AD-007                | link only from `AGENTS.md`                                                        |
| Feature order / roadmap decisions                                                                                               | AD-022, AD-023, AD-035                | dropped from patterns: history, listed in `docs/decisions.md` only                |
| Flow JSON versions, bot rules, AI tools                                                                                         | AD-032, AD-033, AD-036, AD-038        | link only from `packages/bot-engine/AGENTS.md`, `apps/worker/AGENTS.md`           |
| Biome renumbers ordered lists in `.specs` markdown                                                                              | factory memory                        | doc in `docs/docs-maintenance.md`                                                 |

## Out of scope

| Excluded                                                                      | Why                                                                                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Rewriting or splitting `.specs/STATE.md`                                      | the TLC Spec Lean skill reads it; `docs/decisions.md` gives the progressive-disclosure index instead |
| Copying UI rules into `docs/`                                                 | `.specs/ui-guidelines.md` is the UI guide (AD-037); `docs/patterns/web.md` links it                  |
| Moving README runbooks (deploy, real-phone check, white-label domain)         | they are for the operator (Renato); AGENTS.md and docs link their anchors                            |
| Guards for other side effects (error-code texts, realtime kinds) beyond audit | each needs its own registry design; listed in the checklist as manual rows; a later backlog idea     |
| Running `pnpm e2e` in CI                                                      | next queue item ("E2E tests in CI")                                                                  |
| Changing the TLC Spec Lean skill itself                                       | third-party skill; project rules live in AGENTS.md                                                   |

## Assumptions

| Assumption                                            | Chosen default                                                                                                         | Rationale                                                                                                                                    | Confirmed? |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Name of the side-effects document                     | `docs/side-effects.md`, titled "Side effects checklist", first line says what a change owes other parts of the project | Renato: "if you want to give it another name, it doesn't need to be side-effects" (translated) - the plain name is clearest to agents; PO Q1 | y          |
| Fix the 26 untranslated audit actions in this feature | yes, with the guard test; `deal.*` reuse `dealActivityText`                                                            | it is the backlog's own example and the guard proves the checklist works; PO Q2                                                              | y          |
| Docs language                                         | English (project instruction: code, docs and commits in English)                                                       | Renato's standing rule 2026-12-20; PO Q3; Portuguese UI sentences appear quoted as UI literals                                               | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 side-effects doc name (PO proxy): "I accept `docs/side-effects.md` with the title \"Side effects checklist\". [...] the first line of the document must say in one sentence \"what a change owes to other parts of the project\"." - Assumptions, criterion 18
- Q2 fix the 26 audit actions (PO proxy): "Yes. The 26 audit actions that show up raw are fixed in this feature, together with the guard test. [...] The `deal.*` ones reuse `dealActivityText`" - criteria 22, 23
- Q3 docs language (PO proxy): "Yes. Docs, code and commits in English [...] UI text stays in Portuguese." - Assumptions
- Q4 must never (PO proxy): "I accept the plan's `## Must never` table and add three items: (a) The root `AGENTS.md` becoming a second `STATE.md` [...] Limit of 150 lines [...] (b) A small change, made without `plan.md`, skipping the side-effects and docs steps [...] (c) Swapping the Backlog of `STATE.md` for a pointer changing or losing any line of the Decisions table or of the Progress section" - Must never, criteria 26, 29, 24, 25
- Approval conditions (PO proxy): "(1) before writing `docs/patterns/*`, `plan.md` gains a section `## Pattern catalog` [...] (2) every file in `docs/**/*.md` opens with a line of purpose and a table of sections [...] (3) `pnpm docs:check` fails when a queue name [...] does not appear in `docs/architecture.md` [...] (4) the root `AGENTS.md` says that a small change [...] records the lines `Side effects check:` and `Docs check:` in the commit body" - criteria 30, 26-27, 28, 29

## Differences from the source

None - no binding source (the request is text only)

## Sources

- Backlog item "Documentation for agents: AGENTS.md, docs/ and patterns" (dashboard db `backlog/qxfl4nf9gkah1rwxbr4z`, Renato, with "Ingest (20/12/2026)" scope) - binding - the request
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - non-binding - product context
