# Contas e acessos: the instance owner runs agencies, and each agency runs its own companies and team, from the panel

**Approved**: 2026-12-20 - product-owner proxy: "Aprovo o plano 05-accounts com as respostas Q1–Q11 acima, que passam a valer. Isso inclui a restrição da Q6 (o admin da empresa só convida e gerencia atendentes) e as três novas linhas em `## Must never`, que devem ser incorporadas antes do build." - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** not sent
**Fix pass:** not done
**Break the plan:** round 1 - critical: 1 - high: 3, all changed the plan: C1 a master's reset check under RLS cannot see the user's memberships in other (or blocked) agencies: the check runs in the `SECURITY DEFINER` function `user_outside_agency(user, agency)` that ignores status (criterion 30, door 7); H1 limits counted inside a company admin's or a master's RLS view undercount: usage comes from the `SECURITY DEFINER` function `agency_usage(agency, email)` counting the whole agency, archived companies included, after the agency row lock (criteria 14-16, door 7); H2 a login audit row with no agency fails the RLS check on the runtime role: the `audit_log` policy accepts inserts of instance rows (agency and company null) and a login landing on an agency writes under that agency's tenant scope (criterion 32, door 4); H3 the web proxy exports only GET and POST: it gains PATCH, PUT and DELETE (criterion 35)

## Problem

Every account in SuperBaileys is created by hand in a shell. The operator runs
`pnpm accounts agency add`, `company add`, `user add` and `member add`
(`apps/api/src/cli/accounts-commands.ts`) on the server, copies a generated password and sends it
to the person by some other channel. Nothing in the panel lets the instance owner (Renato, the
super-admin) see or manage agencies, nothing lets an agency master create a company or bring an
attendant in, and nothing lets a company admin invite their own team: the panel has only
"Conversas" and "Números" (`apps/web/app/chrome.tsx`). A blocked agency loses panel access
(`user_access()` in `packages/db/migrations/0005_inbox_rls.sql` drops it), but its WhatsApp
numbers keep running (`wa_numbers_to_run()` in `0003_wa_rls.sql` ignores agency and company
status), and so do the numbers of an archived company. Agency limits exist as an empty JSON column
(`agencies.limits`) that nothing reads. A fresh install has no super-admin unless the operator set
`SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` before the first boot, and the production install still
has none (hosting notes, 2026-12-20). Nobody can tell who changed what. Each of these costs Renato
a shell session per person, and blocks the first agency from onboarding its own clients. Evidence:
the repository at `526a041` (2026-12-20); the vision doc
(https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV, read 2026-12-20): MVP item 1 "Super-admin:
cadastro manual de agências, liberação e bloqueio de acesso e limites por agência. Sem tela de
pagamento.", item 2 "Contas e acessos: criação de empresas pela agência, convite de usuários e
papéis (master, admin da empresa, atendente). Um mesmo usuário pode ter acesso a várias empresas da
agência.", the roles table (Super-admin, Master da agência, Admin da empresa, Atendente), the
portability list ("um assistente de primeira instalação que cria o super-admin") and the data model
(`audit_log`: "quem fez o quê e quando (login, atribuição, exclusão, mudança de configuração)");
`.specs/STATE.md` AD-022.

When this ships, a fresh install opens a first-install page that creates the super-admin with a
code printed in the api log; the super-admin creates an agency with its limits and gets an invite
link for its first master; the master creates companies and invites admins and attendants by
link; a company admin invites and manages the team of their own company; whoever is invited sets
their name and password from the link and lands in the inbox; the super-admin can block an agency
(its people lose access and its numbers pause) and unblock it; limits stop a new company, number
or user beyond what was agreed; and a master can read the agency's audit log.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| A user manages, or even lists, people, companies or invitations of another agency | every `/account/*` route resolves the caller's role from `loadAccess` and runs through `withTenant` (RLS, AD-003); `invitations` and `audit_log` get forced RLS; an invisible id answers 404 | 20, 31 |
| A company admin reaches beyond their company: invites a master, changes a master, sees or edits another company's members or invitations | `accounts.ts` rules: a company admin acts only on `company_id`s where their role is `admin`, never on `role = 'master'`; their tenant scope lists only those companies | 21, 22 |
| A company admin creates, promotes, demotes or removes another admin, or invites someone as admin (PO Q6, Q11) | `accounts.ts` rules: a company admin acts only on memberships and invitations with `role = 'agent'` in their companies, themselves included as an admin (they cannot change their own admin role); anything else 403 `forbidden` | 21, 22 |
| Blocking an agency or archiving a company logs a number out of WhatsApp, wipes its keys, or deletes conversations or any data (PO Q11) | only `wa_numbers_to_run()` changes; the gateway stops the session without logout; block, archive and their reverses only flip `status` | 10, 11, 18 |
| The super-admin sees an agency's conversations, contacts or media just by being super-admin (PO Q11) | `/admin/*` routes read no inbox table; inbox routes go through `loadAccess`, where `is_super_admin` grants nothing; the super-admin enters an agency only by invitation | 36 |
| Someone who is not the super-admin reaches a `/admin/*` route or the owner connection | `requireSuperAdmin` re-reads `users.is_super_admin` on every request before any `withSystem` call; only `/admin/*`, `/setup`, invitation and reset token routes get the owner handle | 3, 9 |
| A stranger claims a fresh install before the operator does | the first-install page requires a setup code that only the api log shows; created in one owner transaction under the bootstrap advisory lock; any super-admin existing ends setup for good (409) | 1, 2 |
| An invite link is used twice, after it expired or was revoked, or by an account other than the invited e-mail | only the token's SHA-256 is stored; acceptance locks the row and requires `accepted_at`, `revoked_at` null and `expires_at` in the future; the account is the invited e-mail (new account created with it, or the logged-in user whose e-mail matches) | 25, 26, 27 |
| An agency ends up with no master | removing or demoting the last master answers 409 `last_master` (row lock on the agency) | 23 |
| A limit is exceeded, also by two requests at once, or by two company admins who each see only their company | the create, unarchive, invite, accept and add-number paths lock the agency row `FOR UPDATE` and then read `agency_usage(agency, email)` (SECURITY DEFINER, door 7), which counts the whole agency whatever the caller sees; over the limit answers 422 `limit_reached` | 13, 14, 15, 16 |
| A blocked agency, or an archived company, keeps its WhatsApp numbers running or its people inside | `user_access()` already drops them (AD-018); `wa_numbers_to_run()` gains the agency and company status, so gateways stop their sessions on the next reconcile without wiping keys; unblock or unarchive resumes them | 10, 11, 18 |
| A removed attendant keeps conversations locked to them | removing a member from a company releases their open conversations in that company to `waiting` with a history line in the same transaction | 24 |
| A token, a setup code, a password or its hash reaches a log or an audit row | tokens are returned once in the response that creates them and never logged; audit `detail` carries ids, e-mails, roles and names only; pino redaction (AD-006) gains `token`, `code` | 2, 32 |
| A password reset lets a master take over an account that also belongs to another agency or to the super-admin | a master may create a reset link only when `user_outside_agency(user, agency)` (SECURITY DEFINER, door 7, ignores agency and company status) is false: no membership of any status in another agency and not super-admin; otherwise 403 `forbidden` (the super-admin can always) | 30 |

## External behavior

None - no third party is called: no e-mail is sent (invites and resets are links the inviter
copies), and WhatsApp sessions are paused only through the existing gateway reconcile (AD-009).

## Shape

This reuses the session cookie, CSRF header and `/api` proxy (AD-017), `loadAccess`/`withTenant`
tenancy (AD-018), `withSystem` on the owner pool for instance-level work (AD-003), the password
hashing in `@superbaileys/db`, the login throttle in Redis, the gateway reconcile (AD-009) and the
existing panel chrome; the operator CLI stays as it is. The rules that change an outcome (who may do
what, limits, last master, token validity, which conversations are released, which numbers run,
audit rows) live in `@superbaileys/db` (`accounts.ts`, migration `0006`) and in api route handlers,
driven by Vitest against real Postgres and Redis; the web app renders what the api returns.

1. browser -> `apps/web` `/setup` (new) -> `apps/api` `POST /setup` (new) - checks the setup code from Redis (written at boot by the api `main.ts` when no super-admin exists), creates the super-admin through `withSystem`, logs them in
2. super-admin -> `apps/web` `/admin` (new) -> `apps/api` `/admin/*` (new) - `requireSuperAdmin`, then `withSystem`: agencies with usage, create agency + master invitation (door 1), edit name and limits (door 3), block / unblock, user lookup and reset links (door 2), instance audit log
3. master or company admin -> `apps/web` `Equipe` page (new) -> `apps/api` `/account/*` (new) - `loadAccess` decides the role; `withTenant` with the agency (`'*'` for a master, the admin's companies otherwise): companies, members, roles, invitations, agency audit log; every change writes `audit_log` (door 4) in the same transaction
4. invitee -> `apps/web` invite page (new) -> `apps/api` invitation routes (new) - owner lookup by token hash; accept creates the user when the e-mail has no account, adds the membership, marks the invitation accepted, opens a session
5. `apps/api` `POST /numbers` (exists, changes) - checks the agency's `numbers` limit before `addNumber`
6. `apps/wa-gateway` manager (exists) - reads `wa_numbers_to_run()` (changes in `0006`: only active agencies and companies) and stops what is no longer listed
7. out: the panel shows "Equipe" to masters and company admins and "Admin" to the super-admin; a user's next request sees the new access (AD-018)

```mermaid
flowchart LR
    B[browser] --> WEB[apps/web /api proxy, exists]
    WEB -->|1. setup| API[apps/api, exists]
    WEB -->|2. /admin| API
    WEB -->|3. Equipe page| API
    WEB -->|4. invite page, invitation routes| API
    WEB -->|5. POST /numbers| API
    API -->|1. setup code| R[(Redis, exists)]
    API -->|1, 2, 4. withSystem owner| DB[(Postgres, exists)]
    API -->|3, 5. withTenant + audit_log, door 4| DB
    DB -->|6. wa_numbers_to_run, changes| GW[apps/wa-gateway manager, exists]
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | `agencies.limits` (empty until now) means `{companies?, numbers?, users?}`, absent = no limit (door 3); a blocked agency and an archived company now also pause their numbers - readers: gateway manager via `wa_numbers_to_run()` |
| stored data | nothing to migrate: new tables `invitations`, `password_resets`, `audit_log` start empty; `agencies.limits` rows are `{}` (no limit) |
| readers | `GET /me` gains `isSuperAdmin` and `canManageTeam` (callers: `apps/web/lib/server.ts` `requireMe`, `apps/web/lib/types.ts` `Me`, `TopBar`); the home page sends a super-admin with no agency to `/admin` and a user with no access to a "Sem acesso" page |
| shared code | `wa_numbers_to_run()` replaced (callers: `apps/wa-gateway/src/manager.ts`, `packages/db/src/wa.ts` - grep `wa_numbers_to_run`); `bootstrapSuperAdmin` gains a `name` and returns the user id (callers: `apps/api/src/main.ts`, `packages/db/test/bootstrap.test.ts`); `POST /numbers` gains the limit check (caller: `apps/web/app/numbers/numbers.tsx`); `InboxError` status union gains 410 and 429; `apps/web/app/api/[...path]/route.ts` exports only `GET` and `POST` and gains `PATCH`, `PUT`, `DELETE` (`forward()` in `apps/web/lib/proxy.ts` already sends a body for any non-GET); `/auth/login` (exists) writes `user.login`; `buildApp` deps gain `ownerDb` (callers: `apps/api/src/main.ts`, api tests); the pino redaction list (`packages/config/src/logger.ts`) gains `token` and `code`; `TopBar` `current` gains `team`, `admin`, `profile` |

```mermaid
erDiagram
    agencies ||--o{ companies : "has"
    agencies ||--o{ agency_members : "masters"
    companies ||--o{ company_members : "admins and agents"
    users ||--o{ agency_members : "is"
    users ||--o{ company_members : "is"
    agencies ||--o{ invitations : "invites to"
    companies |o--o{ invitations : "invites to (null = master)"
    users ||--o{ password_resets : "may reset with"
    agencies |o--o{ audit_log : "records (null = instance)"
    wa_numbers }o--|| companies : "paused when archived"
```

New: `invitations` (door 1), `password_resets` (door 2), `audit_log` (door 4). One-way
constraints: `invitations.token_hash` unique, `password_resets.token_hash` unique.

```mermaid
stateDiagram-v2
    [*] --> pending : master or admin invites
    pending --> accepted : invitee accepts before expires_at
    pending --> revoked : inviter revokes, or a new link for the same e-mail and target
    pending --> expired : 7 days pass (computed, no job)
    accepted --> [*]
```

```mermaid
stateDiagram-v2
    [*] --> active : super-admin creates the agency
    active --> blocked : super-admin blocks (access off, numbers paused)
    blocked --> active : super-admin unblocks (access and numbers back)
```

```mermaid
stateDiagram-v2
    [*] --> active_company : master creates (within the companies limit)
    active_company --> archived : master archives (members lose access to it, numbers paused)
    archived --> active_company : master unarchives (within the limit)
```

## Surface

All non-GET routes require `x-sb-csrf: 1` (AD-017) and answer 403 `csrf` without it; every route
except `/setup` and the token routes answers 401 `unauthenticated` without a session. Errors are
`{error: <code>, ...detail}` as in 03-inbox.

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `GET /setup` | - | `{needed: boolean}` | 200 | anyone |
| `POST /setup` | `{code, name, email, password}` | `Me` + session cookie | 201; 400 `invalid_request`; 403 `invalid_code`; 409 `already_set_up`; 422 `weak_password`; 429 `too_many_attempts` | anyone holding the code, only while no super-admin exists |
| `GET /admin/agencies` | - | `[{id, name, slug, status, limits, usage: {companies, numbers, users}, createdAt}]` | 200; 403 `forbidden` | super-admin |
| `POST /admin/agencies` | `{name, slug, limits, masterEmail}` | `{agency, invitation: {id, email, token, expiresAt}}` | 201; 400; 409 `slug_taken`; 403 | super-admin |
| `PATCH /admin/agencies/:id` | `{name?, limits?}` | the agency | 200; 400; 404; 403 | super-admin |
| `POST /admin/agencies/:id/block`, `/unblock` | - | the agency | 200; 404; 403 | super-admin |
| `POST /admin/agencies/:id/invitations` | `{email}` | `{id, email, token, expiresAt}` (master invite) | 201; 400; 404; 403 | super-admin |
| `GET /admin/users?email=` | e-mail (exact, case-insensitive) | `{id, name, email, isSuperAdmin, agencies: [{id, name, roles}]}` | 200; 404; 403 | super-admin |
| `POST /admin/users/:id/password-reset` | - | `{token, expiresAt}` | 201; 404; 403 | super-admin |
| `GET /admin/audit?cursor=` | - | `{items: [{id, at, agency, actorName, action, targetType, targetId, detail}], nextCursor}` | 200; 403 | super-admin |
| `GET /account/companies` | - | `[{id, name, status, timezone, members}]` | 200; 403 | master (all, archived too); company admin (their companies) |
| `POST /account/companies` | `{name}` | the company | 201; 400; 422 `limit_reached`; 403 | master |
| `PATCH /account/companies/:id` | `{name}` | the company | 200; 400; 404; 403 | master |
| `POST /account/companies/:id/archive`, `/unarchive` | - | the company | 200; 404; 422 `limit_reached` (unarchive); 403 | master |
| `GET /account/members` | - | `[{id, name, email, master: boolean, companies: [{id, name, role}]}]` | 200; 403 | master (whole agency); company admin (people of their companies, masters listed without e-mail) |
| `PUT /account/companies/:id/members/:userId` | `{role: 'admin' or 'agent'}` | the membership | 200, 400, 404, 422 `not_in_agency`, 403 `forbidden` | master (any user already in the agency) |
| `DELETE /account/companies/:id/members/:userId` | - | - | 204; 404; 403 | master; company admin (agents of their company) |
| `POST /account/masters/:userId` | - | - | 204; 404; 422 `not_in_agency`; 403 | master |
| `DELETE /account/masters/:userId` | - | - | 204; 404; 409 `last_master`; 403 | master |
| `GET /account/invitations` | - | `[{id, email, role, company, invitedBy, createdAt, expiresAt, state}]` (pending and expired, last 30 days) | 200; 403 | master (all); company admin (their companies) |
| `POST /account/invitations` | `{email, role: 'master', 'admin' or 'agent', companyId?}` | `{id, email, role, companyId, token, expiresAt}` | 201, 400, 404, 409 `already_member`, 422 `limit_reached`, 403 `forbidden` | master; company admin (`agent` in their company only) |
| `DELETE /account/invitations/:id` | - | - | 204; 404; 403 | as above |
| `POST /account/members/:userId/password-reset` | - | `{token, expiresAt}` | 201; 404; 403 | master, for a user only in their agency and not super-admin |
| `GET /account/audit?cursor=` | - | as `/admin/audit`, this agency only | 200; 403 | master |
| `GET /invitations/:token` | - | `{agencyName, companyName, role, email, accountExists, state}` | 200; 404 `not_found` (unknown); 410 `expired` / `used` / `revoked` | anyone with the link |
| `POST /invitations/:token/accept` | `{name, password}` for a new account; nothing with a session of the invited e-mail | `Me` + session cookie | 200; 400; 401 `login_required`; 403 `wrong_account`; 410; 422 `weak_password`, `limit_reached` | anyone with the link |
| `GET /password-resets/:token` | - | `{email}` | 200; 404; 410 | anyone with the link |
| `POST /password-resets/:token` | `{password}` | - | 204; 404; 410; 422 `weak_password` | anyone with the link |
| `PATCH /me` | `{name}` | `Me` | 200, 400, 401 `unauthenticated` | any logged-in user |
| `POST /me/password` | `{currentPassword, newPassword}` | - | 204, 401 `unauthenticated`, 403 `invalid_credentials`, 422 `weak_password` | any logged-in user |
| `POST /numbers` (exists) | as today | as today | 201, 422 `limit_reached`, 403 `forbidden`, 404, 401 | company admin or master, as today |

`GET /me` gains `isSuperAdmin` and `canManageTeam` (master, or admin of at least one company).

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. `invitations` | `id uuid pk, agency_id uuid not null fk agencies cascade, company_id uuid null (fk (company_id, agency_id) companies cascade), email text not null, role text not null check in ('master','admin','agent'), check ((role = 'master') = (company_id is null)), token_hash bytea not null unique, invited_by uuid null fk users set null, created_at, expires_at timestamptz not null, accepted_at, accepted_user_id uuid null fk users set null, revoked_at`; token = 32 random bytes base64url, stored as SHA-256; 7 days; forced RLS: `agency_id = app_current_agency() AND ((company_id IS NULL AND app_all_companies()) OR (company_id IS NOT NULL AND app_company_visible(company_id)))` | an invitation table without company (invite into the agency, then place by hand): a company admin could not bring their own team; e-mailed magic codes: needs an e-mail service |
| 2. `password_resets` | instance-level like `user_sessions` (no `agency_id`, no RLS): `id, user_id fk users cascade, token_hash bytea unique, created_by uuid null fk users set null, created_at, expires_at (24 h), used_at`; using one ends every session of the user and every other open reset | resetting to a generated password shown to the master: the master would know the user's password |
| 3. `agencies.limits` shape | `{"companies"?: int >= 0, "numbers"?: int >= 0, "users"?: int >= 0}`; absent key = no limit; companies count active companies, numbers count every `wa_numbers` row of the agency, users count distinct users with any membership in the agency plus pending unexpired invitations for e-mails not yet in it | a limits table: three integers do not need one; counting connected numbers only: a disconnected number can be reconnected at any time |
| 4. `audit_log` | `id uuid pk, agency_id uuid null fk agencies cascade, company_id uuid null, actor_user_id uuid null fk users set null, actor_name text not null, action text not null, target_type text not null, target_id uuid null, detail jsonb not null default '{}', created_at`; index `(agency_id, created_at desc, id)`; forced RLS: `USING (agency_id = app_current_agency() AND (company_id IS NULL OR app_company_visible(company_id)))`, `WITH CHECK ((agency_id IS NULL AND company_id IS NULL) OR (agency_id = app_current_agency() AND (company_id IS NULL OR app_company_visible(company_id))))`, so the runtime role may insert an instance row (a login with no agency) but reads only its agency's; instance rows are read only through the owner; actions named `<entity>.<verb>` (`setup.completed`, `agency.created`, `agency.updated`, `agency.blocked`, `agency.unblocked`, `company.created`, `company.renamed`, `company.archived`, `company.unarchived`, `invitation.created`, `invitation.revoked`, `invitation.accepted`, `member.role_changed`, `member.removed`, `master.added`, `master.removed`, `password_reset.created`, `password_reset.used`, `user.login`, `number.created`); append-only: the runtime role gets no UPDATE or DELETE on it | logging to files: not queryable per agency, lost with the container; one table per event kind: every new event a migration |
| 5. `app_all_companies()` SQL function and the manage scope | `current_setting('app.company_ids', true) = '*'`; account routes of a master run `withTenant({agencyId, companyIds: '*'})` so archived companies stay manageable (inbox routes keep the explicit list, AD-018) | the explicit active list for masters here too: a master could never see or unarchive an archived company |
| 7. `agency_usage(agency uuid, email text)` and `user_outside_agency(target uuid, agency uuid)` | both `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`, `EXECUTE` granted to `superbaileys_app` in `ensureAppRole`; `agency_usage` returns `(companies int /* active */, numbers int /* every row */, users int /* distinct members */, pending int /* pending unexpired invitations for e-mails not in the agency */, email_in_agency boolean)`; `user_outside_agency` is true when the user is super-admin or has an `agency_members`/`company_members` row of another agency, whatever its status | counting through the caller's RLS view: a company admin sees only their companies, a master only active ones (break C1, H1); the owner connection in every account route: widens what a bug in those routes can reach |
| 6. `wa_numbers_to_run()` replaced | adds `JOIN agencies a ... WHERE a.status = 'active'` and `JOIN companies c ... WHERE c.status = 'active'`; same signature and grant | a desired_state write on block: unblock could not tell which numbers were running before |

- Nothing else in this change is hard to reverse

## Criteria

### S1: first install creates the super-admin, who creates an agency and invites its master (P1)

The thinnest path: fresh install -> setup code in the log -> super-admin -> agency -> master invite link -> master accepts and lands in the panel.

**Acceptance Criteria**

1. WHEN the api boots and no super-admin exists and `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` are not both set THEN it SHALL store a new random setup code (20 characters from an unambiguous alphabet) as its SHA-256 in Redis key `setup:code` and log once `first-install: open /setup and enter the setup code <code>`; WHEN a super-admin exists THEN it SHALL delete the key and log nothing about setup
2. WHEN `POST /setup` gets the right code, a name, an e-mail and a password of at least 12 characters while no super-admin exists THEN the api SHALL create the super-admin (`is_super_admin = true`) in one owner transaction under the bootstrap advisory lock, delete the code, write `audit_log` `setup.completed` (agency null), set the session cookie and answer 201 with `Me`
   - wrong code -> 403 `invalid_code`; 11-character password -> 422 `weak_password`; a super-admin already exists (also: two requests at once, the second) -> 409 `already_set_up`; 10 wrong codes from one IP in 15 minutes -> 429 `too_many_attempts`; the code never appears in a log line other than the boot line
3. WHEN a logged-in user who is not super-admin calls any `/admin/*` route THEN the api SHALL answer 403 `forbidden` before touching the owner connection; a user whose `is_super_admin` was turned off since login SHALL get 403 on the next request
4. WHEN the super-admin opens `/admin` THEN the page SHALL list every agency with name, slug, status ("Ativa" / "Bloqueada"), and usage against limits for companies, numbers and users (e.g. "3 / 5", "2 / sem limite"), ordered by name; with no agency it SHALL show "Nenhuma agência ainda" and the create form
5. WHEN the super-admin creates an agency with name, slug (2-60 of `a-z 0-9 -`, prefilled from the name), optional limits and the first master's e-mail THEN the api SHALL create the agency and a `master` invitation in one transaction, write `agency.created` and `invitation.created`, and the page SHALL show the invite link `<origin>/invite/<token>` once with a "Copiar link" button and the note "Este link vale por 7 dias e só aparece agora."
   - slug in use -> 409 `slug_taken`, the form says "Este identificador já está em uso"; limits blank -> `{}`; limit `0` -> allowed (nothing more of that kind can be created)
6. WHEN an invitee opens `/invite/<token>` of a pending invitation for an e-mail with no account THEN the page SHALL show the agency (and company) name, the role in Portuguese ("Master da agência", "Admin da empresa", "Atendente"), the e-mail (not editable), and name and password fields; WHEN they submit a name and a password of at least 12 characters THEN the api SHALL create the user with that e-mail, add the membership, mark the invitation accepted, write `invitation.accepted`, open a session and the browser SHALL land on `/`
7. WHEN `GET /me` is called THEN it SHALL include `isSuperAdmin` and `canManageTeam`; the top bar SHALL show "Equipe" when `canManageTeam` and "Admin" when `isSuperAdmin`; WHEN a super-admin with no agency opens `/` THEN they SHALL be sent to `/admin`; WHEN a user with no agency or company opens `/` THEN they SHALL see "Você ainda não tem acesso a nenhuma empresa. Peça um convite ao responsável pela sua agência." and "Sair"
8. WHEN the setup page is opened while `GET /setup` says `needed: false` THEN it SHALL redirect to `/login`; WHEN the login page loads while `needed: true` THEN it SHALL show a link "Primeira instalação? Configure o super-admin" to `/setup`

### S2: the super-admin runs agencies: limits, block and unblock (P1)

**Acceptance Criteria**

9. WHEN the super-admin edits an agency's name or limits THEN the api SHALL save them and write `agency.updated` with the old and new values in `detail`; lowering a limit below current usage SHALL remove nothing and only stop new items
10. WHEN the super-admin blocks an agency (the page asks "Bloquear <nome>? As pessoas da agência perdem o acesso e os números de WhatsApp ficam pausados até o desbloqueio.") THEN its status SHALL be `blocked`, `agency.blocked` SHALL be written, every member's next request SHALL no longer see that agency (AD-018), and `wa_numbers_to_run()` SHALL stop listing its numbers so the gateway stops their sessions without logging out or wiping keys
11. WHEN the super-admin unblocks it THEN status SHALL be `active`, `agency.unblocked` written, and its numbers whose `desired_state` is not `stopped` SHALL be listed again by `wa_numbers_to_run()`, with their `wa_auth_keys` rows untouched
    - agency blocked with 2 numbers `running` and 1 `stopped` -> 0 listed; after unblock -> the 2 listed, keys count unchanged
12. WHEN the super-admin creates a new master link for an agency THEN the api SHALL revoke the pending master invitations for that e-mail in that agency and return the new token, shown once as in criterion 5

### S3: limits (P1)

**Acceptance Criteria**

13. IF a master creates or unarchives a company while the agency's active companies already equal `limits.companies` THEN the api SHALL answer 422 `limit_reached` `{limit: 'companies', max}` and change nothing; the page SHALL say "Limite de empresas atingido (<max>). Fale com o administrador da plataforma."
14. IF a company admin or master adds a number while the agency's numbers (every row, archived companies and other admins' companies included) already equal `limits.numbers` THEN `POST /numbers` SHALL answer 422 `limit_reached` `{limit: 'numbers', max}` and the numbers page SHALL say "Limite de números atingido (<max>). Fale com o administrador da plataforma."
15. IF an invitation is created for an e-mail not yet in the agency (by `agency_usage`, whatever companies the caller sees) while users in the agency plus pending unexpired invitations for other e-mails not in it already equal `limits.users` THEN the api SHALL answer 422 `limit_reached` `{limit: 'users', max}`; IF on acceptance the invitee is new to the agency and the agency's users already equal the limit THEN 422 `limit_reached` and the invitation stays pending
    - limit 3, 2 users + 1 pending invite -> a 4th invite 422; inviting a user already in the agency to another company -> allowed at the limit; a company admin of X inviting someone who is only in company Y -> counted as in the agency, allowed at the limit
16. WHEN two requests that each fit under a limit alone run at once THEN only one SHALL succeed (agency row locked `FOR UPDATE` before counting)

### S4: the master runs companies and the team (P1)

**Acceptance Criteria**

17. WHEN a master opens "Equipe" THEN the page SHALL show tabs "Empresas", "Pessoas", "Convites" and "Auditoria"; "Empresas" SHALL list every company of the agency, active first then archived, by name, with its member count; "Nova empresa" SHALL create one with a name (1-80 characters) and write `company.created`; "Renomear" SHALL save a new name and write `company.renamed`
18. WHEN a master archives a company (the page asks "Arquivar <nome>? Os atendentes perdem o acesso a ela e os números ficam pausados.") THEN its status SHALL be `archived`, `company.archived` written, its conversations SHALL drop out of every inbox (AD-018), its numbers SHALL drop out of `wa_numbers_to_run()`; "Desarquivar" SHALL reverse it within the companies limit and write `company.unarchived`
19. WHEN a master opens "Pessoas" THEN the page SHALL list every user of the agency (masters and company members) by name with e-mail, "Master" when master, and each company with its role; "Convidar" SHALL take an e-mail, a role ("Master da agência", "Admin da empresa", "Atendente") and, unless master, a company, and SHALL show the link once as in criterion 5; WHEN the e-mail already has that exact access THEN 409 `already_member` and "Essa pessoa já tem esse acesso."
20. IF any `/account/*` route is called by a user who is neither master nor admin of a company of their active agency THEN it SHALL answer 403 `forbidden`; IF an id belongs to another agency THEN 404 `not_found`
    - an agent -> 403; a master of agency A with a company id of agency B -> 404; an invitation id of agency B -> 404
21. WHEN a master (only a master, PO Q6) changes a person's role in a company ("Admin da empresa" / "Atendente") or adds a person already in the agency to another company THEN the membership SHALL be upserted and `member.role_changed` written; IF the user is not in the agency THEN 422 `not_in_agency`
22. WHEN a company admin opens "Equipe" THEN the page SHALL show only "Pessoas" and "Convites" for the companies they admin: members of those companies (masters shown by name and "Master", admins shown without actions); they SHALL be able to invite only "Atendente" to those companies (the role picker offers no other role), remove agents there and revoke or renew agent invitations there, and SHALL get 403 `forbidden` for an `admin` or `master` invitation, any change to an admin or a master (themselves included), and anything in another company (PO Q6)
   - admin invites `agent` to their company -> 201; `admin` -> 403; removes an agent -> 204; demotes another admin -> 403; promotes an agent to admin -> 403; revokes an admin invitation made by a master -> 403
23. WHEN a master makes a person master ("Tornar master") THEN `agency_members` SHALL gain the row and `master.added` be written; WHEN a master removes a master THEN the row SHALL be deleted and `master.removed` written; IF it is the agency's last master THEN 409 `last_master` and "A agência precisa de pelo menos um master."
24. WHEN a person is removed from a company ("Remover da empresa", confirmed) THEN the membership SHALL be deleted, `member.removed` written, and every open conversation of that company owned by them SHALL become `waiting` with no owner and a `release` history line by the remover, in the same transaction, with a realtime `conversation` event per conversation
    - 2 open conversations owned in company X, 1 in company Y -> the 2 in X waiting, the one in Y unchanged; a resolved conversation they once owned -> unchanged

### S5: invitations end to end (P1)

**Acceptance Criteria**

25. IF an invitation token is unknown THEN `GET` and accept SHALL answer 404 `not_found`; IF it is expired, accepted or revoked THEN 410 with `expired`, `used` or `revoked`, and the page SHALL say "Este convite expirou, já foi usado ou foi cancelado. Peça um novo a quem convidou você."
    - created 7 days minus 1 minute ago -> valid; 7 days ago -> 410 `expired`
26. WHEN an invitation's e-mail already has an account THEN the invite page SHALL ask the person to log in ("Você já tem uma conta. Entre para aceitar."), return to the invite after login, and accept with one button "Aceitar convite"; IF the logged-in account's e-mail differs from the invitation's THEN accept SHALL answer 403 `wrong_account` and the page SHALL say "Este convite é para <e-mail>. Saia e entre com essa conta."
27. WHEN two accepts of the same token run at once THEN exactly one SHALL succeed and the other SHALL get 410 `used`; the membership SHALL exist once
28. WHEN a master, or a company admin for an agent invitation of their company, revokes a pending invitation ("Cancelar convite") THEN `revoked_at` SHALL be set and `invitation.revoked` written; "Convites" SHALL list pending ones with e-mail, role, company, who invited and when it expires, and expired ones of the last 30 days marked "Expirado" with "Gerar novo link"
29. WHEN an accepted invitation is for an e-mail already in the agency and the role is `master` THEN `agency_members` SHALL gain the row; for `admin`/`agent` the company membership SHALL be upserted to that role

### S6: passwords and profile (P2)

**Acceptance Criteria**

30. WHEN the super-admin, or a master for a user for whom `user_outside_agency` is false, creates a reset link THEN the api SHALL store it (24 h, single use), write `password_reset.created`, and show the link `<origin>/reset/<token>` once; otherwise a master SHALL get 403 `forbidden` (- also a member of a blocked agency B or of an archived company of B -> 403); WHEN the person sets a password of at least 12 characters there THEN it SHALL be saved, every session and every other reset of the user SHALL end, `password_reset.used` written, and the page SHALL send them to `/login` with "Senha alterada. Entre com a nova senha."
31. WHEN a logged-in user opens "Meu perfil" (from their name in the top bar) THEN they SHALL be able to change their name (1-80 characters) and their password (current password required, new one at least 12 characters); a password change SHALL end every other session of the user and keep the current one; a wrong current password SHALL answer 403 `invalid_credentials` and count toward the login throttle

### S7: audit log (P2)

**Acceptance Criteria**

32. WHEN any action of door 4 succeeds THEN exactly one `audit_log` row SHALL be written in the same transaction with the actor's id and name, the agency (null for instance events), the company when there is one, the target and a `detail` without tokens, codes or passwords; a successful login SHALL write `user.login` with the agency the session lands on, under that agency's tenant scope, or as an instance row when none (a super-admin with no agency logs in and the row is written)
33. WHEN a master opens "Auditoria" THEN the page SHALL list the agency's rows newest first, 50 at a time with "Carregar mais", each as date and time (America/Sao_Paulo), who, and a Portuguese sentence (e.g. "Ana convidou bruno@ex.com como Atendente em Loja Centro"); a company admin and an agent SHALL get 403; WHEN the super-admin opens "Auditoria" in `/admin` THEN they SHALL see every row of the instance the same way, with the agency name
34. The runtime database role SHALL be unable to update or delete `audit_log` rows (a test tries both and expects a permission error), and `ensureAppRole` SHALL not grant them back on boot

### S8: the panel reaches every route, and the super-admin stays out of inboxes (P1)

**Acceptance Criteria**

35. WHEN the browser sends `PATCH`, `PUT` or `DELETE` to `/api/<path>` THEN the web proxy SHALL forward it with its body and the CSRF header to the api, as it does for `POST`
   - `DELETE /api/account/invitations/<id>` -> reaches the api, 204; `PATCH /api/me` -> 200

36. WHILE the super-admin is not a member of an agency the api SHALL show them none of its conversations, contacts, numbers or media: `GET /conversations` -> empty list, `GET /conversations/<id of that agency>` -> 404, `GET /numbers` -> empty list (PO Q11)

## Out of scope

| Excluded | Why |
| --- | --- |
| White-label (agency domain, app name, logo, colours on login and panel) | AD-022 allows it as a short feature right after this one; it needs custom domains through Dokploy/Traefik and its own break round (Q1) |
| Sending e-mail (invitations, resets) | needs an SMTP or e-mail service, a new dependency and possibly a paid one; links are copied by the inviter (Q2) |
| Self-service "esqueci minha senha" | needs e-mail; the super-admin or a master creates a reset link (criterion 30) |
| Deleting agencies, companies or users for good | irreversible, and LGPD deletion has its own backlog item; archive and block cover the MVP |
| Two-factor login, SSO | not in the vision's MVP |
| Super-admin seeing an agency's conversations | privacy: the super-admin enters an agency only by being invited into it like anyone else |
| Queues/departments and "filas em que atua" on `company_members` | Inbox v2 backlog item |
| Audit retention and export | no requirement yet; rows are small |
| Changing a user's e-mail | identity of the account and of invitations; the CLI can still recreate |
| A company admin demoting themselves or leaving a company | PO Q6 made it optional ("só se for fácil"); it needs a last-admin rule; a master can do it |
| The operator CLI (`pnpm accounts`) | stays as it is, for scripts and recovery; it bypasses limits on purpose (operator) |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Q1 white-label in this feature or the next | next feature (06), right after this one | keeps this feature reviewable; AD-022 allows either | y |
| Q2 how invitations reach people | a link shown once to the inviter, no e-mail | no new service, no cost, works self-hosted | y |
| Q3 invitation and reset lifetimes | invite 7 days, reset 24 h, single use | common practice | y |
| Q4 blocking an agency and archiving a company pause its WhatsApp numbers | yes, resumed on unblock/unarchive, keys kept | a blocked agency should not keep using the instance; an archived client should not keep receiving | y |
| Q5 what counts toward limits | companies: active; numbers: every number; users: distinct people plus pending invites | Landing door 3 | y |
| Q6 who manages whom | master everything in the agency; company admin only agents (invite, remove, revoke) of their companies; agents nothing | PO Q6: the vision gives the admin "convidar atendentes" | y |
| Q7 first-install wizard secured by a code in the api log | yes; env variables keep working | anyone who reaches the instance first could claim it otherwise | y |
| Q8 password resets by masters | only for users wholly inside their agency; super-admin for anyone | protects people who belong to several agencies | y |
| Q9 what the audit log records and who reads it | the door 4 actions plus logins; masters read their agency, the super-admin all | vision `audit_log` | y |
| Q10 removed member's open conversations | go back to waiting in that company | otherwise they stay locked to someone who cannot answer | y |

**Open questions:** none - all resolved or logged above (product-owner proxy, 2026-12-20).

## Answers

- Q1 white-label: "Aceito o padrão. O White-label fica numa feature própria, a 06, logo depois desta. Nenhuma outra feature entra entre as duas [...] O campo \"marca\" de `agencies` não entra agora. Ele nasce na 06." - Out of scope; AD-023
- Q2 invitations: "Aceito. O convite é um link mostrado uma única vez para quem convidou, sem e-mail." - criteria 5, 19; Out of scope
- Q3 lifetimes: "Aceito. O convite vale 7 dias e o reset vale 24 h, e os dois são de uso único. Gerar um novo link revoga o anterior para o mesmo e-mail e o mesmo destino, como no critério 12." - criteria 12, 25, 28, 30
- Q4 pause numbers: "Aceito. Bloquear a agência ou arquivar a empresa pausa os números. As chaves ficam guardadas, não há logout no WhatsApp, e tudo volta ao desbloquear ou desarquivar." - criteria 10, 11, 18
- Q5 limits: "Aceito. [...] empresas: só as ativas; números: todos; usuários: pessoas distintas mais os convites pendentes e não expirados." - criteria 13-16, door 3
- Q6 who manages whom: "Mudo. A visão dá ao Admin da empresa \"convidar atendentes\", não admins. [...] Admin da empresa: convida apenas Atendentes nas suas empresas. Também pode remover Atendentes de lá e reenviar ou cancelar os convites de Atendente. Não pode criar, promover, rebaixar nem remover outro admin, e não age sobre masters. Ele mesmo pode se rebaixar ou sair, desde que não seja o último admin; aí a regra vale só se for fácil, sem bloquear a entrega. Master: só o master cria, promove e rebaixa admins. Erros: admin tentando convidar com `role: 'admin'`, ou mexer em quem é admin, recebe 403 `forbidden`. No painel: para o admin, o seletor de papel não oferece \"Admin da empresa\"." - criteria 21, 22, 28; Must never; the optional self-demotion is left out (it would need a last-admin rule), see Out of scope
- Q7 setup: "Aceito. O assistente de primeira instalação exige um código que aparece só no log da api, e as variáveis de ambiente continuam valendo." - criteria 1, 2, 8
- Q8 resets by masters: "Aceito. O master só gera reset para quem está inteiramente dentro da sua agência e não é super-admin. O super-admin gera para qualquer pessoa." - criterion 30
- Q9 audit: "Aceito. O log registra as ações da porta 4 e os logins. Os masters leem o da própria agência e o super-admin lê tudo. A \"atribuição\" [...] já fica no histórico da conversa (03-inbox)." - criteria 32-34
- Q10 removed member: "Aceito. As conversas abertas da pessoa removida, naquela empresa, voltam para \"aguardando\", com uma linha no histórico, na mesma transação." - criterion 24
- Q11 must never: "Aceito a lista `## Must never` e acrescento três linhas" (admin vs admins; block/archive never logs out or deletes; super-admin never sees inboxes) - Must never rows, criteria 11, 22, 36
- Q12 missing: "Nada além do que já está acima." - Out of scope (nothing added)

## Differences from the source

None - no binding capture; the vision doc is text and this plan follows it.

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding for scope and roles - MVP items 1-3, roles table, `audit_log`, first-install wizard
- `.specs/STATE.md` AD-003, AD-009, AD-017, AD-018, AD-022 - binding - tenancy, gateway intent, session, order
