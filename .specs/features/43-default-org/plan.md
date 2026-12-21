# Default agency and company, integrated account management

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** pending

## Problem

A fresh install creates only the super-admin. To work in the inbox the super-admin must create an
agency, type an e-mail for its first master, open the one-time invitation link and accept it for
their own account, then create a company: four steps that exist only because the model has two
tenant levels. Most installs are one agency with one or a few companies, yet every account screen
shows both levels in full: the super-admin's "Agências" tab is a table even with one agency,
"Equipe" shows a company table and company names on every person even with one company, and every
create, edit and rename form opens inline inside the same table row, so feedback (saved, refused,
busy) appears far from the control that caused it.

Evidence: Renato's backlog item "Ajuste em Contas e acessos: agência e empresa padrão e gestão
integrada" (dashboard Backlog, id `gikkw70lzi90cxabsf8c`), his words: "crio uma agencia, logo na
agencia pra adicionar meu contato (o usuario super admin), daí o super admin tem acesso [...] pra
maioria dos casos, nem precisa aparecer a lista de agências [...] pode ter pra cada instalação (no
/setup), uma empresa default, pertecende ao admin, e uma agência default, tudo integrado, e daí
essa ideia de agência e empresas só ir exibindo conforme a necessidade [...] um botão discreto nas
outras pra adicionar novas agencias ou empresas" and "o gerenciamento das empresas e agências
acontece todos em uma página. vamos trabalhar melhor nos modals, drawers, feedback do usuário".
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

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| A second default agency, or two default companies in one agency | partial unique indexes `agencies_default_key` (where `is_default`) and `companies_default_key` on `agency_id` (where `is_default`) (door 1) | 2, 6 |
| Setup half done: a super-admin without the default agency and company, or defaults without the super-admin | `completeSetup` writes the user, agency, company, both memberships and the audit row in one owner transaction under the existing bootstrap advisory lock | 1, 3 |
| Being super-admin alone grants access to an agency (05 Must never) | access still comes only from `agency_members` / `company_members` rows read by `user_access`; setup and the self-master path write real member rows and audit them | 1, 9 |
| The migration creates, deletes or moves anything in an existing install | migration 0037 only sets `is_default` with `UPDATE ... WHERE (select count(*) ...) = 1`; no INSERT, no membership | 5 |
| The super-admin locks themselves and the installation out by blocking the default agency, or a master archives the default company | `setAgencyStatus` refuses `blocked` for the default agency with 409 `default_agency`; `setCompanyStatus` refuses `archived` for a default company with 409 `default_company` | 7, 8 |
| A management form says "saved" after the api refused | the modal or panel closes and the success line shows only after the call resolved; on an error the dialog stays open with the error inside it | 14, 18 |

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
3. super-admin `/admin` -> `POST /admin/agencies` (exists) - when `masterEmail` is the caller's
   own e-mail, `createAgency` adds the caller as master (`insertAgencyMaster`) and returns no
   invitation; any other e-mail keeps the invitation
4. `setAgencyStatus` (exists), `setCompanyStatus` (exists) - refuse blocking / archiving a default
5. `listAgencies` (exists), `listCompanies` (exists) - return `isDefault`, default first
6. `admin.tsx` (exists), `team.tsx` (exists) in apps/web - pick the single or list layout through
   `accountsLayout()` (new, pure, in `lib/accounts.ts`); create in `Modal`, edit and rename in
   `SidePanel`, success in a `role="status"` line
7. migration `0037_default_org.sql` (door 1) - columns, indexes, one-time marking of existing rows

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
    MG[0037_default_org.sql] -->|7| D
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | "default agency" / "default company" are new terms: the installation's own agency and its first company. Nobody branches on them today |
| stored data | migration 0037 adds `agencies.is_default`, `companies.is_default` (both `not null default false`) and marks the only agency, and its only company, when exactly one exists |
| readers | `/admin` Agências tab, `/team` Empresas and Pessoas tabs and the invite form read `isDefault` and the counts; `GET /me` unchanged; the top bar's agency select and the work screens' company filters already hide with one item (unchanged, criterion 13 names them) |
| shared code | `completeSetup` gains `companyName` - callers (`grep -rn completeSetup`): `apps/api/src/accounts-routes.ts`, `packages/db/test/accounts.test.ts` (both updated). `createAgency` result `invitation` becomes nullable - callers: `apps/api/src/accounts-routes.ts`, `apps/web/app/admin/admin.tsx`, `apps/api/src/cli` (`grep -rn createAgency`; the CLI keeps passing another e-mail or uses `insertAgency`) - each handled in S2. `AgencyItem` and `CompanyItem` gain `isDefault` - readers: admin.tsx, team.tsx. `bootstrapSuperAdmin` (env path) unchanged: Out of scope |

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

States: none - no entity gains a state; the existing block/archive transitions gain one refusal
each (criteria 7, 8).

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `POST /setup` | `{code, name, email, password, companyName}` (`companyName` 1-80 chars after trim) | `Me` + session cookie | 201; 400 `invalid_request`; 403 `invalid_code`; 409 `already_set_up`, `email_taken`; 422 `weak_password`; 429 | anyone holding the code while no super-admin exists |
| `POST /admin/agencies` | unchanged | `{agency, invitation, master}` (`invitation` may be null) | 201; 400; 403; 409 `slug_taken` | super-admin; others 403 |
| `POST /admin/agencies/:id/block` | - | agency | 200; 404; 409 `default_agency` | super-admin; others 403 |
| `POST /account/companies/:id/archive` | - | company | 200; 404; 409 `default_company` | master; others 403 |
| `GET /admin/agencies`, `GET /account/companies` | - | items gain `isDefault`, default first | 200; 403 | super-admin / master as today |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. Default flags | `agencies.is_default boolean not null default false` + `create unique index agencies_default_key on agencies ((true)) where is_default`; `companies.is_default boolean not null default false` + `create unique index companies_default_key on companies (agency_id) where is_default`; migration 0037 marks existing rows only when exactly one agency (and, inside it, exactly one company) exists | a `settings` row pointing at the ids: a second source of truth that a delete can leave dangling, and no index to stop two defaults |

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
   - "Romantize Ltda" → agency slug `romantize-ltda`; "!!" → slug `principal`
2. The system SHALL refuse a second default agency or a second default company in the same agency
   at the database (unique violation)
3. IF `completeSetup` fails after the user insert THEN the system SHALL leave no user, agency,
   company or membership behind (e.g. the agency insert throws)
4. WHEN setup succeeds THEN the system SHALL answer 201 with a `Me` whose `activeAgencyId` is the
   default agency and `companies` holds the default company, and the `/setup` page SHALL go to `/`
   (the inbox); the page asks "Nome da sua empresa" (required, max 80) besides the existing fields
   - `companyName` empty or only spaces → 400 `invalid_request`, nothing created

### S2: defaults on existing installs, protected defaults, self as master (P1)

**Acceptance Criteria**

5. WHEN migration 0037 runs THEN the system SHALL set `is_default` on the agency only when exactly
   one agency exists, and on a company only when that agency has exactly one company (any status);
   it SHALL insert or delete no row
   - one agency with one company → both marked; one agency with two companies → only the agency;
     two agencies → nothing; zero agencies → nothing
6. The system SHALL return `isDefault` on `GET /admin/agencies` items and `GET /account/companies`
   items, and list the default one first (then the existing order)
7. IF the super-admin blocks the default agency THEN the system SHALL answer 409 `default_agency`
   and change nothing; any other agency blocks as before
8. IF a master archives the default company THEN the system SHALL answer 409 `default_company` and
   change nothing; renaming it works as before
9. WHEN the super-admin creates an agency with their own e-mail as master THEN the system SHALL
   make them master of it at once (e-mail compared trimmed and case-insensitive) (`master.added` audit row),
   create no invitation, and answer `{agency, invitation: null, master: true}`; with any other
   e-mail it SHALL answer `{agency, invitation, master: false}` as before
10. The system SHALL show Portuguese texts for `default_agency` ("A agência principal da
    instalação não pode ser bloqueada.") and `default_company` ("A empresa principal não pode ser
    arquivada. Você pode renomeá-la.") through `accountErrorText`

### S3: progressive display (P1)

Each level appears only when there is more than one.

**Acceptance Criteria**

11. WHILE `GET /admin/agencies` returns exactly one agency the Agências tab SHALL show it as one
    `Card` (name, domain, status, usage against limits, "Editar") with a secondary "Adicionar
    agência" button, and no table; WITH two or more it SHALL show the list with a "Principal"
    badge on the default agency and "Adicionar agência" in the header
12. WHILE the master's agency has exactly one company (any status) the Empresas tab SHALL show it
    as one `Card` (name, people count, "Renomear", and "Arquivar" only when it is not the default)
    with a secondary "Adicionar empresa" button, and no table; WITH two or more, the list with a
    "Principal" badge on the default company
13. WHILE the caller may invite into exactly one active company the invite form SHALL hide the
    company select and send that company; the Pessoas tab SHALL show each person's role without
    the company name when the agency has one active company, and hide "Adicionar a empresa" for a
    person already in every active company; the top bar agency select (one agency) and the work
    screens' company filters (one company) stay hidden as today
    - layout decisions come from `accountsLayout({agencies, companies})` in `lib/accounts.ts`,
      unit-tested for 0, 1 and 2 items

### S4: management in modals and side panels with feedback (P2)

**Acceptance Criteria**

14. WHEN the super-admin uses "Adicionar agência" THEN the system SHALL open a `Modal` "Nova
    agência" with name, identifier, master e-mail (pre-filled with their own e-mail) and limits;
    on success it SHALL close and show "Agência criada." (`role="status"`) and, when an invitation
    was made, the one-time link; on an error the modal SHALL stay open with the error inside it and
    the button reading "Criando…" while the call runs
15. WHEN the super-admin uses "Editar" on an agency THEN the system SHALL open a `SidePanel`
    titled with the agency name holding the edit form (name, limits, domain) and the master link
    form; "Salvar" SHALL close it and show "Agência salva."; "Bloquear"/"Desbloquear" stay in the
    panel behind the existing confirmation, and "Bloquear" is absent for the default agency
16. WHEN a master uses "Adicionar empresa" THEN the system SHALL open a `Modal` "Nova empresa"
    with the name; on success close and show "Empresa criada."
17. WHEN a master uses "Renomear" on a company THEN the system SHALL open a `Modal` "Renomear
    empresa" with the name filled; on success close and show "Empresa renomeada."
18. IF any of these calls fails THEN the dialog SHALL stay open, keep what was typed and show the
    `accountErrorText` line inside it; the page's success line SHALL not appear
19. WHEN the person invites someone ("Convidar pessoa") THEN the system SHALL open a `Modal`
    "Convidar pessoa" instead of the inline details form; on success close it and show the
    one-time link as today

## Side effects

| Item | Applies? | Where |
| --- | --- | --- |
| Audit sentence | yes - no new action; setup writes existing actions, `master.added` from the self path | criteria 1, 9; `audit-sentences.test.ts` unchanged |
| Tenant isolation | yes - new columns, no new table; `findRlsGaps` stays empty | criterion 5 |
| Access | yes - setup and self-master write member rows; block/archive refusals | criteria 1, 7, 8, 9 |
| Error texts | yes - `default_agency`, `default_company` | criterion 10 |
| Migration | yes - 0037 additive, old release ignores the columns | criterion 5 |
| Screen or control | yes - setup, Admin, Equipe at 1280x800 and 390x844 | S3, S4, e2e |
| Copy | yes | criteria 4, 10, 11-19 |
| Docs | yes - README first install, accounts sections | docs check |
| Decisions | yes - AD for default flags and self-master | STATE |
| Deploy | yes | after merge |
| Queue, Realtime, Env var, Dependency, WhatsApp, Contact data, Logs, Paid service | no | - |

## Out of scope

| Excluded | Why |
| --- | --- |
| `bootstrapSuperAdmin` (env `SUPERADMIN_EMAIL`) creating defaults | it has no company name to use and stays the operator's scripted path; the super-admin then creates the agency with their own e-mail (criterion 9) |
| Adding the super-admin as member of an existing install's agency in the migration | backlog (d): create nothing |
| Changing a default (marking another agency or company as default) | no screen needs it; the flag only protects and orders |
| Deleting agencies or companies | not in the model today |
| Changing tenant isolation, roles or invitations | backlog "Não fazer" |
| A toast component | backlog forbids new UI components; a `role="status"` line is used |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| One name for both defaults | setup asks "Nome da sua empresa" and uses it for the agency and the company | one question at first install; the agency can be renamed in Admin | n |
| Default agency cannot be blocked, default company cannot be archived | 409 refusals | blocking it locks the installation owner out of their own inbox; it is reversible but a trap | n |
| Self as master on agency creation | the master e-mail field is pre-filled with the super-admin's own e-mail; using it skips the invitation | Renato's complaint is exactly inviting himself | n |
| After setup, go to the inbox | `/` instead of `/admin` | the super-admin now can work | n |

**Open questions:** Q1-Q4 (the four rows above) for the product-owner proxy.

## Answers

none - no question was asked yet

## Differences from the source

None - no binding capture; the source is Renato's backlog text

## Sources

- Backlog item `gikkw70lzi90cxabsf8c` (dashboard Backlog, read 2026-12-21) - binding text - scope (a)-(d), "Não fazer"
- AD-024, AD-048, AD-057, 05-accounts Must never (super-admin enters an agency only through membership) - constraints
