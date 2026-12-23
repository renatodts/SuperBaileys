# 86-agency-first-company

Every agency has a default company from the moment it exists, so Bots (and every page of a company) works in a new agency.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20. Invited masters' agencies get the
company too; the limit of 0 is refused only at creation; the migration fills every agency, whatever its limit; no membership is created.

**Break the plan:** 1 high, 3 medium, 3 low, all taken: the api test's limit counts the default company; `insertCompany` takes the
agency's lock itself; an archived default stays the default (below); the browser test invites a master and changes nothing of the seed;
two paragraphs of the self-hosting guide.

**Side effects check:** Audit sentence, Tenant isolation, Migration, Screen (browser test at both sizes), Docs, Decisions - none open. Deploy
is checked after the merge.

**Docs check:** `docs/self-hosting.md` (first conversation, accounts and access), `docs/decisions.md`, `.specs/STATE.md`, `e2e/AGENTS.md`
updated; `packages/db/AGENTS.md`, `docs/architecture.md` and README stay true.

## Problem

Renato, 2026-12-22: the default company is not recognised in the bot flows. Reproduced in production (v1.0.0) in the agency
"CT Labs", made in the panel: it has no company at all, so Bots › Flows answers "No active company". Only `/setup` creates a
default company (AD-060). `createAgency` creates none, no later path sets `companies.is_default`, and migration 0038 marked a company
only where the installation had exactly one agency. The pickers themselves (`pickCompany`) already use the default when there is one.

## Must never

| Must never                                                 | Mechanism                                                                                         | Criterion |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------- |
| An agency gets two default companies, or a create fails so | `insertCompany` locks the agency row before it looks for a default; index `companies_default_key` | 2         |
| An agency is created and its company is not                | one transaction                                                                                   | 1         |
| The migration changes a default that exists, or a name     | it touches only agencies with no default company                                                  | 3, 4      |

## Criteria

1. WHEN the super-admin creates an agency in the panel (as its master or inviting one) THEN the same transaction SHALL create its
   default company with the agency's name, with a `company.created` audit row, and `usage.companies` SHALL be 1; a limit of 0 companies
   is refused with 422 `limit_reached` and creates nothing
2. WHEN a company is created (panel or CLI) in an agency with no default company THEN it SHALL be the default; otherwise it SHALL not
3. WHEN the migration runs THEN each agency that has companies and no default SHALL get as default its oldest active company, or its
   oldest one when none is active; existing defaults stay
4. WHEN the migration runs THEN each agency with no company of any status SHALL get an active default company with the agency's name
   and a `company.created` audit row by the system, also over its limit of companies
5. WHEN a master opens Bots in an agency just created in the panel THEN the page SHALL show the flows of the default company, not
   "No active company"

## Out of scope

- Choosing another default company; the CLI's `agency add` creating a company (its next command is `company add`, criterion 2)
- An archived default: pickers skip it and open on the first active company, as today
- An agency the previous version creates between the migration and the deploy: its first company becomes the default
- `apps/web/app/settings`: a parallel thread is joining the agency screens

## Side effects

| Item             | Applies? | Where                                                                                    |
| ---------------- | -------- | ---------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | `company.created` exists, same detail                                                    |
| Tenant isolation | yes      | the default is looked up by `agency_id`; the creator is a master, who sees every company |
| Migration        | yes      | data only, readable by the version in production                                         |
| Docs             | yes      | `docs/self-hosting.md` accounts, AD                                                      |
