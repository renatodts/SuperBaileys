verified_sha: 00243f8ef34a8ed72a84348d1414e4e5c48f7e89

# Review of 127-update-test

**Verdict: changes needed.** The gate runs where it was asked, and v0.1.0 to main passes for real.
But the test fails falsely for every version after the next one (1), and it passes when a person loses their workspace (2).

Checked with real runs: v0.1.0 to `v0.1.1-test.1` passes, update and restore, in 93 s.
`v0.1.1-test.2` (broken) fails, names the lost contact, `label` and `desired_state`, and leaves no container or volume.

## Findings

### 1. High - an update from v0.1.1 or later always fails, though nothing is lost

- Where: `infra/images/update.mjs`, `sql()` and `readRows()`.
- Why: psql connects as `superbaileys` with the default search path, so it finds the schema of that name first.
  Migration 0086 put views with v0.1.0's names there. v0.1.0 reads that way; from v0.1.1 the code reads `public` alone
  (`SEARCH_PATH`, `packages/db/src/client.ts`).
- Probe: `v0.1.1-test.1` retagged as `v0.1.1-test.9`, only `APP_VERSION` changed. `FROM=v0.1.1-test.1`, `OLD` = this repository.
- Returned: exit 1, over 50 lines such as `messages.workspace_id: the version before cannot read it any more`.
- Cause proven: a scratch copy that sends `set search_path = public;` before each query passes, 231 rows, update and restore.
- Effect: the next version passes; the one after it cannot be released until the script is fixed. A run by hand would show it;
  a tag without that run loses its number. Dozens of `dropped` lines would hide it and stop comparing those columns.
- Fix: read with the search path of the version FROM (its `SEARCH_PATH`; the default one for v0.1.0, which has none).

### 2. Medium - a person loses their only workspace and the test passes

- Where: `look()` in `update.mjs`, `compareSeen()` in `update-data.mjs`.
- Why: it reads conversations, messages, contacts, numbers, flows and deals, never which workspaces a person has or their role.
  Duda, Nina and Sara see none of these before, so nothing can go missing for them. The rows do not show it either:
  v0.1.0 keeps a master in `agency_members`, the new version reads `workspace_members`.
- Probe: `v0.1.1-test.9` = test.1 plus a migration that deletes Duda's row of `workspace_members`.
- Returned: `/api/me` of Duda has 1 workspace (admin) with test.1 and 0 with test.9.
  `update.mjs`, unchanged: exit 0, `v0.1.0 updates to v0.1.1-test.9 with its data, and goes back`.
- Limit: a mistake that also hits Mara, a master with conversations, should show in what Mara sees (not probed).
- Fix: compare the workspaces and roles of `/me`, mapped from the old names, and fail for a person with nothing to compare.

### 3. Medium - 36 of the 65 tables are empty, so losing all of their data passes, and nothing says so

- Where: `compareRows()` fails only when all tables together have no row (criterion 9 says "every row of every table").
- Probe: the same migration also ran `DELETE FROM` ai_connections, ai_agents, quick_replies, stores, kb_documents and queues.
- Returned: exit 0, `rows: 150 compared, all there`. A scratch copy listed the empty tables. Among them: AI connections and agents,
  knowledge base, departments and members, quick replies, stores and their orders, HTTP credentials, MCP servers, deal items, invitations.
- Effect: a green run reads as "all the data", and these hold what people set up, stored keys included.
- Fix: at least print the empty tables in the summary and say it in the guide; better, seed the ones with keys and settings.

### 4. Low - a doc names the wrong decision

- `docs/architecture.md:85`: "Search of the inbox (AD-146)" became "(AD-147)". The search is AD-146; AD-147 is this test.
- Probe: `git diff origin/main -- docs/architecture.md`, against `docs/decisions.md:95` and `:173`.

## Notes

By reading, not probed:

- Which run does what is as asked: `update` runs on a pushed version tag or candidate only; main, pull requests and a manual `ci` run skip it.
- `deploy-production` stops when `update` failed or was skipped; `images` names its result; `release` follows them.
- A rerun after publishing takes the same version before, because only versions below the tag count.
- "Never reaches WhatsApp" is one host, `web.whatsapp.com`, mapped to 127.0.0.1. Other hosts still resolve; the made-up session never opens.
- The conversation `talk` is left out of the column comparison, after the restore too, where nothing should have changed it.
- One `changed` or `removed` line accepts any number of rows of that column or table, not only the intended ones.
- bigint values pass through JSON numbers: a change above 2^53 can be missed.
- Rows of a table without a key are compared as a set: a lost duplicate is not seen.
- `look()` reads only the first page of messages. If a later seed fills it for `talk`, the two greetings push old ones out: a false failure.
- Of the queues, only `bot-hooks` is tried with work waiting.
- A copy of the project with no published images can no longer deploy a version tag: `previous.sh` errors, as criterion 4 says. The guide does not say it.
- A cancelled job can leave containers on a self-hosted runner; the next run removes them by project name.
- The plan lists CONTRIBUTING among the docs; it was not changed.
- `git status` had `plan.md` modified and uncommitted (the `Review:` line) when this review began.

## Fix pass

- 1, fixed: `sql()` uses the `SEARCH_PATH` of the version FROM. `v0.1.1-test.1` to the same code retagged `v0.1.1-test.9` passes,
  update and restore: 230 seen items, 270 rows.
- 2, fixed: `look()` reads the workspaces and roles of `/me`. A migration that deletes Duda's membership fails: "duda lost 1 of 1
  workspaces". Nina and Sara have no workspace in the seed, so they can only gain one, which fails too.
- 3, fixed: `update-fill.mjs` puts a made-up row in each table that the seed leaves empty. All 65 tables of v0.1.0 have rows (187
  compared); deleting `quick_replies` fails. A table that no row fits is named in the summary of the run.
- 4, fixed.
- Notes taken: after the restore only the waiting call is ignored; the guide speaks of copies with no published images.
