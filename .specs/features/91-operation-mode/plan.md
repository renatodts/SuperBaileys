# 91-operation-mode

The installation works in one of three modes (individual, business, agencies), chosen on `/setup` and changed later in Settings;
smaller modes do not show what exists only for several agencies or several companies.

**Approved**: 2026-12-23 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all
taken: a non-master super-admin keeps the domain and the master link, Details in individual, the rename of both, the words of Brand and
domain, the labels of the modes.

**Break the plan:** 4 high, 5 medium, all taken: `/setup` checks the fit; company admins keep their form; unblocking counts companies;
exactly one active, not "at most"; an exclusive lock for agencies and one lock order; limits, unfinished domains and People covered.

**Side effects check:** every row below done; unit and API tests, and `e2e/tests/operation-mode.spec.ts` at both sizes.
**Docs check:** user guide, self-hosting guide, architecture, decisions index, STATE, ui-guidelines and the `AGENTS.md` of db, web and e2e; README needed no change.
**Review:** approved with fixes by a fresh reviewer (`review.md`): no high finding, two medium, eight low.
**Fix pass:** done, all but finding 8, accepted there.

## Request

Renato, 2026-12-23 (translated): "Have an option for the operation mode: individual, business and agencies. And select it in the
/setup onboarding too, something nice with icons. If it is individual, create the default agency and company but do not show the
components about MULTIPLE companies/agencies. If it is only business, create the agency but do not show the components of MULTIPLE
agencies." The last part of his message (the agency's brand in the picker of Brand and domain) is built by another thread.

## Problem

Every installation shows the panel of an agency of agencies: a category Agency, a button for another agency, a list of companies, a
brand default for companies. Somebody with one business reads words and controls that mean nothing to them. The pickers of company
and agency already hide with one item; the screens that create and list them do not.

## Must never

| Must never                                           | Mechanism                                                                                                                | Criterion  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A smaller mode hides an active company or agency     | one advisory lock, taken before any row lock: exclusive to change the mode and to add an agency, shared to add a company | 2, 4, 5, 6 |
| An installation that exists changes how it looks     | the migration sets `agencies`                                                                                            | 1          |
| Somebody but the super-admin changes the mode        | `superAdmin` route; the runtime role cannot write the table                                                              | 3          |
| A brand or domain in use becomes impossible to reach | the picker of Brand and domain comes back when the company has its own                                                   | 11         |
| The mode gives or takes access                       | no permission reads it; only creating, unarchiving and unblocking are refused                                            | 6          |

## Shape

- `instance_settings`: one row `id = 1`, `mode` in (`individual`, `business`, `agencies`), default `agencies`. No tenant. The runtime
  role reads it and cannot write it, like `ai_settings`.
- `packages/db/src/mode.ts`: `getMode`, `setMode`, `modeCounts`, and the guards called by `insertAgency`, `insertCompany`,
  `setCompanyStatus` (unarchive) and `setAgencyStatus` (unblock), so the api and the CLI share the rule.
- `GET /me` carries `mode`. `GET /admin/mode` gives `{ mode, agencies, companies }` (active ones); `PUT /admin/mode` changes it.
  `POST /setup` takes `mode`.
- `apps/web/lib/mode.ts`: what each mode shows, pure and tested.

## Criteria

1. WHEN the migration runs on any database THEN the mode SHALL be `agencies`
2. WHEN the first installation is completed with a mode THEN the same transaction SHALL create the super-admin, the default agency and
   the default company as today and set the mode, or nothing at all when it does not fit (409 `mode_too_small`, agencies made by the
   CLI before); without a mode it SHALL be `agencies`; an unknown one is 400
3. WHEN the super-admin sends another mode THEN it SHALL change, with one audit row `instance.mode_changed` (from, to); anybody else
   gets 403; the same mode changes nothing and writes no row
4. WHEN there is not exactly one active agency THEN `business` and `individual` SHALL be refused with 409 `mode_too_small` and the counts
5. WHEN that agency has not exactly one active company THEN `individual` SHALL be refused the same way; archived companies and blocked
   agencies do not count, stay stored, and show again in the larger mode
6. WHEN the mode is not `agencies` THEN creating or unblocking a second active agency SHALL be refused with 409 `mode_single_agency`;
   WHEN it is `individual` THEN creating or unarchiving a second active company, or unblocking an agency that has several, SHALL be
   refused with 409 `mode_single_company`; in the panel's routes and the CLI, and also when two such changes run at the same moment
7. WHEN `/setup` opens THEN it SHALL show the three modes as cards with an icon, a name and one line, none chosen and one required,
   usable by keyboard, side by side at 1280 px and stacked at 390 px; the name field SHALL ask for the workspace (individual), the
   company (business) or the agency (agencies)
8. WHEN the super-admin opens Settings › Platform › Operation mode THEN the same cards SHALL show the current mode; a mode that does not
   fit cannot be picked and says on its card what it needs and how many active agencies or companies there are; saving shows the panel in the new mode without signing in again
9. WHILE the mode is `business` THE panel SHALL show the category Agency as Companies, with Companies, Masters, Audit log and, for the
   super-admin, Details (name and limits); no picker of agency, "New agency", Block, domain field or agency in the platform's audit log.
   Unblock stays for a blocked agency; the domain field and the master link stay for a super-admin who is not a master of it
10. WHILE the mode is `individual` THE category SHALL be Company with Details, Masters and Audit log. Details renames the company, and
    the agency with it when both had the same name; the super-admin also gets limits when any is set and what criterion 9 keeps. With no
    active company, Companies is there to restore one. People SHALL not offer "All companies"; the company's name SHALL not be repeated
    beside conversations, contacts and numbers
11. WHILE the mode is `individual` THE Brand and domain page of a master SHALL edit the installation's one brand (the agency's) with no
    picker; IF the company has a brand, a domain or an unfinished domain of its own THEN the picker SHALL stay. A company's admin who is
    not a master edits the company's, as today
12. WHILE the mode is not `agencies` THE invitation to a company SHALL name only the company, the phone menu SHALL name the only company,
    and Brand and domain and the person panel SHALL not say "agency" on their own controls
13. WHILE the mode is `agencies` THE panel SHALL be as before this feature, plus the new tab
14. WHEN the super-admin presses the card of a mode that does not fit, or reaches it by keyboard, THEN the page SHALL say below the cards
    why, what to do, that nothing is deleted, and link to where it is done; the current mode stays
    picked. Somebody who is not a master of the agency is told whom to ask about its companies, with no link. (Renato, 2026-12-23, after
    using it: a press on a blocked mode has to say why it cannot be changed)

## One-way doors

1. The table and its three values. Adding a mode later is a migration of the CHECK. Nothing else cannot be undone: the mode itself is
   reversible at any time.

## Out of scope

- Moving or deleting companies or agencies to fit a smaller mode
- Rewording every text that says "agency" (error texts, AI pages): Backlog idea
- The groups in the picker of Brand and domain (another thread)

## Slices

1. S1: table, rules, `me.mode`, `/setup` with its cards (1, 2, 7)
2. S2: changing it, the guards, the tab (3, 4, 5, 6, 8)
3. S3: what each mode shows (9 to 13), docs

## Side effects

| Item              | Applies? | Where                                                        |
| ----------------- | -------- | ------------------------------------------------------------ |
| Audit sentence    | yes      | `instance.mode_changed`, both languages                      |
| Tenant isolation  | yes      | no `agency_id`; writes revoked in `ensureAppRole`            |
| Access            | yes      | criterion 3, api test                                        |
| Error texts       | yes      | three codes in `accountErrorText`; the CLI's words           |
| Migration         | yes      | a new table; the version in production ignores it            |
| Screen or control | yes      | `ModeCards`, both sizes, keyboard                            |
| Copy              | yes      | both catalogs                                                |
| Docs              | yes      | user guide, self-hosting, architecture, AGENTS of db and web |
| Decisions         | yes      | AD-111                                                       |
