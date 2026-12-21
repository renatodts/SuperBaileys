# Default agency and company, integrated account management

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions" - conditions 1-6 (no rule-explaining helper text, discreet secondary add buttons, only the listed success strings and existing error texts, the hidden e-mail not required when self-master is checked, README first-install flow and the CLI-before-setup case in operator docs, only 41-base-components) carried by criteria 4, 8, 9, 10, 12, 16 and the Docs check - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at 1754a77
**Fix pass:** done - F1 block/unblock and archive/unarchive no longer show success lines outside the four the PO listed (the status badge shows the result); F2 README now says setup joins a default agency only on an upgraded install with exactly one agency, never a CLI-made one (the break H1 line's "agencies made by the CLI" case creates a new default agency, as criterion 5's example says); F3 block/unblock run in the side panel with its own error line and the status badge beside the buttons, so a refusal shows inside the panel at both sizes (e2e test); notes left open in `review.md`
**Side effects check:** all 18 rows walked against `72478ac..HEAD` - applied: audit sentence (no new action; setup and `masterSelf` write existing `agency.created`, `company.created`, `master.added`, `member.role_changed`, already in `auditSentence`), tenant isolation (two columns on tenant tables, no new table; `findRlsGaps` stays empty in the db suite), access (setup and `masterSelf` write real member rows; `user_access` unchanged; api tests), migration (0038 additive, old release ignores the columns), screen and control (setup, Admin, Equipe at 1280x800 and 390x844, `e2e/tests/accounts.spec.ts`), copy (PO-approved strings only), docs, decisions (AD-060), deploy (after merge); not applicable: error texts (no new code), queue, realtime, env var, dependency, WhatsApp behaviour, contact data, logs, paid service - gaps found and fixed: obsolete `form[aria-label="Nova agência"]` CSS removed (it laid out the new dialog form in three columns); 05 api tests asserted that the super-admin has no agency after setup (claims changed with criteria 4, 7)
**Docs check:** re-read README (First conversation, Accounts and access), `docs/decisions.md`, `.specs/STATE.md`, `packages/db/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md`, `e2e/AGENTS.md` - updated README (setup creates the default agency and company and opens the inbox, self-master on agency creation, the CLI-before-setup case, default first with a main badge), STATE and decisions (AD-060), e2e AGENTS (accounts spec); `pnpm docs:check` green
**Break the plan:** round 1 - critical: 1 - C1 the migration can mark a client's agency as default (README tells operators to create a client agency first), so refusing to block or archive a default would take away the operator's control: the refusals are dropped (the planned refusal criteria removed; the flag only orders, labels and pre-selects); H1 an install with agencies but no super-admin (CLI `agency add` before setup) would hit the unique index or `slug_taken` with a 500: setup now joins an existing default agency (and its default company) instead of creating, and picks a free slug when it creates (criteria 1, 5); H2 a pre-filled own e-mail made the super-admin master of every client agency by default and used a client seat: self-master is now an explicit unchecked option "Eu serei o master desta agência", its seat counting is stated (criterion 8, Assumptions Q3); H3 white-label: the main host's public pages keep the installation brand; tying them to the default agency's brand is a question for the PO (Q5)

## Problem

A fresh install creates only the super-admin. To work in the inbox the super-admin must create an
agency, type an e-mail for its first master, open the one-time invitation link and accept it for
their own account, then create a company: four steps that exist only because the model has two
tenant levels. Most installs are one agency with one or a few companies, yet every account screen
shows both levels in full: the super-admin's "Agências" tab is a table even with one agency,
"Equipe" shows a company table and company names on every person even with one company, and every
create, edit and rename form opens inline inside the same table row, so feedback (saved, refused,
busy) appears far from the control that caused it.

Evidence: Renato's backlog item "Accounts and access adjustment: default agency and company and
integrated management" (dashboard Backlog, id `gikkw70lzi90cxabsf8c`). In his words: he creates an
agency, then has to go into it to add his own super-admin contact before he gets access; most
installs do not need the agency list at all; each installation should get, at `/setup`, a default
company owned by the admin and a default agency, all integrated, showing agencies and companies
only as needed (an agency with several companies shows them) with a discreet button elsewhere to
add agencies or companies; and agency and company management all happens on one page, so modals,
drawers and user feedback should be better.
Ingest scope (2026-12-21): (a) setup creates a default agency and company with the super-admin as
owner of both; (b) progressive display; (c) management in drawers and modals with clear feedback;
(d) existing installs: create nothing, only mark the defaults when there is exactly one; do not
change tenant isolation or the roles and invitations model; use only the 41-base-components
components.

When this ships, a fresh install's super-admin lands in the inbox right after `/setup`, already
master of the installation's agency and admin of its company, and sees agencies and companies as
lists only once there is more than one; creating, editing and renaming happen in a modal or side
panel that says what happened.

## Must never

| Must never                                                                                                 | Mechanism                                                                                                                                                                                                                           | Criterion |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A second default agency, or two default companies in one agency                                            | partial unique indexes `agencies_default_key` (where `is_default`) and `companies_default_key` on `agency_id` (where `is_default`) (door 1)                                                                                         | 2         |
| Setup half done: a super-admin without the default agency and company, or defaults without the super-admin | `completeSetup` writes the user, agency, company, both memberships and the audit row in one owner transaction under the existing bootstrap advisory lock                                                                            | 1, 3      |
| Being super-admin alone grants access to an agency (05 Must never)                                         | access still comes only from `agency_members` / `company_members` rows read by `user_access`; setup and the self-master path write real member rows and audit them                                                                  | 1, 8      |
| The migration creates, deletes or moves anything in an existing install                                    | migration 0038 only sets `is_default` with `UPDATE ... WHERE (select count(*) ...) = 1`; no INSERT, no membership                                                                                                                   | 6         |
| Setup on an install that already has a default agency creates a second one or fails with a 500             | `completeSetup` reads the default agency under the bootstrap lock and joins it (master row, admin row in its default company when there is one) instead of inserting; a created agency gets a free slug (`<slug>`, `<slug>-2`, ...) | 1, 5      |
| The super-admin becomes master of a client agency without choosing to                                      | the self-master path runs only when the request says `masterSelf: true` (an unchecked option in the form); the e-mail field is never pre-filled                                                                                     | 8, 12     |
| A management form says "saved" after the api refused                                                       | the modal or panel closes and the success line shows only after the call resolved; on an error the dialog stays open with the error inside it                                                                                       | 12, 16    |

## External behavior

None - no third party is touched: Postgres, Redis and the panel only.

## Shape

Reuses the account rules of `packages/db/src/accounts.ts` (insert agency, company, master, member,
audit) and the 41-base-components `Modal`, `SidePanel` and `Card`; no new component. The rules
that change an outcome (what setup creates, which rows are default, the refusals, which levels a
screen shows) live in `packages/db/src` and in the pure `apps/web/lib/accounts.ts` helpers, both
under unit tests.

1. browser `/setup` -> `apps/api` `POST /setup` (exists) - now also takes `companyName`, hands
   it to `completeSetup` (exists)
2. `completeSetup` (exists) - in its transaction: user, agency (`is_default`, door 1), company
   (`is_default`), `agency_members` master, `company_members` admin, audit rows `setup.completed`,
   `agency.created`, `company.created`, `master.added`, `member.role_changed`; the api starts the
   session in the new agency and the page goes to `/`
3. super-admin `/admin` -> `POST /admin/agencies` (exists) - with `masterSelf: true`,
   `createAgency` adds the caller as master (`insertAgencyMaster`) and makes no invitation;
   otherwise the master invitation as before
4. `setAgencyStatus` (exists), `setCompanyStatus` (exists) - unchanged (break C1)
5. `listAgencies` (exists), `listCompanies` (exists) - return `isDefault`, default first
6. `admin.tsx` (exists), `team.tsx` (exists) in apps/web - pick the single or list layout through
   `accountsLayout()` (new, pure, in `lib/accounts.ts`); create in `Modal`, edit and rename in
   `SidePanel`, success in a `role="status"` line
7. migration `0038_default_org.sql` (door 1) - columns, indexes, one-time marking of existing rows

```mermaid
flowchart LR
    W[apps/web /setup] -->|1| A[apps/api POST /setup]
    A -->|2| D[completeSetup]
    SA[super-admin /admin] -->|3| CA[createAgency]
    CA -->|4| S1[setAgencyStatus]
    M[master /team] -->|4| S2[setCompanyStatus]
    L1[listAgencies] -->|5| AD[admin.tsx]
    L2[listCompanies] -->|5| TM[team.tsx]
    AD -->|6| LY[accountsLayout]
    TM -->|6| LY
    MG[0038_default_org.sql] -->|7| D
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | "default agency" / "default company" are new terms: the installation's own agency and its first company. Nobody branches on them today                                                                                                                                                                                                                                                                                                                                                                                             |
| stored data | migration 0038 adds `agencies.is_default`, `companies.is_default` (both `not null default false`) and marks the only agency, and its only company, when exactly one exists                                                                                                                                                                                                                                                                                                                                                         |
| readers     | `/admin` Agências tab, `/team` Empresas and Pessoas tabs and the invite form read `isDefault` and the counts; `GET /me` unchanged; the top bar's agency select and the work screens' company filters already hide with one item (unchanged, criterion 11 names them)                                                                                                                                                                                                                                                               |
| shared code | `completeSetup` gains `companyName` - callers (`grep -rn completeSetup`): `apps/api/src/accounts-routes.ts`, `packages/db/test/accounts.test.ts` (both updated). `createAgency` result `invitation` becomes nullable - callers: `apps/api/src/accounts-routes.ts`, `apps/web/app/admin/admin.tsx` (`grep -rn createAgency`; the CLI uses `insertAgency`, unchanged) - each handled in S2. `AgencyItem` and `CompanyItem` gain `isDefault` - readers: admin.tsx, team.tsx. `bootstrapSuperAdmin` (env path) unchanged: Out of scope |

```mermaid
erDiagram
    agencies ||--o{ companies : has
    agencies ||--o{ agency_members : "masters"
    companies ||--o{ company_members : "admins and agents"
    users ||--o{ agency_members : is
    users ||--o{ company_members : is
```

New: `agencies.is_default`, `companies.is_default`. One-way constraints: at most one default
agency per install, at most one default company per agency (door 1).

States: none - no entity gains a state; block and archive are unchanged.

## Surface

| Route                                           | In                                                                                                   | Out                                                       | Status                                                                                                        | Who                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `POST /setup`                                   | `{code, name, email, password, companyName}` (`companyName` 1-80 chars after trim)                   | `Me` + session cookie                                     | 201; 400 `invalid_request`; 403 `invalid_code`; 409 `already_set_up`, `email_taken`; 422 `weak_password`; 429 | anyone holding the code while no super-admin exists |
| `POST /admin/agencies`                          | `{name, slug, limits, masterEmail?, masterSelf?}` (`masterEmail` required unless `masterSelf: true`) | `{agency, invitation, master}` (`invitation` may be null) | 201; 400; 403; 409 `slug_taken`                                                                               | super-admin; others 403                             |
| `GET /admin/agencies`, `GET /account/companies` | -                                                                                                    | items gain `isDefault`, default first                     | 200; 403                                                                                                      | super-admin / master as today                       |

## Landing

| One-way door     | Literal shape                                                                                                                                                                                                                                                                                                                                                                                        | Alternative rejected                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1. Default flags | `agencies.is_default boolean not null default false` + `create unique index agencies_default_key on agencies ((true)) where is_default`; `companies.is_default boolean not null default false` + `create unique index companies_default_key on companies (agency_id) where is_default`; migration 0038 marks existing rows only when exactly one agency (and, inside it, exactly one company) exists | a `settings` row pointing at the ids: a second source of truth that a delete can leave dangling, and no index to stop two defaults |

- Nothing else in this change is hard to reverse

## Criteria

### S1: setup creates the default agency and company (P1)

A fresh install's super-admin works in the inbox right after setup.

**Acceptance Criteria**

1. WHEN `POST /setup` succeeds THEN the system SHALL create, in one transaction, the super-admin,
   one agency named `companyName` with `is_default = true` and a slug from the name (`slugify`,
   `principal` when the name gives fewer than 2 slug characters), one company named `companyName`
   with `is_default = true` in it, an `agency_members` master row and a `company_members` admin row
   for the super-admin, and audit rows `setup.completed`, `agency.created`, `company.created`,
   `master.added`, `member.role_changed`
   - "Romantize Ltda" → agency slug `romantize-ltda`; "!!" → slug `principal`; slug taken →
     `romantize-ltda-2`
   - only while no default agency exists; otherwise criterion 5 applies
2. The system SHALL refuse a second default agency or a second default company in the same agency
   at the database (unique violation)
3. IF `completeSetup` fails after the user insert THEN the system SHALL leave no user, agency,
   company or membership behind (e.g. the agency insert throws)
4. WHEN setup succeeds THEN the system SHALL answer 201 with a `Me` whose `activeAgencyId` is the
   default agency and `companies` holds the default company, and the `/setup` page SHALL go to `/`
   (the inbox); the page asks "Nome da sua empresa" (required, max 80) besides the existing fields
   - `companyName` empty or only spaces → 400 `invalid_request`, nothing created

5. IF a default agency already exists when setup runs THEN the system SHALL create no agency or
   company (an install whose agencies were made by the CLI before any super-admin), and SHALL add
   the super-admin as master of the default agency and as admin of its default company when it
   has one, with the same audit rows for what it adds
   - one CLI agency marked by the migration → joined, no new agency; two agencies, none default →
     a new default agency and company are created

### S2: defaults on existing installs, self as master (P1)

**Acceptance Criteria**

6. WHEN migration 0038 runs THEN the system SHALL set `is_default` on the agency only when exactly
   one agency exists, and on a company only when that agency has exactly one company (any status);
   it SHALL insert or delete no row
   - one agency with one company → both marked; one agency with two companies → only the agency;
     two agencies → nothing; zero agencies → nothing
7. The system SHALL return `isDefault` on `GET /admin/agencies` items and `GET /account/companies`
   items, and list the default one first (then the existing order)
8. WHEN the super-admin creates an agency with `masterSelf: true` THEN the system SHALL make them
   master of it at once (`master.added` audit row), create no invitation, and answer
   `{agency, invitation: null, master: true}`; without it, the master invitation as before
   (`{agency, invitation, master: false}`, `masterEmail` required)
   - the trigger is `masterSelf: true`, never the e-mail value; the super-admin's master row
     counts as one of the agency's users like any member (AD-024); `masterSelf` with a full
     `users` limit → 422 `limit_reached`, nothing created

### S3: progressive display (P1)

Each level appears only when there is more than one.

**Acceptance Criteria**

9. WHILE `GET /admin/agencies` returns exactly one agency the Agências tab SHALL show it as one
   `Card` (name, domain, status, usage against limits, "Editar") with a secondary "Adicionar
   agência" button, and no table; WITH two or more it SHALL show the list with a "Principal"
   badge on the default agency and "Adicionar agência" in the header
10. WHILE the master's agency has exactly one company (any status) the Empresas tab SHALL show it
    as one `Card` (name, people count, "Renomear", "Arquivar")
    with a secondary "Adicionar empresa" button, and no table; WITH two or more, the list with a
    "Principal" badge on the default company
11. WHILE the caller may invite into exactly one active company the invite form SHALL hide the
    company select and send that company; the Pessoas tab SHALL show each person's role without
    the company name when the agency has one active company, and hide "Adicionar a empresa" for a
    person already in every active company; the top bar agency select (one agency) and the work
    screens' company filters (one company) stay hidden as today
    - layout decisions come from `accountsLayout({agencies, companies})` in `lib/accounts.ts`,
      unit-tested for 0, 1 and 2 items

### S4: management in modals and side panels with feedback (P2)

**Acceptance Criteria**

12. WHEN the super-admin uses "Adicionar agência" THEN the system SHALL open a `Modal` "Nova
    agência" with name, identifier, master e-mail (empty), an unchecked "Eu serei o master desta
    agência" option that hides the e-mail field and drops its `required` when checked, and limits;
    no helper text explains seats or invitations;
    on success it SHALL close and show "Agência criada." (`role="status"`) and, when an invitation
    was made, the one-time link; on an error the modal SHALL stay open with the error inside it and
    the button reading "Criando…" while the call runs
13. WHEN the super-admin uses "Editar" on an agency THEN the system SHALL open a `SidePanel`
    titled with the agency name holding the edit form (name, limits, domain) and the master link
    form; "Salvar" SHALL close it and show "Agência salva."; "Bloquear"/"Desbloquear" stay in the
    panel behind the existing confirmation
14. WHEN a master uses "Adicionar empresa" THEN the system SHALL open a `Modal` "Nova empresa"
    with the name; on success close and show "Empresa criada."
15. WHEN a master uses "Renomear" on a company THEN the system SHALL open a `Modal` "Renomear
    empresa" with the name filled; on success close and show "Empresa renomeada."
16. IF any of these calls fails THEN the dialog SHALL stay open, keep what was typed and show the
    `accountErrorText` line inside it; the page's success line SHALL not appear
17. WHEN the person invites someone ("Convidar pessoa") THEN the system SHALL open a `Modal`
    "Convidar pessoa" instead of the inline details form; on success close it and show the
    one-time link as today

## Side effects

| Item                                                                             | Applies?                                                                              | Where                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Audit sentence                                                                   | yes - no new action; setup writes existing actions, `master.added` from the self path | criteria 1, 8; `audit-sentences.test.ts` unchanged |
| Tenant isolation                                                                 | yes - new columns, no new table; `findRlsGaps` stays empty                            | criterion 6                                        |
| Access                                                                           | yes - setup and self-master write member rows                                         | criteria 1, 5, 8                                   |
| Error texts                                                                      | no new code                                                                           | -                                                  |
| Migration                                                                        | yes - 0038 additive, old release ignores the columns                                  | criterion 6                                        |
| Screen or control                                                                | yes - setup, Admin, Equipe at 1280x800 and 390x844                                    | S3, S4, e2e                                        |
| Copy                                                                             | yes                                                                                   | criteria 4, 9-17                                   |
| Docs                                                                             | yes - README first install, accounts sections                                         | docs check                                         |
| Decisions                                                                        | yes - AD for default flags and self-master                                            | STATE                                              |
| Deploy                                                                           | yes                                                                                   | after merge                                        |
| Queue, Realtime, Env var, Dependency, WhatsApp, Contact data, Logs, Paid service | no                                                                                    | -                                                  |

## Out of scope

| Excluded                                                                          | Why                                                                                                                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bootstrapSuperAdmin` (env `SUPERADMIN_EMAIL`) creating defaults                  | it has no company name to use and stays the operator's scripted path; the super-admin then creates the agency with the self-master option (criterion 8) |
| Adding the super-admin as member of an existing install's agency in the migration | backlog (d): create nothing                                                                                                                             |
| Changing a default (marking another agency or company as default)                 | no screen needs it; the flag only orders, labels and pre-selects                                                                                        |
| Blocking or archiving refusals for defaults                                       | break C1: the migration may mark a client agency                                                                                                        |
| Deleting agencies or companies                                                    | not in the model today                                                                                                                                  |
| Changing tenant isolation, roles or invitations                                   | backlog "Não fazer"                                                                                                                                     |
| A toast component                                                                 | backlog forbids new UI components; a `role="status"` line is used                                                                                       |

## Assumptions

| Assumption                            | Chosen default                                                                                                                                                                       | Rationale                                                                                       | Confirmed? |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------- |
| One name for both defaults            | setup asks "Nome da sua empresa" and uses it for the agency and the company                                                                                                          | one question at first install; the agency can be renamed in Admin                               | y          |
| What the default flag does            | orders first, shows "Principal", pre-selects in forms; no refusal (break C1)                                                                                                         | the migration may mark a client's agency                                                        | y          |
| Self as master on agency creation     | an unchecked option "Eu serei o master desta agência"; the master row counts as a user seat                                                                                          | Renato's complaint is inviting himself; a client agency still gets its own master by invitation | y          |
| Brand on the main host's public pages | unchanged: login, setup and invitation pages on the main host keep the installation brand; the default agency starts with no branding of its own, so it shows the installation brand | the request's dependency reads "a agência padrão usa a marca da instalação"                     | y          |
| After setup, go to the inbox          | `/` instead of `/admin`                                                                                                                                                              | the super-admin now can work                                                                    | y          |

**Open questions:** none - all answered by the product-owner proxy (see Answers).

## Answers

- Q1 one name for both defaults: "Confirmed. Setup asks once (\"Nome da sua empresa\") and uses that name for the agency and the company." - criterion 1, Assumptions
- Q2 what the default flag does: "Confirmed. It only puts the default first, shows the \"Principal\" badge and pre-selects it in forms. It refuses nothing." - criteria 7, 9, 10, 11, Out of scope
- Q3 self as master: "Confirmed. It is an unchecked option, the e-mail field is never pre-filled, and the master row counts as a seat." - criteria 8, 12
- Q4 brand on the main host's public pages: "Confirmed. They stay unchanged, and the default agency has no branding of its own, so it shows the installation brand." - Assumptions
- Q5 after setup, go to the inbox: "Confirmed. `/setup` goes to `/`, the inbox." - criterion 4
- Conditions: "1. No helper text or description that explains rules [...] 2. [...] secondary, low-emphasis buttons [...] 3. Success lines use only the strings listed above. Errors use the existing `accountErrorText` texts [...] 4. When \"Eu serei o master desta agência\" is checked, the hidden e-mail field is also no longer required [...] 5. The README first-install section describes the new flow [...] 6. Only the existing 41-base-components components are used" - criteria 4, 8, 9, 10, 12, 16; Docs check

## Differences from the source

None - no binding capture; the source is Renato's backlog text

## Sources

- Backlog item `gikkw70lzi90cxabsf8c` (dashboard Backlog, read 2026-12-21) - binding text - scope (a)-(d), "Não fazer"
- AD-024, AD-048, AD-057, 05-accounts Must never (super-admin enters an agency only through membership) - constraints
