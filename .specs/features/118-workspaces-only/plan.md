# 118-workspaces-only

Two levels are left, the platform (super-admin) and the workspace. The level above workspaces goes away, and company is called
workspace everywhere: code, database, api, commands, docs and tests.

**Approved**: 2026-12-23 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes A to H,
all taken: what admins may do, password links, connections in Personal, limits, archived workspaces, invitations, the log of a
super-admin who adds themselves, the gate of S5. The approval read the plan before the fixes of the review, which change none of the
decisions.
**Break the plan:** 4 high, 7 medium, 3 low (fresh agent), all taken. The fixes for new workspaces, masters, the log and the locks
were tried on the rehearsal; the ones for a first install, connections, live pages, logos and indexes are criteria to build.
**Build started:** 2026-12-23 on `main` at bb1398d6 (features 112 to 117 and migration 0079 in). What they brought that uses the old names
and moves with the rest: `service-border.ts`, `trace.ts`, `reply-check.ts`, `ai_agents.check_replies` and the source `check` of
`ai_usage`. None adds a table or a level, so the shape below stands. Other threads merge between stages; the rename (S5) runs alone.
**Progress:** S0 on `main` (pull request 184). S1 went in two: hidden items (186), then connections (187). S2 went in two: brand and
domains (188), then limits (189); the modes moved to S3, which removed the organizations from the access and the screens (190). S4 took them out of the code (191). S5 is the rename (192). S6 closes it. See the notes at
the end.

## Request

Renato, 2026-12-23: approved the two levels, the table of where each resource lives and two steps ("perfect, go ahead", translated).
Step 1 (names on the screen, two modes for new installs) is in v0.1.0. This is step 2, for the version after it. Earlier the same day he
asked for the complete change of names, not only of the screens.

## Problem

A person who installs their own copy meets a level that only made sense when one installation served many agencies. The code carries it
in 358 files, and the names on the screen are not the ones in the addresses, the commands and the database.

## What was measured

| Fact                                                          | Number                                        |
| ------------------------------------------------------------- | --------------------------------------------- |
| Files with either name, without migrations and `.specs/`      | 582 (10,935 lines)                            |
| Tables with `agency_id` / `company_id`                        | 57 / 54 of 65                                 |
| Foreign keys and indexes that carry `agency_id`               | 96 and 26                                     |
| Database functions that name either                           | 29 of 36; their bodies do not follow a rename |
| Environment variables with either name                        | none                                          |
| Store contract, webhook addresses and bodies with either name | none                                          |

## Rehearsal, done on 2026-12-23

On copies of the v0.1.0 database, Postgres 17. Scripts: project folder `workspaces/ensaio/`; stage S0 brings them into the repository.

1. **The rename does not stop v0.1.0.** Tables and columns were renamed in `public`, and views with the old names were put in a schema
   named after each database role, which Postgres reads first. The whole test suites of v0.1.0 (db, api, worker, gateway, 2,214 tests)
   ran on it. After the fixes below every test passed in some run, but 4 that change or list the schema itself: `revoke` on a view, and
   three that read the catalog. No single run had all the fixes: S5 repeats it whole before it merges.
2. **It is quick:** the rename takes 0.3 s and rewrites no row.
3. **What the views could not do, and the fix:** queries that group by a primary key (`queues`, `tag_suggestions`: keep both columns,
   filled by a trigger), `messages.xmin` (the view shows it), functions that take a row of `contacts` (a second version).
4. **A process connected before, during and after** kept working. While a migration ran, up to 6 of about 1,400 rounds of ordinary
   work failed once, by deadlock or by a query that was already waiting. Queued work tries again.
5. **WhatsApp keys:** a lost write there could break a session. With `wa_auth_keys` locked first, the key store of v0.1.0 made 2,578
   writes and reads through six rounds of both migrations: none failed, none read back wrong.
6. **Data:** 5 organizations (one blocked, one empty), 7 workspaces (one archived), 10 people, 4 of them in more than one organization.
   Nobody gained a workspace and nobody lost one.
7. **Both migrations in one transaction**, as a real update runs them, with the key store of v0.1.0 working: 1,899 rounds, none failed.
8. **After the review:** a workspace made by the new version opens to no old master; one made by v0.1.0 opens to the masters of its
   organization; a master removed by v0.1.0 loses the workspaces they had as master; the log refuses changes even with the grant.
9. **Isolation:** the new rule by workspace and the old rule live side by side; each code sees only its own scope, also on inserts.

## Must never

| Must never                                                  | Mechanism                                                                                                                           | Criterion |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Somebody sees a workspace they did not see before           | masters become admins of the workspaces of their own organization only; new workspaces sit in a hidden organization with no masters | 1, 2, 22  |
| Data of a workspace reaches another                         | forced row level security by workspace on every table; `findRlsGaps` empty                                                          | 3         |
| A row, a file or a WhatsApp session is lost in the update   | no row is deleted; files keep their keys; `wa_auth_keys` is locked first                                                            | 4, 5, 20  |
| An AI key reaches a workspace that did not use it           | a list of allowed workspaces, filled from what was in use, checked before each call                                                 | 6, 7      |
| A domain opens the wrong workspace, or stops by itself      | moved only when one workspace is active and has none; else it opens as before for its people until somebody picks                   | 9, 10     |
| The version before stops while the update runs, or after it | compat views, both names in queues, filled `agency_id`; the suites of v0.1.0 run on the new database                                | 20 to 23  |

## Shape

### Where things live after it

| Today                                      | After                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `agencies`, `agency_members`, role master  | nothing; read only by v0.1.0 until the version after                                              |
| `companies`, `company_members`             | `workspaces` (with `limits`), `workspace_members` (admin, agent)                                  |
| `ai_connections` of an agency              | of the platform, managed by the super-admin; `workspace_ai_connections` says who may use each     |
| `agency_ai_hidden`                         | `workspace_ai_hidden`                                                                             |
| brand and domain of an agency              | `instance_settings.branding` is the default brand; a domain is always of one workspace            |
| `user_sessions.active_agency_id`           | nothing: a person sees every workspace they are in, and picks among them where a screen needs one |
| modes `individual`, `business`, `agencies` | `personal`, `workspaces`; the stored ids stay the old ones until the version after                |
| `TenantContext {agencyId, companyIds}`     | `{workspaceIds}`; no `*`: the super-admin's own work goes through `withSystem`                    |

### Decisions, by the product owner

1. **The admins of a workspace manage its other admins too**, former masters included, never leaving it without one. Today only a master or
   the super-admin does. They invite by e-mail and never search the accounts of the platform. Every change is in the log, and the
   super-admin can put an admin back.
2. **The super-admin does not read conversations** of a workspace they are not in, as today. They create, archive, limit and name its
   admins; adding themselves is a row in that workspace's log.
3. **AI connections:** only the super-admin creates, edits and allows. The migration follows what was in use, in Personal too. In Personal
   a connection created later is allowed at once; changing the mode allows nothing. A new workspace is created with the
   connections the super-admin picks; one with none says to ask who runs the platform.
4. **Hidden AI items:** copied to each workspace, and its admins change them.
5. **Limits of numbers and people:** each workspace gets the limits its organization had, and a person in several counts in each. The total
   may grow; nothing in use is blocked. The limit of workspaces ends, because only the super-admin creates them.
6. **Brand:** with one organization, its brand is the default of the platform. With several, there is no default and each workspace gets
   its own copy, under what it already had, so no name of one shows to another.
7. **Blocked organization:** its workspaces are archived, with the reason in the log. Only the super-admin archives and brings back.
8. **Pending invitations to be a master** end, with a page that says so and what to ask for.
9. **Password links for other people:** only the super-admin. An admin of a workspace could otherwise take an account that opens others.

### The database, for one version

- **Locks:** the migrator itself locks every table before the first pending migration, `wa_auth_keys` first, `lock_timeout` 10 s, and
  the api tries three times. The order cannot live in one migration: v0.1.0 has others pending, and all run in one transaction.
- **First install:** the migration creates the role `superbaileys_app` without login if it is not there; `ensureAppRole` comes later.
- **Old names:** schemas `superbaileys_app` and the owner's name hold views (`security_invoker`) and the functions v0.1.0 calls. The
  code of this version sets `search_path=public` on every connection, also the one that migrates.
- **`agency_id`** stays in the tables, filled by a trigger, and the old policies stay beside the new ones: v0.1.0 needs both. A
  workspace made by this version goes to a hidden organization with no masters, which the migration creates in every installation.
- **What v0.1.0 writes is taken in by triggers as it writes**, never by a job at boot, so a restart changes nothing: its new workspace
  gives its masters their place, a new or removed master gains or loses the workspaces (`from_master` marks them), and an agent it
  saves has its connection allowed. An admin who leaves in this version loses the old master row too.
- **Connections:** the keys `(connection_id, agency_id)` of `ai_agents`, `ai_transcription` and `ai_usage` become `(connection_id)`.
- **Log and settings:** a trigger refuses changes by the runtime role on `audit_log`, `erasures`, `ai_settings`, `instance_settings`
  and the global AI tables: v0.1.0 grants everything at boot, and its `REVOKE` reaches only the views.
- **Indexes** that begin with `agency_id` (the inbox list, the log, invitations) get one that begins with the workspace, timed on a
  copy with a million messages, because it runs under the lock.
- **Shared logos:** the first boot copies the file for each owner, so that v0.1.0 cannot delete one that others use.
- **Waiting domains:** picking a workspace, or letting go, clears the organization's domain in the same transaction, before the write.
- `drizzle-kit generate` asks questions about renames: the migration is written by hand and its snapshot comes from a clean generate.

### The names outside, for one version

One file per side, `legacy-names.ts`, deleted in the version after:

- **Queues and realtime:** what is read takes both names; what is written carries both, with the old `agencyId` from a map the api and
  the worker load at boot. Needed because the api of the new version works for minutes with the old worker and gateway.
- **api:** a request without the header `x-sb-names: 2` is of an old page still open. Old addresses and `companyId` in the query work for
  every request, as nothing new uses them, so the live stream, images and downloads, which cannot send a header, need nothing. Bodies are
  read in the old names, and answers carry the old names beside the new ones: a page of this version whose header an old web container
  drops still reads them. The live stream always carries both. Never for `/hooks` or the store's addresses.
- **Panel addresses:** `/settings/agency` and `?company=` go to the new ones.
- **Commands:** `company add|erase`, `--company` keep working and say the new name; `--agency` is ignored with a notice. `agency add`
  and `master add` stop with what to use instead.
- **Texts to customers and to the model** keep `empresa`: there it is the real business.

## What breaks for who installed v0.1.0

Goes to `CHANGELOG.md` and the guide of the version.

| What                                                                                                                                                          | What to do                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A master who is not super-admin no longer creates, archives or brings back workspaces, manages AI connections, sets the default brand or makes password links | the super-admin does it, or makes them super-admin                  |
| An admin of a workspace can change and remove its other admins, former masters too                                                                            | the super-admin can put an admin back                               |
| Limits count in each workspace, and the total may grow                                                                                                        | lower them in Settings, Workspaces                                  |
| Invitations to be a master that were not used stop working                                                                                                    | invite the person to the workspace                                  |
| A domain of an organization with several workspaces                                                                                                           | pick its workspace in Settings; until then it opens as before       |
| Who is signed in on a domain of an organization                                                                                                               | signs in once more                                                  |
| Scripts with `agency add`, `master add`                                                                                                                       | `workspace add`, `member add --role admin`                          |
| Own SQL, reports or backups by table name                                                                                                                     | new names; the owner's old names work for one version               |
| Log filters by `agencyId`, `companyId`                                                                                                                        | `workspaceId`                                                       |
| Going back to v0.1.0                                                                                                                                          | see below: Coolify's Rollback, or the backup from before the update |

Nothing changes in the environment variables, images, compose files, webhook addresses, the store contract or a backup of v0.1.0, which
is restored and migrates at boot.

## Going back

1. **During the update:** the migrations run in one transaction. A failure leaves v0.1.0 as it was, still serving.
2. **After it, on Coolify:** Rollback of the four apps, api first. Nothing is undone in the database. In v0.1.0 an agent on a connection of
   another former organization then stops answering. Checked by criterion 22.
3. **After it, on an own server:** the backup the guide asks for before each update, as today: `superbaileys.sh` refuses an older
   version. What came in after the backup is lost.
4. **What v0.1.0 changes in the brand of an organization** after the update is not taken in when this version comes back: the brand is set
   again in it. A domain registration v0.1.0 starts for an organization is not carried on either, and lets its host go after 7 days.
5. **The activity log** in v0.1.0 shows the code of what this version did to a workspace (`workspace.renamed`) and not a sentence.
6. **Files stored after the update** are under a path v0.1.0 does not know. It shows them, but its `company erase` leaves them in the
   storage: erase a workspace after updating again.
7. **From the version after:** the old names are gone, so only a backup from before it goes back. Its notes say so first.

## Criteria

1. WHEN the migration runs THEN every master SHALL be an admin of each workspace of their organization, archived ones too, and nobody
   SHALL have a workspace they did not have
2. WHEN a person is in workspaces of two former organizations THEN they SHALL see both together, with the role they had in each
3. WHILE a request has a scope of workspaces THE database SHALL show and take only rows of them; with no scope, none
4. WHEN the migration runs THEN the count of rows of each table SHALL be equal before and after, but for the rows it says it adds
5. WHEN a file stored before is opened, replaced or erased with its workspace THEN it SHALL work from its old key, and a logo that several
   workspaces share SHALL be deleted only with the last one
6. WHEN the migration runs THEN a connection SHALL be allowed for the workspaces whose agents or transcription use it, and no other
7. WHEN an agent, the builder, a test or a transcription uses a connection that is not allowed THEN it SHALL be refused before any call;
   one in use SHALL not be taken away (409 `connection_in_use`)
8. WHEN two connections have the same name THEN each SHALL get the name of its organization after it
9. WHEN an organization has a domain and one active workspace without a domain THEN the workspace SHALL have it, live, with no new check
10. WHEN it has several, none or one with its own THEN the domain SHALL go on opening for the people of the active ones only, with its
    brand, and the super-admin SHALL see a notice in Settings; picking one or letting it go SHALL work and last after a restart. With no
    active workspace it SHALL not open until one is back
11. WHEN a workspace has no brand of its own THEN the default of the platform SHALL show; no brand of one former organization SHALL
    show to people of another
12. WHEN a workspace is at its limit THEN the next number or person SHALL be refused; what exists over it SHALL stay
13. WHEN an admin of a workspace adds, changes or removes another admin of it THEN it SHALL work, but for the last one (409 `last_admin`)
14. WHEN a super-admin who is not in a workspace opens its conversations, contacts or sales THEN the answer SHALL be 404
15. WHEN the mode is read THEN it SHALL be `personal` or `workspaces`; an installation with several organizations is `workspaces`
16. WHEN Settings opens THEN it SHALL show Workspaces, AI connections and the default brand to the super-admin, and no organization anywhere
17. WHEN the activity log opens THEN a workspace SHALL show its rows, the platform all, and old rows of organizations SHALL still read well
18. WHEN `pnpm names:check` runs THEN `agency` and `company` SHALL not be in code, addresses, commands, docs or tests, but in the
    migrations, `.specs/`, the changelog, the files `legacy-names` and where it is a real business
19. WHEN the old commands and addresses are used THEN they SHALL do what the section above says
20. WHILE the update runs THE gateway of v0.1.0 SHALL lose no write of a WhatsApp key, and what a queue holds SHALL be done once
21. WHEN the suites of v0.1.0 run on the new database THEN they SHALL pass, but for a written list of tests about the schema itself
22. WHEN v0.1.0 starts on the new database, adds and removes masters, workspaces and agents, and the new version starts again THEN both
    SHALL work, what v0.1.0 made SHALL be there, nobody SHALL have a workspace that neither version gave them, and a second boot SHALL
    change nothing
23. WHEN jobs written by v0.1.0 are read by this version, or the other way round THEN each SHALL be done, for every queue of
    `docs/architecture.md`

24. WHEN the version starts on an empty server THEN it SHALL boot, `/setup` SHALL finish, and the first workspace SHALL work, in both modes
25. WHEN a workspace of one former organization is allowed a connection of another THEN its agents and transcription SHALL use it
26. AFTER v0.1.0 ran on the new database THE runtime role SHALL still not change or delete the log, erasures or settings of the platform
27. WHEN somebody who is not super-admin archives, brings back or creates a workspace, or makes a password link for another person THEN the
    answer SHALL be 403; an archived workspace SHALL run no number
28. WHEN a super-admin adds themselves to a workspace THEN its log SHALL say so

## One-way doors

1. Masters become admins, and the default brand and connections go to the platform. Going back to v0.1.0 is possible, back to several
   independent groups in one installation is not.
2. The rename is undone only by another migration. The compat schemas make that unnecessary for one version.
3. The version after drops `agencies`, `agency_members`, `agency_ai_hidden`, `agency_id` and the old names. Needs its own go from Renato.

## Out of scope

- Moving a workspace to another installation
- Changing keys of files in storage: they keep the old ids in the path and nobody sees them
- Rewriting the past in `.specs/` and in the changelog

## Slices

Each is one pull request and leaves `main` working on dev. No version tag from the merge of S1 until S6: a version in between would have
half of the move. A fix for v0.1.0 meanwhile comes from a `hotfix/` branch of its tag.

1. **S0, safety net:** `search_path`, the order of locks, `pnpm compat:check` (suites of v0.1.0 on the current migrations, on
   each slice and before the tag, not on each merge), the seed of the rehearsal (20, 21)
2. **S1, AI:** connections and hidden items (6, 7, 8, 25)
3. **S2, brand, domain, limits** (9, 10, 11, 12)
4. **S3, access:** masters, sessions, policies by workspace, the screens of organizations go away
   (1, 2, 3, 4, 5, 13, 14, 15, 16, 17, 24, 27, 28), and the two modes
5. **S4, both names are read:** queues, realtime, api; nothing writes the new ones yet (19 in part, 23)
6. **S5, the rename:** one script changes code, tests, catalogs' keys and addresses, one migration the database. Merges only after one whole
   `compat:check` with the exceptions written down (18, 19, 21, 22, 26)
7. **S6, docs:** guides, architecture, `AGENTS.md` files, changelog, screens checked by a fresh agent at both sizes (18)
8. **S7, the version after:** drop what is old, move the ids of modes, the actions of the log and the tool ids (door 3)

The idea `tool-ids-at-rest` fits S7: the same tables, the same migration and the same moment, because v0.1.0 looks for tools by their old
ids. It still needs Renato's yes, and S7 works without it.

S7 also renames the inbox queues at rest to departments, all in the list of AD-145, and deletes `legacy-departments.ts`.

## Side effects

| Item              | Applies? | Where                                                                                     |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| Audit sentence    | yes      | new `workspace.*`, `connection.allowed`; the old actions keep their sentences (17)        |
| Tenant isolation  | yes      | 3; `findRlsGaps` looks for `workspace_id`                                                 |
| Access            | yes      | 1, 2, 13, 14                                                                              |
| Error texts       | yes      | codes with the old names, both catalogs                                                   |
| Queue or job      | yes      | S4, 23                                                                                    |
| Realtime          | yes      | S4                                                                                        |
| Env var           | no       | none has either name                                                                      |
| Migration         | yes      | S1 to S5; 4, 20, 21, 22                                                                   |
| Screen or control | yes      | Settings, people, AI connections, the pick of a domain; visual check by a fresh agent     |
| Copy              | yes      | both catalogs                                                                             |
| WhatsApp          | yes      | 20; Renato's real-phone check of sending and receiving in dev before the tag              |
| Contact data      | yes      | erasure by workspace, old file keys (5)                                                   |
| Logs              | yes      | names of the ids only                                                                     |
| Deploy            | yes      | api first, as today; the way back tried in dev                                            |
| Docs              | yes      | S6                                                                                        |
| Decisions         | yes      | one new AD that replaces the agency parts of AD-003, 018, 024, 026, 034, 067, 100 and 111 |

## S0, what was built

- Every connection of `createDb`, `runMigrations` and `ensureAppRole` starts with `search_path=public`.
- `runMigrations` puts one statement ahead of the first pending migration, in its transaction: `wa_auth_keys` first, then every other
  table, at most 10 s of waiting for each, three tries with 2 s between them. Nothing pending, nothing locked.
- `pnpm compat:check`: a worktree of v0.1.0 with this branch's migrations, its four suites at once (2 min 30 s), its failures compared
  with `scripts/compat/v0.1.0-exceptions.txt`. On migrations 0000 to 0079: 2,214 tests, none failed.
- **Review** (fresh agent): 1 high, 3 medium, 5 low. Taken: the pooler and the backup in the guide, empty runs and busy Redis ports fail the
  check, the check uses this branch's grants, a pause between tries, the pin tested in the migrator. Not taken: a test of the three
  tries, which would wait 10 s in each run; tried by hand (a table held 12 s, the boot went on).
- The seed of the rehearsal comes in with S1, whose migration is the first to use it.

## S1, hidden AI items, what was built

- `workspace_ai_hidden` (migration 0080), changed by the admins of each workspace at `/companies/:id/ai-hidden`. Its policy goes through
  `companies`: a master's scope is `*`, and `app_company_visible` alone would show other organizations.
- Triggers bring over what v0.1.0 changes in `agency_ai_hidden`, give a new workspace what its organization hid, and forget a global item
  that is deleted. A save in v0.1.0 writes the whole list, so it hides again what a workspace had shown: only after going back.
- The global skills and MCP servers of a workspace are rows with one switch, as the default tools.
- **Review** (fresh agent): 3 medium, 3 low, all taken but the one above. **Visual review:** three rounds, the last with the three passing.
- `pnpm compat:check`: 2,214 tests, one failure, expected: the exact list of tables.

## S1, AI connections, what was built

- `workspace_ai_connections` (migration 0081): who may use each connection. Filled from the agents and the transcription; a deferred
  foreign key keeps both inside the list. The runtime role reads it and locks its rows; only the owner connection writes.
- `ai_connections.agency_id` stays for v0.1.0 alone and may be null. What v0.1.0 saves on a connection is allowed by a trigger, which
  knows it by its `search_path` (AD-138).
- Settings › Platform › AI connections, for the super-admin, in place of the tab of Bots; `/admin/ai/connections` and `/admin/ai/usage`.
  `/ai-connections` only lists what a workspace may choose. The limit of 20 for each organization is now 100 for the platform.
- Left for S3, with the creation of workspaces by the super-admin: picking the connections of a new workspace.
- **Review** (fresh agent): 2 high, 3 medium, 3 low, all taken but the last, which is the line above: equal names broke the migration,
  Personal had no way to allow an older connection, a deadlock between taking away and deleting, archived holders unexplained.
  **Visual review:** two rounds. `pnpm compat:check`: 2,214 tests, the one expected failure.

## S2, brand and domains, what was built

- `instance_settings.branding` (migration 0082) is the default brand, edited by the super-admin at Settings › Platform › Default brand.
  In Personal the brand went to the workspace, which shows it before the login too, and that tab does not exist.
- Domains only for workspaces. One that found no place stays in `agencies.domain` and opens as before: no `domain_choices` table, since
  v0.1.0 reads that column too. The super-admin settles it in a card above the tabs of Platform, with a dot on the menu.
- A registration of a host that is live elsewhere ends in the migration and when a domain is settled: it could never finish, and it
  refused the move, which stopped the update.
- `separateLogos`, at each boot of the api, gives each owner its own file; a logo whose file is gone leaves the brand, and the name shows.
- By hand (no `CUSTOM_DOMAIN_TARGET`), any super-admin who manages the workspace sets its domain, not only a master.
- **Review** (fresh agent): 1 high, 3 medium, 5 low. Not taken: what v0.1.0 writes later (see "Going back"); the second copy of a master's
  link on a waiting domain, a master's invitation there and the text for a blocked organization, which all end in S3; a file left over
  when two apis boot at once. **Visual review:** two rounds, then the refusal as a toast and the gap of the label, checked on new shots.
- Left for S3: the card of a domain with no active workspace gets a link to the list where one is unarchived.
- `pnpm compat:check`: 2,214 tests, the one expected failure. 19 file tests failed first because the local test storage was full of old
  buckets; they passed with it empty.

## S2, limits, what was built

- `companies.limits` (migration 0083), filled from each organization. A trigger does the same for a workspace made later, by v0.1.0 too.
  Personal, which shows no limits, gets none.
- Settings › Platform › Workspaces, for the super-admin: every workspace, what it uses and its limits. S3 brings creating and archiving here.
- The organization keeps only its limit of workspaces, until S3. Masters count in no workspace until S3 makes them admins.
- `lockAgency` takes `for no key update`: with `for update`, every row naming the organization, the log's too, waited for it, and a
  workspace locked first made a deadlock.
- In Personal the limits a workspace had wait, unused, since no screen shows them.
- **Review** (fresh agent): 1 high, 1 medium, 2 low, all taken but one: a workspace made later starts with the old limits of its
  organization, which ends in S3. **Visual review:** two rounds, the last with the three passing. `pnpm compat:check`: 2,214 tests, the one
  expected failure.

## S3, what was built

- Access by workspace alone (migration 0084): `withTenant` sets `app.workspace_ids`, and each table has a second policy that reads only it.
  The policies of v0.1.0 stay beside them, so each version sees only its own scope; there is no `*` any more.
- Masters became admins of every workspace of their organization, with what they were before in `company_members.before_master`: a trigger
  follows v0.1.0 when it adds or removes a master meanwhile. Workspaces of a blocked organization were archived, with a line in the log.
- Settings › Platform › Workspaces makes, renames, limits, archives and brings back a workspace, and shows, invites and removes its admins.
  Settings › Workspace has the name and the log of one. The Organization category, the pickers and the masters are gone; old addresses
  lead to the new place. An invitation to be a master answers that it ended.
- Modes are `personal` and `workspaces` in the api and on screen; the database keeps the old ids until S7.
- The inbox list with 300,000 conversations in 50 workspaces takes 51 ms for a person in two of them, by the new index on the workspace.
  v0.1.0 reads the table whole during its last minutes (515 ms), since an index can't serve its rule beside the new one.
- Left for S4: the page of v0.1.0 that is still open beside the new api. Left for S5: the triggers of criterion 26 and the ones that fill the
  old organization.
- Fresh code review: no leak and no blocker. Fixed: a role that v0.1.0 gives to a master is kept when it takes the master away; who this
  version removes is no master there any more, whatever the role; accepting and cancelling an invitation lock in one order; saving with no
  change writes no log; bringing back a workspace of a blocked organization is logged and follows the mode.
- Visual review: two rounds of a fresh agent on 108 screenshots; the second passed the three criteria.
- `pnpm compat:check`: 2,214 tests of v0.1.0, 15 fail and are written in the exceptions. All of them count people or admins of a company
  whose master is now an admin there too.

## S4, what was built

- The code has no organization: not in the schema, the scope, the jobs, the events, the storage keys or the api. What v0.1.0 still needs is
  in three files, which S7 deletes: `packages/db/src/legacy-organizations.ts` (the only reader of the old tables: blocked organizations,
  domains waiting for a workspace, old file keys), `packages/shared/src/legacy-names.ts` (jobs and events) and
  `apps/api/src/legacy-names.ts` (`/me`).
- Migration 0085: the trigger `a_legacy_organization` fills `agency_id` in every table that has it, as this version writes without it.
  Workspaces made since the update sit in an organization with a fixed id and no master, so going back to v0.1.0 opens them to nobody.
- v0.1.0 refuses a job or an event without `agencyId`, and one with a name it does not know. This version writes the old shape and reads both.
- New files are stored under `<kind>/<workspace>/`; the ones stored before keep their key. Erasing looks in both places.
- The schema of the code no longer declares the composite keys with the organization; the database keeps them. S7 writes the new ones.
- S5 must write the body of `legacy_organization()` again, for the renamed columns.

## S5, what was built

- Migration 0086 renames tables, columns, constraints, indexes, policies, triggers, types and functions, and rewrites the bodies of the
  functions. The old names live in two schemas called as the owner role and the runtime role, which v0.1.0's `search_path` reads first:
  views with `security_invoker` and one function for each old one. `queues` and `tag_suggestions` keep a `company_id` for v0.1.0's upserts.
- Triggers refuse changes of the runtime role to `audit_log`, `erasures` and the settings of the installation: v0.1.0's boot grants them
  again on the views (criterion 26).
- Jobs and events are written in v0.1.0's shape and read in both (`packages/shared/src/legacy-names.ts`). The entry of an MCP call keeps
  the name `dailyPerCompany`, since a run and a job of either version hold it.
- `apps/api/src/legacy-names.ts` for pages of v0.1.0, `apps/api/src/cli/legacy-names.ts` for commands, redirects in
  `apps/web/next.config.ts`, and `packages/db/src/legacy-names.ts`, which reads the old rows of the activity log in the new names.
- Rehearsed with v0.1.0's code reading, writing and keeping WhatsApp keys while the migrations ran: 360 ms, no operation failed, the
  slowest took 338 ms. v0.1.0 boots again on the new database, a second boot of this version changes nothing, and a dump restores.
- Kept: the contract with the store, webhook payloads, environment variables, cookies, storage keys, `empresa` in what customers and the
  model read, "company" in `docs/privacy*`, where it is the business that answers by law.

## S6, what was built

- AD-139 records the two levels and what they replace. The guides, `AGENTS.md` files and comments of the infra say workspace.
- `pnpm names:check` (`scripts/docs/names.ts`, part of `pnpm docs:check` and so of `pr-checks`) refuses the old names, with the written
  list of where they stay and why (criterion 18).
- Every settings screen and the main pages looked at by a fresh agent, 96 shots, desktop and phone, light and dark: clear, easy and
  organized, and no old name. Left, all minor: "Workspace" said four times on its own page, "Workspace admin" in Accounts without
  saying of which, the button of a tab that falls to its own line with seven tabs.
