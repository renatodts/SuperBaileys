verified_sha: 2f5183f21bc6948d6e2d56025b56888545ab148d
fix_pass_sha: 0fe19354471b96c0030612916abca867be56f405
rebased_onto: cdb8ea4 (two ai fixes landed on main during the build) - verified_sha 2f5183f is now 7902348fd8ff9cf4c4500a6a045606d8183bf3e9, fix pass 2c75a07 is now 0fe1935

# Review: 19-agent-docs

Range: `775c133..2f5183f`. Nothing was uncommitted. Reviewer: a fresh sub-agent. Probes were throwaway files in `/tmp/review19/`. Nothing in the repository was changed except this file.

## Verdict

**Ship after one small fix.** The request, the Ingest scope, the PO answers Q1-Q4 and the four approval conditions are met. One probe confirmed a problem: the architecture-names check (criterion 28) passes when three of the eleven queues are deleted from `docs/architecture.md`. Every other check I ran was green: `pnpm docs:check` (19 tests), `apps/web/test/audit-sentences.test.ts` (4), the full web suite (116), `pnpm lint` (0 errors, 7 warnings) and the web typecheck.

## Findings

### F1 - `pnpm docs:check` lets three queues disappear from `docs/architecture.md` (criterion 28, PO condition 3)

`checkArchitecture` (`scripts/docs/checks.ts`) tests `arch.includes(needle)`. For a `<prefix>-<numberId>` family the needle is only the prefix. So:

- `wa-send-` is still found inside `wa-send-expiry`;
- `wa-media-` is still found inside `wa-media-expiry`;
- `bot-ai` is still found inside the file names `bot-ai.ts` and the job id `bot-ai-<runId>-<turn>`.

The condition was "fails when a queue name ... does not appear in `docs/architecture.md`, so the architecture is not left stale without warning". It does not hold for these three queues.

- **Probe:** `/tmp/review19/probe/arch2.test.ts`. It takes the real `docs/architecture.md`, deletes the Queues-table rows for `bot-ai`, `wa-send-<numberId>` and `wa-media-<numberId>`, and replaces every `wa-send-<numberId>`, `wa-send-numberId`, `wa-media-<numberId>` and `5. bot-ai job` with neutral words. It then runs `checkArchitecture(cut, queueNames(<packages/shared/src/*.ts>), [])`.
- **Input:** zero mentions of those names left.
- **Returned:** `errors: []`.
- **Control:** the same test for `system` (`arch.test.ts`) correctly returned `["docs/architecture.md does not name queue system"]`.
- **Fix direction:** match a whole name, either a backticked token or a word boundary that excludes `-` and `.`. Check families as `<prefix><numberId>` in the text. Add a sample test with `wa-send-expiry` present and `wa-send-<numberId>` absent.

### Screen captures

There are none. The plan cites no capture and the folder holds no `captures/`, so there are no inventory tables. The only screen change is Auditoria's text. Its sentences come from `auditSentence`, a pure function, which I checked against the `detail` each writer stores (Notes). I did not start the app.

## Notes

- **Criterion 3, probe passed:** I copied `apps/web/AGENTS.md` to `/tmp/review19/nextprobe/` and ran Next 16's own `writeAgentFiles`, `writeAgentUpgradeFiles` and `removeAgentFeedbackFiles` on it. All returned `unchanged`, and `cmp` with the committed file gave IDENTICAL.
- **Criterion 24, verified by a read-only `db_list` of the dashboard `backlog` collection:**
  - All 9 `-> backlog/<id>` ids exist.
  - 8 are `ideia` items from "Fábrica" whose notes contain the STATE.md text word for word.
  - `lgpd` already existed (`na_fila`, Product owner), so it was absorbed rather than added.
- **Must never "Decisions/Progress row lost or changed": held.** With whitespace normalised, the old and new STATE.md differ only by:
  - the AD-039 row;
  - the stale Progress line, dropped;
  - the Backlog pointer;
  - the notes moved unchanged under `## Deferred notes (history)` plus their `-> backlog/<id>` suffixes.
    The whole Decisions table was re-padded (whitespace only). The Backlog intro line "Deferred by the product-owner proxy; each needs its own feature." was dropped. It was not a note.
- The dashboard `lgpd` item's notes still say to use "o item LGPD no Backlog do .specs/STATE.md". That text now lives under `## Deferred notes (history)`.
- **Criterion 25 is half done:** the stale line is gone, but the 19-agent-docs Progress line is still pending ("after merge").
- **Criterion 4:** `docs/decisions.md` lines are `- AD-NNN - title`, with no per-id link. There is one link to `STATE.md#decisions` in "How to use". The criterion says "id link". STATE.md rows have no anchors, so per-row links are impossible. Every line is at most 105 characters. All ADs are `active`, so no status marks are needed.
- **Criterion 2:**
  - The root rules point at their details as backticked paths and AD ids, not markdown links. Rule 1 (TLC Spec Lean) points at nothing.
  - "`pnpm e2e` for screens" appears only in the Commands table ("Playwright ...") and in `apps/web/AGENTS.md`, not as a gate in `## Rules` or in the "Screen or control" row.
- **Criterion 12:**
  - `apps/api/AGENTS.md` adds a "How a route looks" section between rules and tests, and `packages/db/AGENTS.md` adds "How to change it".
  - `packages/channel` and `packages/ui` have no "Entry files" section. They are placeholders, and both say so and where the real code lives.
- **Audit sentences vs stored `detail`:** checked for all 26 new cases against their writers in `packages/db/src/{deals,bot-agents,ai,ai-skills,ai-tools}.ts`. Every key the sentence reads is stored. `contact.bot` reads `to` (= `botDisabled`) the right way round.
- **Auditoria deal sentences reuse `dealActivityText`, as Q2 and criterion 22 require.** Outside the deal's own screen they lose their object:
  - "Renato moveu de Novo para Proposta" and "Renato excluiu o negócio" do not name the deal, though `detail.title` is stored for create and delete.
- `bot_agent.update` with `detail.active` (activate or deactivate) still reads "alterou o bot X". `ai_settings.update` ignores `detail.changed` and `provider`.
- **Guard regex in `audit-sentences.test.ts`:**
  - It stops at the first `,`, so `action: f(a, b) ? 'x.y' : 'x.z'` would be missed.
  - It reads only single-quoted actions (Biome enforces single quotes).
  - It also collects any `action: 'a.b'` key of a non-audit object (fails safe).
  - No such code exists today; grep found no non-literal action writers besides `r.action` and `a.action`, which pass through rows already collected.
- `scripts/docs/*.ts` is not in any tsconfig, so `pnpm typecheck` does not typecheck the checker (vitest still runs it).
- **Other `docs:check` blind spots:**
  - Reference-style links `[x]: path` are not checked.
  - Backticked paths are checked only in the root `## Read this first` table, not in other docs. I resolved every backticked file path in all AGENTS.md and `docs/` files by hand, and all exist.
- **Architecture facts verified against the code:**
  - all 29 tables in the erDiagram and the tenancy bullets;
  - `wa:lock:`, `wa:control`, `wa:sent:`, `WA_EVENT_JOB_OPTIONS` 8 attempts, `bot-ai-<runId>-<turn>`, `superbaileys_app`, `GET /events`;
  - the `/conversations/:id/{messages,media,read}` routes, `infra/coolify/deploy.sh`, `DEVOPS_URL`/`DEVOPS_TOKEN`;
  - the queue producer and consumer table against the `new Queue`/`new Worker` sites.
- **Pattern catalog (condition 1, criterion 30):** it appears in commit `e47b2d8`, before `docs/patterns/*` in `8d14745`. Pattern text follows the `doc in` rows. `link only` items are routed by AD id.
- Every symbol, file and copy source named in `docs/patterns/{backend,testing,web}.md` exists: `findRlsGaps`, `realtimeEventSchema`, `publishRealtime`, `createSecretCipher`, `listAudit`, `InboxError`, `authed`/`scoped`, `useRealtime`, `uploadFile`, `requireMe`, `ApiError`, `0021_ai_tools_rls.sql`, `TEST_APP_PASSWORD`, `fileParallelism: false`, `--passWithNoTests` for the placeholders.
- The request's "tooltip em atalhos principais" stays in `.specs/ui-guidelines.md` `## Tooltips` ("main buttons of a screen", `Tip` with keycaps). `docs/patterns/web.md` links to it and does not copy it, as the Ingest "Não duplicar" asks.
- **Side-effects checklist (request item 6, criteria 18-19):** it holds every required row, the "how to use" steps (preventive and corrective) and the "Recurring review findings" list. This plan carries `## Side effects` plus both lines (criterion 21).
- **Criterion 8 limit:** the coverage check reads only folders with a `package.json`, so a new folder without one under `apps/` or `packages/` would escape. None exists.
