# 124-departments

An inbox queue (58-inbox-queues) is called a department: on the screens, in the code, the api, the docs and the tests.

**Approved:** 2026-12-24 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken: the texts of decision 2, the list of kept names in the AD and in S7, docs inside `names:check`.
**Break the plan:** 4 high, 4 medium, 4 low (fresh agent), all taken; the claim about the round-robin on a view held.
**Review:** `review.md` (1 medium, 5 low, screens: pass), fixed.

## Request

Renato, 2026-12-24: "Rename the concept of queues to departments, including in the code, in docs/ and in the .md files" (translated).
The coordinator adds: only the queues that hold conversations, never the job queues (BullMQ) or "waiting to sync"; v0.1.0 keeps working
during an update and after going back; flows saved with a queue step keep working; other threads change the same screens now, so the
rename is applied to the whole code only after they are on `main`.

## The word

`department` in code and English texts, `setor` in Portuguese. "Sector" in English is an industry, and the user guide already explains a
queue as "by department". One word, never both.

## What was measured, on `main` at 3f4e3ae

266 files name a queue; most of the 2,900 mentions are job queues, which stay. The concept is in: `packages/db/src/queues.ts`,
`queue-bot.ts` and their callers, `schema.ts` (2 tables, 8 columns), `packages/bot-engine` (step `queue`, `queueId`, run state),
`apps/api` (`/queues`, `queue` in the inbox filter, `POST /conversations/:id/queue`, `PATCH /numbers/:id`), about 60 texts in each
catalog, two e2e specs, the user guide, the architecture and `AGENTS.md` files.

## Decisions to approve

1. **Names at rest stay until the version that ends v0.1.0's support (S7 of 118).** The tables `queues` and `queue_members`, the columns
   `queue_*`, `bot_runs.trigger = 'queue'`, the step `queue`/`queueId` inside a saved flow, the same in a run's state, the events of
   messages and the actions of the log keep their stored names. The code never says them outside one place. Why: v0.1.0 reads and
   writes these while an update runs and after going back. Its round-robin does `group by q.id` and reads the other columns of `queues`,
   which Postgres refuses on a view, so the compat views of 118 cannot stand in for this table. A renamed table would need a second real
   table kept equal by triggers in both directions, on the path that hands out conversations, only for a name nobody sees. It is the
   road tool ids took (AD-115). S7 renames all of it in one migration, with nothing to be compatible with.
2. **"Return to the queue"** and "went back to the queue" are about waiting for a person, with or without a department: they name the view
   where the conversation lands, `Aguardando` (Waiting), for example `Devolver para Aguardando`. The same in the texts of leaving a team.
3. **No migration in this feature.**

## Must never

| Must never                                                    | Mechanism                                                              | Criterion |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| A saved flow, or a run in progress, loses its department      | one mapping on read and on write, in the column types                  | 3, 4      |
| v0.1.0 finds a flow, run, message or trigger it does not know | what is written keeps the stored names; a test against its own schemas | 4         |
| An old page left open breaks                                  | `apps/api/src/legacy-names.ts` takes and gives the old names           | 6         |
| A job queue changes its name in Redis (jobs would be lost)    | names of BullMQ queues are untouched; a test lists them                | 7         |

## Shape

- **One map:** `packages/bot-engine/src/legacy-departments.ts` has the only pure functions, both ways, taking either name on read:
  - a flow: step `type`, `queueId` of the step and of an AI step
  - a run's state: `queueId`, `queueBot`, `droppedQueueId`, `pending.next.*` of the same, and `pending.events[]`
  - a message's event: `event: 'queue'`, `queueName`, `queueGone`, `queueBotLimit`
  - a log row: actions `queue.*` and `number.queue`, `targetType: 'queue'`, `detail.queueName`; the problem code `missing_queue`
- **At rest:** the column types in `packages/db/src/schema.ts` use it for `bot_agents.flow`, `bot_runs.state`, `bot_runs.trigger`,
  `messages.payload`, `bot_builder_applies.items`, `audit_log.action`, `target_type` and `detail`, and do their own JSON encoding.
  `departments = pgTable('queues', ...)` with columns such as `departmentId: uuid('queue_id')`. A column type does not see raw SQL: raw reads
  and writes of these columns never name a department (true today), and a comment in the file says so. Raw SQL on columns goes through
  the schema.
- **Bot engine:** the step is `{type: 'department', departmentId, text}`; an AI step has `departmentId`; the state has `departmentId` and
  `departmentBot`. `flowSchema` also takes the old names.
- **api:** `/departments`, `/departments/assignees`, `POST /conversations/:id/department`, `?department=` in the inbox. In
  `legacy-names.ts`: the old addresses and `?queue=` (its early return for addresses without the old company name goes), and for old pages
  explicit converters for a flow, an event, a log row, a problem code and the `state.run` of a simulation, because `flow` is skipped
  there and only keys of the first level are renamed. The header becomes `3`: a page that sends `2` gets only the names of this change,
  one that sends nothing gets both. `queue_unavailable` is about a job queue and stays; `invalid_queue` changes.
- **Web:** files, catalog keys and addresses (the old tab id redirects). It reads flows, events and problem codes in both names,
  because the proxy of v0.1.0 drops the header; a builder draft kept in `sessionStorage` and a turn kept in Redis are normalised when read.
- **What the model reads** (builder prompt): `setor`, `departmentId`, alias `D1` if free.
- **The guard:** `pnpm names:check`, which reads `docs/` too, also refuses `inbox queue`, `queueId`, `queue_members` and the like outside the legacy files, the
  migrations, `.specs/` and the changelog. Job queues are allowed by a list of files and names.

## Criteria

1. WHEN any screen, dialog, toast, activity row or tour step names the concept THEN it SHALL say `setor` or department, in both languages,
   with the right gender in Portuguese (masculine)
2. WHEN `pnpm names:check` runs THEN the old name of the concept SHALL not be found outside the places above
3. WHEN a flow saved before with a queue step, or an AI step with `queueId`, is opened, tested, saved or run THEN it SHALL work and show
   its department
4. WHEN a flow, a run (with a pending goodbye too), a message event, a trigger or a log row is written THEN the raw row SHALL pass a frozen
   copy of v0.1.0's flow schema, state keys, event names and trigger check
5. WHEN a draft, a turn or an open tab from before the change is used after it THEN it SHALL work
6. WHEN a page of v0.1.0 lists, creates, changes, deletes or filters by a queue, moves a conversation, saves or simulates a flow THEN it SHALL work
7. WHILE an update runs THE jobs of either version SHALL be done by the other
8. WHEN an old link of the panel with the old names is opened THEN it SHALL reach the same place
9. WHEN docs, `AGENTS.md` and the guide are read THEN the concept SHALL be a department, and job queues SHALL still be queues

## Slices

1. **S1, prepare (no effect on others):** this plan, and `scripts/rename/departments.mjs`, a script that renames identifiers, files, keys
   and texts from a written list, so it can run again on any later `main`. Tried on a throwaway branch until typecheck and tests pass.
2. **S2, apply:** wait for the coordinator's go, run the script on the newest `main`, add the hand-written parts (legacy file, api, texts),
   delete the script. One pull request, merged the same hour.

## Side effects

| Item             | Applies? | Where                                                               |
| ---------------- | -------- | ------------------------------------------------------------------- |
| Audit sentence   | yes      | code says `department.*`, stored as before; both read               |
| Tenant isolation | no       | no table changes                                                    |
| Access           | yes      | the same rules on the new addresses; api tests move along           |
| Error texts      | yes      | codes with the old name, both catalogs, old pages get the old codes |
| Queue or job     | yes      | 7                                                                   |
| Realtime         | no       | no event names a queue                                              |
| Migration        | no       | decision 3; S7 gets the list                                        |
| Screen, copy     | yes      | 1; visual review                                                    |
| Contact data     | no       | nothing new stored                                                  |
| Docs, decisions  | yes      | 9; a new AD                                                         |

## Out of scope

Renaming what is stored (S7 of 118, which gets the list of decision 1 and needs Renato's own go), changing how departments work, the names of job queues.
