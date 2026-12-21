# Accounts security fixes

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: changes 1-5 in section 2 must be in the plan before the build (confirmation copy, self audit sentences, `last_admin` error text, Assumptions table fixed with rows for Q3 and Q7 copy, the 05 Q6 quote as source of S2), and the Q7 last-admin text replaces the proposed one" - conditions carried by criteria 11, 12, 13, 14, 19, the Must never table, Assumptions and Sources - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at a460280
**Fix pass:** done - F1 the password change takes its attempt before checking (INCR first, a right password gives it back), so a burst of 50 at once checks exactly 10 (api test); F2 `setCompanyStatus` locks the agency before the company, the order `acceptInvitation` takes, so an unarchive and an accept never deadlock (db test with NOWAIT); notes left open in `review.md`
**Side effects check:** all 18 rows walked against `70d5869..HEAD` - applied: audit sentence (`detail.self` variants of `member.role_changed` / `member.removed`, `audit-sentences.test.ts`), access (403 outside an admin's companies, 409 refusals, self-service only downwards; db tests with two companies and two agencies, api tests), error texts (`agency_blocked`, `company_archived`, `last_admin` in `accountErrorText`, unit-tested), screen and control (own-row controls with confirmation, tab change clears the error, invite page shows the codes through `accountErrorText`; `e2e/tests/team.spec.ts` at 1280x800 and 390x844), copy (PO-approved Portuguese), logs (one warning removed, `boot.test.ts`), docs, decisions (AD-048), deploy (checked after merge); not applicable: tenant isolation, queue, realtime (`removeMember` already publishes released conversations), env var, migration, dependency, WhatsApp behaviour, contact data, paid service - gaps found and fixed: the 01 boot test asserted the removed warning (claim changed with criterion 18); two 05 tests asserted 404 for a sibling company and 403 for an admin removing themselves (claims changed with criteria 8, 9, 14)
**Docs check:** re-read README (Accounts and access, First conversation), `docs/decisions.md`, `.specs/STATE.md`, `apps/api/AGENTS.md`, `packages/db/AGENTS.md`, `apps/web/AGENTS.md`, `e2e/AGENTS.md` - updated README (password-change lock, admin step-down/leave, invitations into blocked or archived targets), STATE and decisions (AD-048), e2e AGENTS (team spec); `pnpm docs:check` green
**Settled build note:** S1-S3 were built in one pass and land in one commit naming all three slices; each slice's criteria have their own tests
**Break the plan:** round 1 - critical: 0 - high: 3 - H1 an outsider failing logins for the e-mail would have blocked the owner's password change (the only self-service way to end a stolen session): the change now uses its own per-session counter, a Must never row added (criterion 1); H2 two admins leaving at once deadlocked (each held its own member row) and got a 500: every self-service path locks the company row first (criterion 14, Must never); H3 criterion 1 named 5 where the limit is `THROTTLE.perIpEmail` = 10: fixed to name the constant, the login limit is unchanged; the archive-vs-accept race it noted is closed by locking the company row in `acceptInvitation`

## Problem

Accounts and access (05-accounts) shipped with review notes that were left open
(`.specs/features/05-accounts/review.md`, Notes):

- `POST /me/password` adds to the login throttle on a wrong current password but never checks it,
  so anyone holding a session (a stolen cookie, an unlocked computer) can guess the current
  password without limit, and with it take over the account's e-mail login.
- An invitation into a blocked agency or an archived company can still be accepted: the account
  and the membership are created, and the invitee lands on "Sem acesso" with no explanation. A
  master who archived a company to cut it off finds new people joining it.
- A company admin who invites into a sibling company of the same agency gets 404 `not_found`
  where 05 criterion 22 promises 403 `forbidden`; the same holds for removing someone there.
- The super-admin "Pessoas" lookup shows raw role codes ("Agência Alfa (agent); Beta (master)").
- An error line on "Equipe" (e.g. "Limite de usuários atingido") stays on screen after switching tabs.
- On a fresh install the api still logs the old "no super-admin exists: set SUPERADMIN_EMAIL…"
  warning next to the `first-install` line, which points the operator at the wrong path.
- A company admin cannot step down to agent or leave a company, even when another admin stays
  (05 PO Q6 forbade any change to their own role); only a master can do it for them.

Evidence: Backlog item `contasv2` (Renato's dashboard), ingest scope of 2026-12-21: security first
(1) password change respects the login throttle, (2) refuse accepting an invitation into a
blocked agency or archived company, (3) sibling company invitation answers 403; then readable roles
in the super-admin "Pessoas", clear the Equipe error line on tab switch, drop the old
`SUPERADMIN_EMAIL` warning when setup is pending, and a company admin demoting themselves or
leaving without leaving the company with no admin (optional, PO Q6). No screen redesign here.

When this ships: password guessing through the profile page stops at the login throttle, nobody
joins a blocked agency or an archived company, a company admin gets a clear 403 outside their
companies, and the small account screens read correctly.

## Must never

| Must never                                                                                                          | Mechanism                                                                                                                                                                                                  | Criterion  |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Someone with a session guesses the current password without limit                                                   | `POST /me/password` checks a per-session failure counter before verifying, answers 429, and keeps feeding `recordFailure`                                                                                  | 1, 2       |
| An outsider stops the owner from rotating a password (which ends a stolen session) by failing logins for the e-mail | the password change does not read the login keys (`auth:fail:ip:*`, `auth:fail:email:*`), only its own per-session key (break H1)                                                                          | 1          |
| A person joins a blocked agency or an archived company through an invitation                                        | `acceptInvitation` reads the agency (locked) and the company (locked `FOR UPDATE`, as `setCompanyStatus` does) and throws before any user or membership is written                                         | 4, 5, 6    |
| A refused accept burns the invitation                                                                               | the throw happens before `acceptedAt` is set, in the same transaction, so the row stays pending                                                                                                            | 6          |
| A company admin learns whether a company id exists outside their companies                                          | the admin check runs before any lookup and answers the same 403 for every id the admin does not admin                                                                                                      | 8, 9       |
| A company is left with no admin by its own admin stepping down or leaving                                           | the company row is locked `FOR UPDATE` first on every self-service path (one common lock, no deadlock; break H2), then the other admins are counted in the same transaction; refused with 409 `last_admin` | 12, 13, 14 |
| A company admin's own step-down or leave writes a misleading audit sentence                                         | self variants of `member.role_changed` and `member.removed` in `auditSentence` when the actor is the target (PO Q5)                                                                                        | 19         |
| A company admin changes another person's role or an admin removes another admin                                     | the self-service branch applies only when `userId` is the caller and the role goes down; everything else keeps 05's 403                                                                                    | 15         |

## External behavior

None - no third party is touched: Postgres, Redis and the panel only.

## Shape

Reuses the login throttle of `session.ts`, the account rules in `packages/db/src/accounts.ts`
(shared by the api and the `pnpm accounts` CLI) and the role labels in `apps/web/lib/accounts.ts`;
nothing new is built beside them. Every rule that changes an outcome runs in
`packages/db/src/accounts.ts` or `apps/api/src` (db and api tests), and the wording in
`apps/web/lib/accounts.ts` (web unit tests).

1. profile "Trocar senha" -> `POST /me/password` (exists) - per-session failure counter first (429), then `verifyPassword`, `recordFailure` on a miss, `changeOwnPassword` on a hit
2. invite page -> `GET /invitations/:token` and `POST .../accept` (exists) -> `viewInvitation` / `acceptInvitation` (exists) - read agency and company status; blocked or archived throws 409 before anything is written
3. Equipe "Convidar" / "Remover da empresa" -> `createInvitation` / `removeMember` (exists) - an admin naming a company they do not admin gets 403 before any read
4. Equipe own row "Passar para atendente" / "Sair da empresa" -> `PUT` / `DELETE /account/companies/:id/members/:userId` (exists) -> `setMemberRole` / `removeMember` (exists) - self-service branch: lock the company row first, count the other admins, refuse the last one with 409 `last_admin`
5. super-admin "Pessoas" lookup -> `rolesText` (new, `apps/web/lib/accounts.ts`) renders labels
6. Equipe tabs -> the runner's error is cleared on every tab change
7. api boot (`main.ts`, exists) - no `SUPERADMIN_EMAIL` warning; the `first-install` line stays

```mermaid
flowchart LR
    P["1. POST /me/password"] --> T{"isThrottled"}
    T -- yes --> R429["429 too_many_attempts"]
    T -- no --> V["verifyPassword, recordFailure"]
    I["2. viewInvitation / acceptInvitation"] --> S{"agency blocked or company archived?"}
    S -- yes --> R409["409, invitation stays pending"]
    E["3. createInvitation / removeMember"] --> C{"admin of the company?"}
    C -- no --> R403["403 forbidden"]
    O["4. setMemberRole / removeMember on self"] --> L{"another admin left? rows locked"}
    L -- no --> RL["409 last_admin"]
    W["5. rolesText"]
    X["6. Equipe tabs"]
    Y["7. main.ts boot log"]
    O2["4. PUT / DELETE /account/companies/:id/members/:userId"] --> O
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | 05 PO Q6 "a company admin cannot change their own admin role" now allows stepping down or leaving while another admin of that company stays (AD-048)                                                                                                                         |
| domain      | AD-018 "an invisible id answers 404": in account management a company admin naming a company they do not admin gets 403 whatever the id (AD-048)                                                                                                                             |
| stored data | nothing to migrate - no schema change                                                                                                                                                                                                                                        |
| readers     | invite page shows the two new codes; Equipe shows the two self-service controls; profile shows the existing "too many attempts" text                                                                                                                                         |
| shared code | `acceptInvitation`, `viewInvitation`, `createInvitation`, `removeMember`, `setMemberRole` change - callers (`grep -rln` over `apps packages`): only `apps/api/src/accounts-routes.ts` (the CLI uses `insertInvitation` and `upsertCompanyMember`, unchanged) - criteria 1-15 |

States: none - agency `active|blocked` and company `active|archived` are read, not moved.

```mermaid
erDiagram
    agencies ||--o{ companies : "has"
    agencies ||--o{ invitations : "invites into"
    companies ||--o{ invitations : "invites into"
    companies ||--o{ company_members : "has"
    users ||--o{ company_members : "holds"
```

New: nothing - reads `agencies.status`, `companies.status`; writes only existing rows of `company_members`, `invitations`, `audit_log`.

## Surface

| Route                                           | In        | Out       | Status                                                                                             | Who                              |
| ----------------------------------------------- | --------- | --------- | -------------------------------------------------------------------------------------------------- | -------------------------------- |
| `POST /me/password`                             | unchanged | unchanged | adds `429 too_many_attempts`; `401` without a session (existing)                                   | any session                      |
| `GET /invitations/:token`                       | unchanged | unchanged | adds `409 agency_blocked`, `409 company_archived`                                                  | anyone with the token            |
| `POST /invitations/:token/accept`               | unchanged | unchanged | adds `409 agency_blocked`, `409 company_archived`                                                  | anyone with the token            |
| `PUT /account/companies/:id/members/:userId`    | `{role}`  | unchanged | a company admin on themselves with `agent`: 200 or `409 last_admin`; else unchanged (403)          | master; company admin on own row |
| `DELETE /account/companies/:id/members/:userId` | none      | unchanged | a company admin on themselves: 204 or `409 last_admin`; a company they do not admin: 403 (was 404) | master; company admin            |
| `POST /account/invitations`                     | unchanged | unchanged | a company they do not admin: 403 (was 404 for invisible ids)                                       | master; company admin            |

## Landing

None - no schema, dependency or consumed contract changes; new error codes are additive and the
self-service rule is a reversible code path (recorded as AD-048 so later account work follows it).

## Criteria

### S1: The security fixes (P1)

A password guesser is stopped, nobody joins a blocked agency or archived company, and an admin
gets 403 outside their companies.

**Acceptance Criteria**

1. IF the session has had `THROTTLE.perIpEmail` (10) wrong current passwords within `THROTTLE.windowS` (15 min) THEN `POST /me/password` SHALL answer 429 `too_many_attempts` without checking the password and without changing it; the counter is per session (`auth:fail:pw:<sessionId>`), so failed logins for the same e-mail from elsewhere never block the owner's password change (break H1)
   - 10 wrong current passwords in one session → the 11th request, even with the right current password, is 429 and the password is unchanged; another session of the same user, or 30 failed `/auth/login` for the e-mail, → the change still works
2. WHEN `POST /me/password` gets a wrong current password THEN it SHALL still answer 403 `invalid_credentials` and count one failure (existing), so those failures also throttle `/auth/login` for that e-mail
3. WHEN the profile page gets 429 from the password change THEN it SHALL show the existing `too_many_attempts` text of `accountErrorText`
4. IF the invitation's agency is `blocked` THEN `GET /invitations/:token` and `POST /invitations/:token/accept` SHALL answer 409 `agency_blocked`
   - master invitation and company invitation alike; new account and existing account alike
5. IF the invitation names a company whose status is `archived` THEN both routes SHALL answer 409 `company_archived` (agency blocked wins when both hold)
6. WHEN an accept is refused by criterion 4 or 5 THEN no user, membership or audit row SHALL be written and the invitation SHALL stay pending, so it can be accepted after the agency is unblocked or the company unarchived (while it has not expired)
7. WHEN the invite page gets `agency_blocked` or `company_archived` THEN it SHALL show "Este convite não pode ser aceito agora porque a agência está bloqueada. Fale com quem convidou você." or "Este convite não pode ser aceito agora porque a empresa foi arquivada. Fale com quem convidou você." instead of the form
8. IF a company admin (not master) invites into a company id they do not admin THEN `POST /account/invitations` SHALL answer 403 `forbidden`
   - a sibling company of the same agency → 403; another agency's company → 403; a random uuid → 403
9. IF a company admin (not master) removes a member of a company they do not admin THEN `DELETE /account/companies/:id/members/:userId` SHALL answer 403 `forbidden`
   - sibling company → 403 (was 404); random uuid → 403
10. WHERE the caller is a master THEN criteria 8 and 9 SHALL not change: a company of another agency or an unknown id still answers 404 `not_found`

### S2: Admin steps down or leaves (P2)

A company admin can hand their admin role back or leave a company, never leaving it with no admin.

**Acceptance Criteria**

11. WHEN a company admin opens "Equipe" › "Pessoas" THEN their own row SHALL show, for each company they admin, "Passar para atendente" (confirmation `Passar para atendente em <empresa>? Você deixa de gerenciar a equipe dessa empresa.`, button "Passar para atendente") and "Sair da empresa" (confirmation `Sair de <empresa>? Você perde o acesso a essa empresa, e as conversas que você atende lá voltam para a fila.`, button "Sair"), and no such control on anyone else's admin row
12. WHEN a company admin confirms "Passar para atendente" for a company where at least one other person has the admin role THEN `PUT /account/companies/:id/members/<self>` with `agent` SHALL answer 200, set their role there to agent and write `member.role_changed`; the page SHALL reload their access (they no longer see that company's management)
13. WHEN a company admin confirms "Sair da empresa" for a company where at least one other person has the admin role THEN `DELETE /account/companies/:id/members/<self>` SHALL answer 204, remove the membership, release their open conversations there to the queue (existing) and write `member.removed`; the page SHALL reload their access
14. IF no other person has the admin role in that company THEN both SHALL answer 409 `last_admin` and change nothing; the page SHALL show "Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro." (`accountErrorText`) Both routes SHALL lock the company row before any member row, so two admins stepping down at once (leave and leave, or leave and demote) are serialised and leave at least one
    - 2 admins, both leave at the same time → exactly one succeeds, the other gets 409
15. IF a company admin uses the role route to raise anyone (themselves included) to admin, or to change or remove another admin or a master THEN the api SHALL answer 403 `forbidden` (05 Q6, unchanged)

### S3: Account screens read correctly (P3)

**Acceptance Criteria**

16. WHEN the super-admin looks a person up in "Pessoas" THEN each agency SHALL list role labels, not codes: "Agência Alfa (Atendente); Beta (Master da agência)" - via `rolesText` with a unit test for `master`, `admin`, `agent` and an unknown code (shown as is)
17. WHEN a manager switches tab on "Equipe" THEN the error line from the previous tab SHALL be gone
18. WHEN the api boots with no super-admin and no `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` THEN it SHALL log only the `first-install: open /setup …` line and no `SUPERADMIN_EMAIL` warning
19. WHEN an audit row `member.removed` or `member.role_changed` has the actor as its target THEN "Auditoria" SHALL read `<quem> saiu de <empresa>` or `<quem> passou a ser Atendente em <empresa>` (the db writes `detail.self: true`), tested in `audit-sentences.test.ts` (PO Q5)

## Side effects

| Item                                                                                                              | Applies?                                                                                                                                      | Where                                                               |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Audit sentence                                                                                                    | yes - no new action; `member.role_changed` and `member.removed` now also come from an admin on themselves, the sentence must still read right | criteria 12, 13; `audit-sentences.test.ts`                          |
| Access                                                                                                            | yes - the whole feature                                                                                                                       | criteria 1, 4-10, 14, 15 (api tests with two companies)             |
| Error texts                                                                                                       | yes - `agency_blocked`, `company_archived`, `last_admin`                                                                                      | criteria 7, 14                                                      |
| Screen or control                                                                                                 | yes - two controls on Equipe, invite page message, tabs                                                                                       | criteria 7, 11-14, 17; e2e at 1280x800 and 390x844                  |
| Copy                                                                                                              | yes                                                                                                                                           | criteria 7, 14, 16                                                  |
| Logs                                                                                                              | yes - one warning removed                                                                                                                     | criterion 18                                                        |
| Docs                                                                                                              | yes                                                                                                                                           | README first install, `apps/api/AGENTS.md` if it names the warning  |
| Decisions                                                                                                         | yes                                                                                                                                           | AD-048                                                              |
| Deploy                                                                                                            | yes                                                                                                                                           | after merge                                                         |
| Tenant isolation, Queue, Realtime, Env var, Migration, Dependency, WhatsApp behaviour, Contact data, Paid service | no                                                                                                                                            | nothing of the kind changes (removeMember's release publish exists) |

## Out of scope

| Excluded                                                        | Why                                                                                          |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Redesign of Equipe and the agency screens                       | backlog items "Novo layout das telas" and "agência e empresa padrão" (ingest note)           |
| Throttle on the setup code keyed on `x-forwarded-for`           | 05 review: harmless with a 20-character code                                                 |
| `revokeInvitation` 410 `used` missing from 05's Surface table   | documentation of an existing answer, not a defect                                            |
| A master leaving the agency                                     | already covered by "never the last master" (05 criterion 23)                                 |
| Blocking the creation of an invitation into an archived company | masters manage archived companies on purpose (05 door 5); the accept refusal covers the harm |

## Assumptions

| Assumption                                                             | Chosen default                                                                        | Rationale                                                                                        | Confirmed? |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------- |
| Whether S2 (self demote / leave) is in                                 | in, guarded by "another admin stays"                                                  | ingest scope lists it as optional                                                                | y          |
| Who counts as "another admin"                                          | another `company_members` row with role `admin`; masters do not count                 | the ingest says "without leaving the company with no admin"; masters manage every company anyway | y          |
| Status code for blocked/archived on the invite                         | 409 with the two codes, invitation kept pending                                       | the invitation is valid, the target is not: 410 is for dead tokens                               | y          |
| 403 for any company id an admin does not admin, existence never probed | constant 403 (AD-048)                                                                 | no SECURITY DEFINER lookup, nothing leaks, 05 criterion 22 holds                                 | y          |
| Copy of the invite refusals (Q3)                                       | criterion 7 sentences, in `accountErrorText`                                          | PO                                                                                               | y          |
| Copy of the self-service controls and `last_admin` (Q7)                | criteria 11 and 14 as written                                                         | PO                                                                                               | y          |
| Password-change throttle                                               | its own per-session counter, 10 failures per 15 min, still feeding the login counters | break H1                                                                                         | y          |

**Open questions:** none - all answered by the product-owner proxy (see Answers). Asked, with the defaults above as recommendations:
Q1 is S2 (admin steps down or leaves) in; Q2 do masters count as "another admin"; Q3 409 codes for a blocked agency or archived company, invitation kept pending, and the two invite-page sentences of criterion 7; Q4 constant 403 for any company an admin does not admin (AD-048); Q5 what must never happen (the `## Must never` table); Q6 the per-session password-change counter; Q7 the copy of criteria 11 and 14 ("Passar para atendente", "Sair da empresa", "Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro." (`accountErrorText`)).

## Answers

- Q1 is S2 in: "S2 is in: a company admin may step down to agent or leave a company, as long as another admin of that company stays." - criteria 11-15 / AD-048
- Q2 masters count: "Masters do not count. Only another `company_members` row with role `admin` in that company counts as another admin." - criterion 14
- Q3 refusal codes: "Approved: 409 `agency_blocked` or 409 `company_archived` (blocked agency wins), nothing written, the invitation stays pending. The criterion 7 sentences are approved exactly as written." - criteria 4-7
- Q4 constant 403: "Approved: a company admin naming any company they do not admin gets 403 `forbidden`, whatever the id, and existence is never probed. Masters keep 404 for unknown or foreign ids." - criteria 8-10 / AD-048
- Q5 must never: "Approved as written, with one row added: 'A company admin's own self-service step-down or leave writes a misleading audit sentence', mechanism: self-variants of `member.role_changed` and `member.removed` in `auditSentence` (criteria 12, 13)." - Must never, criterion 19
- Q6 password-change counter: "Approved: its own per-session counter, `THROTTLE.perIpEmail` (10) failures per `THROTTLE.windowS` (15 min), checked before verifying, never reading the login keys. Wrong passwords still feed the login counters." - criteria 1, 2
- Q7 copy: "The control labels 'Passar para atendente' and 'Sair da empresa' are approved. The criterion 14 message is replaced by: 'Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro.'" - criteria 11, 14

## Differences from the source

None - no binding capture; the source is the Backlog text.

## Sources

- Backlog item `contasv2`, ingest note of 2026-12-21 - binding - scope and order
- `.specs/features/05-accounts/review.md` Notes - binding - the defects
- `.specs/features/05-accounts/plan.md` criterion 22, PO Q6 - the rules this keeps or amends; Q6 already said "Ele mesmo pode se rebaixar ou sair, desde que não seja o último admin" - binding - source of S2
