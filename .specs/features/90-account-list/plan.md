# 90-account-list

Settings › Platform › Accounts lists every account of the installation in pages, and each one opens its details.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with conditions, all written below:
the permission shown is the effective one; a master's agency shows how many companies, not their names; what each number counts.

**Break the plan:** 2 high, 4 medium, 2 low, all taken: the list has its own route, so the previous web keeps working during a deploy;
the two browser tests that use the old form are named; an index for conversations; the pause of the migration is stated; on a phone the
panel closes before the link shows; count, clamp, then select; the search folds as contacts do; unused texts go.

**Side effects check:** Access, Migration, Screen (used at both sizes in the browser tests), Copy, Docs - none open. Contact data: nothing new is
stored. Deploy is checked after the merge.

**Review:** approved with fixes - medium 2, low 3; all fixed; `review.md`.

**Docs check:** user guide (Settings), `packages/db/AGENTS.md`, `.specs/STATE.md` updated; self-hosting guide, architecture, the `AGENTS.md`
of api, web and e2e, and README stay true.

## Problem

Renato, 2026-12-23 (translated): "On the accounts page, bring a paginated list of accounts, to reach the details of each one from there.
List permissions, access to agencies and companies, and common statistics." Today the tab is a form that needs the exact e-mail and
shows one line of roles by agency, with no company named. Who does not know the e-mail finds nobody.

Built on top of PR 104, which rearranges the same files.

## Must never

| Must never                                                         | Mechanism                                                                                                    | Criterion |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | --------- |
| Somebody who is not the super-admin reads an account               | both routes inside `superAdmin(...)`, checked per request; a company's domain has no instance power (AD-100) | 7         |
| The list gives the super-admin access to an agency they are not in | read only names, roles and counts; no link into a company, no message or contact read out; no new permission | 5, 7      |
| A secret leaves the api                                            | the functions pick columns; no `password_hash`, no token                                                     | 7         |
| Paging skips or repeats somebody                                   | order by folded name, then id; count, then the page, in one transaction                                      | 1         |

## Criteria

1. WHEN the super-admin opens the tab THEN it SHALL list the accounts by name, 25 a page, each with name, e-mail and its highest
   effective permission (Super-admin, Agency master, Company admin, Attendant, No access: only active agencies and companies count, as in
   `user_access()`), with "1-25 of N" and Previous / Next when there is
   more than one page
2. WHEN they type in the search THEN the list SHALL show, from its first page, the accounts whose name (without regard to case or
   accents) or e-mail contains the text, taking `%` and `_` literally; an empty result says so
3. WHEN a page past the end is asked for THEN the api SHALL answer the last page that exists
4. WHEN a row is opened THEN a side panel SHALL show the e-mail, whether the account is super-admin, and for each agency its role there:
   a master has how many active companies it holds (once, even when also a member of one), others each company with the role in it; a
   blocked agency and an archived company are listed and say so
5. The panel SHALL show statistics: account created on, last sign-in ("Never" without one), sessions not expired, conversations they own that are
   not resolved, and messages they sent in the last 30 days (`direction = 'out'`, authored by them, not failed). Counts only, over every agency
6. The panel SHALL keep "Generate new password link", the panel closes and the link shows once at the top
7. Both routes SHALL answer 401 without a session, 403 to anybody but the super-admin, 404 for an unknown account, 400 for a bad query
8. A failed list or panel SHALL say so with "Try again"; a late answer of an earlier search or account is dropped; the search box never
   loses the cursor

## Shape

1. `packages/db/src/account-list.ts` (new; `accounts.ts` is long already): `listAccounts(tx, { q, page })` ->
   `{ items: [{ id, name, email, permission }], total, page, pageSize }`; `getAccount(tx, id)` -> the details. Owner connection.
2. `GET /admin/accounts?q=&page=` and `GET /admin/accounts/:id` (new). `GET /admin/users?email=` stays for one version: the api
   deploys before the web (AD-030). Removing it is a note for the version after.
3. `apps/web/app/settings/platform.tsx`: search, `Rows`, `Pager`, `SidePanel`. Texts and rules in `apps/web/lib/accounts.ts`.
4. "Last sign-in" is the newer of the last `user.login` audit row and the newest session: signing out deletes the session, and
   accepting an invitation writes no `user.login`.
5. Migration 0069, indexes only: `messages_author_idx (author_user_id, created_at)` and `conversations_owner_idx (owner_user_id)`, both
   partial on not null, and `audit_log_actor_idx (actor_user_id, created_at)`, so opening a panel does not read whole tables. Migrations
   run in a transaction, so writes to `messages` wait while its index builds: count its rows in production before the version tag.
6. Browser tests that use the old form: `team.spec.ts` (search by e-mail, roles in words) and `english.spec.ts` (waits for "Search").

## Out of scope

- Changing roles, blocking or deleting an account from here; filters by agency or permission; export
- `last_seen_at` of sessions is written only at sign-in, so there is no "last active"
- The address keeps the tab, not the page or the open account (as People does)

## Side effects

| Item                                                            | Applies? | Where                                                                  |
| --------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| Access                                                          | yes      | criterion 7                                                            |
| Migration                                                       | yes      | indexes only; a short pause of message writes                          |
| Screen                                                          | yes      | both sizes, empty, loading and error states (8)                        |
| Copy                                                            | yes      | both catalogs                                                          |
| Logs                                                            | yes      | none added; the api's request log is off, so the search is not written |
| Docs                                                            | yes      | user guide, `AGENTS.md` of db                                          |
| Decisions                                                       | no       | no choice that a later feature must follow                             |
| Tenant, audit, queue, realtime, env, dependency, WhatsApp, paid | no       | read only, no new table or service                                     |
