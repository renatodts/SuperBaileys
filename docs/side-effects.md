# Side effects checklist

What a change owes other parts of the project: walk it when you plan (preventive) and again against the diff before the review (corrective).

| Section                                                 | What                                        |
| ------------------------------------------------------- | ------------------------------------------- |
| [How to use it](#how-to-use-it)                         | in the plan and before the review           |
| [Checklist](#checklist)                                 | every row, when it applies, its guard       |
| [Recurring review findings](#recurring-review-findings) | mistakes reviews have caught more than once |
| [Adding a row](#adding-a-row)                           | when this file grows                        |

## How to use it

1. **Plan (preventive).** Copy the rows that apply into the plan's `## Side effects` section
   (`Item` / `Applies?` / `Where`), each pointing at the criterion or slice that covers it. A row
   that applies and has no criterion is a gap in the plan.
2. **Before the review (corrective).** Walk every row of [Checklist](#checklist) against the diff
   (`git diff <base>..HEAD --stat` first, then the files), not only the rows the plan copied: a
   change often touches more than it planned. Fix what is missing, then write on the plan:
   `**Side effects check:** <rows that applied> - <gaps found and fixed, or none>`.
3. **No plan** (a small change the skill lets skip `plan.md`): do step 2 and put the line in the
   commit body as `Side effects check: ...`.
4. The reviewer reads the plan, so it sees both: the section and the line.

## Checklist

| Item               | When it applies                                                   | What to check                                                                                                                                                                                                                               | Guard                                               |
| ------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Audit sentence     | a new or changed `action: '<entity>.<verb>'`                      | a sentence, in both languages, in `auditSentence` (`apps/web/lib/accounts.ts`) using the row's `detail`; `detail` holds what the sentence needs and no secrets (AD-025)                                                                     | `apps/web/test/audit-sentences.test.ts`             |
| Tenant isolation   | a new table or a column `workspace_id`                            | forced RLS, policy, composite tenant FKs, grants in a hand-written migration (AD-003)                                                                                                                                                       | `findRlsGaps` test in `packages/db`                 |
| Access             | a new route, role check or visible id                             | 401 without session, 404 for an invisible id, 403 for a forbidden action (AD-018); an archived workspace drops out; a workspace admin cannot act on another admin                                                                           | api tests with two workspaces                       |
| Error texts        | a new api error code                                              | a line in the area's `<area>ErrorText` in `apps/web/lib`, in both catalogs                                                                                                                                                                  | manual                                              |
| Queue or job       | a new queue, job type or payload field                            | schema and `enqueue*` in `packages/shared`, job options (AD-011, AD-014), idempotent consumer, listed in [architecture](architecture.md#queues)                                                                                             | `pnpm docs:check` (names); worker test (retry)      |
| Realtime           | a change other people's screens should show                       | publish after commit, ids only (AD-016); the screen listens for the `kind` and refetches; new `kind` in `realtimeEventSchema`                                                                                                               | api test of the publish                             |
| Env var            | a new variable or a changed default                               | `packages/config/src/env.ts`, `.env.example`, `docker-compose.yml` (then `node infra/install/generate.mjs`), the Coolify apps (AD-030), [self-hosting guide](self-hosting.md); example secrets refused in production                        | config test (`.env.example`)                        |
| Migration          | any schema change                                                 | backward compatible with the version in production (add in one version, remove in a later version, AD-085); never edit a migration that ran; data changed or removed on purpose has its line in `infra/images/update-accepted.txt` (AD-146) | manual                                              |
| Screen or control  | a new screen, control or state                                    | [ui-guidelines](../.specs/ui-guidelines.md) (focus, `Tip`, shortcut in `lib/shortcuts.ts`), 1280x800 and 390x844, empty / loading / error states, done only after the api said OK                                                           | `pnpm e2e` (CI `e2e` job gates the deploy)          |
| Copy               | any user-facing text                                              | a key in both catalogs (AD-084), the same words the rest of the panel uses for the same thing; a text the api writes for the panel carries a code; customer messages and model text stay Portuguese                                         | `apps/web/test/i18n.test.ts`, `i18n-source.test.ts` |
| Dependency         | a new or upgraded package                                         | pinned when behaviour matters, bundled per AD-008, no network client pulled into the worker or gateway bundle, present in the Docker image                                                                                                  | `pnpm build`                                        |
| WhatsApp behaviour | anything that changes what reaches WhatsApp, or a Baileys upgrade | the [real-phone check](self-hosting.md#go-live-check-with-a-real-phone) step it affects (AD-012), told to Renato                                                                                                                            | manual, Renato                                      |
| Contact data       | a new place that stores data about a contact                      | erased by `eraseContact` (`packages/db/src/erasure.ts`, AD-113), and seeded in its test, which looks for the person in every column                                                                                                         | `packages/db/test/erasure.test.ts`                  |
| Logs               | a new log line                                                    | ids, codes and counts only; no message text, contact data, keys or query parameters (AD-006)                                                                                                                                                | `redactSecrets` covers secrets only                 |
| Paid service       | a new external service or a paid default                          | escalate to Renato before building                                                                                                                                                                                                          | manual                                              |
| Deploy             | any push to `main`                                                | the CI run's `deploy-dev` job ran and is green; production waits for a version (AD-085)                                                                                                                                                     | GitHub Actions                                      |
| Docs               | any change                                                        | the doc map in [docs-maintenance](docs-maintenance.md#doc-map), then `**Docs check:**`                                                                                                                                                      | `pnpm docs:check`                                   |
| Decisions          | a choice a later feature must follow                              | a new `AD-NNN` in `.specs/STATE.md` and a line in [decisions](decisions.md)                                                                                                                                                                 | `pnpm docs:check`                                   |

## Recurring review findings

Reviews of features 01-18 caught these more than once; check them on every change of the kind.

- **A retried job acts twice** (16-ai-step findings 1-3, 02 finding 4): a second AI reply, a
  second send, a message after a handoff. Re-check state under a lock; test the retry.
- **The screen says done when the api refused** (10, 13 findings 2-3): "Saved." after a 400, a
  card moved after a refused stage change.
- **Stale controls after an action** (09 finding 1): a button that no longer applies stays.
- **A concurrent edit is overwritten** (08 findings 1-2): an import or a field save replaces what a
  colleague just changed. Write only the fields that changed.
- **Access leaks through a state change** (03 finding 2, 05 F1, 06 finding 1): archived
  workspaces, demoting an admin through an invitation, a session from another workspace's domain.
- **Paging skips rows** (05 F3): compare cursors in the database with a tie-break.
- **Data in logs** (08 finding 3): a failed query's message carries its parameters.
- **Numbers parsed loosely** (13 findings 1-3): a valid value refused, a non-number saved as empty,
  an empty field saved as 0.

## Adding a row

When a review finds a side effect this file does not list, add a row (or a recurring finding) in
the fix pass, with its guard. Prefer a guard a test runs over a manual one, like the audit test.
