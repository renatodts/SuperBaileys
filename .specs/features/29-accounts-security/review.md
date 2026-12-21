verified_sha: a460280360ff6e361efa01578278170130f7ab35
fix_pass_sha: aec86129605fd5a56b3cf6409edf5dad067fd501

# Review: 29-accounts-security

Scope: `70d5869..a460280` (commits 772f51b, a460280). The only uncommitted change is the plan's `**Review:**` line.

**Verdict: not ready, two findings.** All seven backlog items are built, and every reply in `## Answers` holds in the code. Two probes found problems:

- a concurrent burst gets past the new password-change limit, which breaks the first `## Must never` row and Q6's "checked before verifying";
- the new company lock in `acceptInvitation` takes its locks in the opposite order from un-archiving a company. When the two run at once, Postgres aborts the accept with a deadlock.

## How it was checked

- Read the request (backlog notes and the 21/12 ingest) and the replies Q1-Q7 clause by clause against the diff of `packages/db/src/accounts.ts`, `apps/api/src/{accounts-routes,session,main}.ts`, `apps/web/app/{team/team,admin/admin}.tsx`, `apps/web/lib/accounts.ts`, `apps/web/app/invite/[token]/page.tsx` and `apps/web/app/profile/profile.tsx`.
- Followed each `## Must never` row on every path that writes `company_members`: `setMemberRole` (master and self), `removeMember`, `acceptInvitation`, `createInvitation`/`insertInvitation` and `upsertCompanyMember`. Also checked the lock order of every `FOR UPDATE` on `agencies`/`companies` in `packages/db/src`.
- Screens: no design captures exist. `captures/` is missing, and the plan says "no binding capture; the source is the Backlog text". So there are no inventory tables. The screens were opened in the browser on the isolated e2e stack (seeded data, no stub, nothing in the dev data changed) at 1280x800 and 390x844: `E2E_SKIP_BUILD=1 pnpm e2e -g "step-down|role labels"` passed 4 of 4. That covers own-row controls, the confirmation text, the `last_admin` line, the line clearing on a tab change, and role labels in the super-admin "Pessoas".
- Probes are in `/tmp/scratch-29` (outside the repository), run with `npx vitest run --config /tmp/scratch-29/vitest.config.mjs --root /tmp/scratch-29 <name>` against throwaway databases created by `createTestDatabase`.

### Request and replies against what was built

| Clause                                                                                                                        | Built                                                                                         | Verdict                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| (1) POST /me/password respects and feeds the login throttle                                                                   | per-session counter checked first (429), `recordFailure` still called on a miss               | holds for sequential requests; a concurrent burst gets past it (Finding 1)                                   |
| (2) refuse accepting into a blocked agency / archived company                                                                 | `assertJoinable` in `viewInvitation` and `acceptInvitation` before any write; blocked wins    | holds; an accept racing an un-archive dies with a deadlock (Finding 2)                                       |
| (3) sibling-company invite answers 403                                                                                        | `requireAdminOf` before any read in `createInvitation` and `removeMember`                     | holds                                                                                                        |
| readable roles in super-admin "Pessoas"                                                                                       | `rolesText` over `roleWord`                                                                   | holds (e2e, both sizes)                                                                                      |
| clear Equipe error line on tab change                                                                                         | `setError(null)` in `Tabs.onChange`                                                           | holds (e2e)                                                                                                  |
| remove old SUPERADMIN_EMAIL warning                                                                                           | warning removed in `main.ts`; the first-install line stays                                    | holds                                                                                                        |
| admin demotes self / leaves without leaving the company with no admin                                                         | `setMemberRole` and `removeMember` self branches; company lock, then `assertAnotherAdmin`     | holds                                                                                                        |
| "Não redesenhar telas aqui"                                                                                                   | only two buttons added to existing rows; no layout change                                     | holds                                                                                                        |
| Q1 "as long as another admin of that company stays"                                                                           | `assertAnotherAdmin`                                                                          | holds                                                                                                        |
| Q2 "Masters do not count. Only another `company_members` row with role `admin`"                                               | count of `company_members` where role is admin and user is not self                           | holds                                                                                                        |
| Q3 409 codes, blocked wins, nothing written, stays pending; criterion 7 sentences exact                                       | throw before `acceptedAt`/user/membership/audit; texts match character for character          | holds                                                                                                        |
| Q4 constant 403 whatever the id, existence never probed; masters keep 404                                                     | `requireAdminOf` first; masters reach `insertInvitation`/`companyForUpdate`, which answer 404 | holds                                                                                                        |
| Q5 self-variant audit sentences                                                                                               | `detail.self` and `auditSentence` branches                                                    | holds                                                                                                        |
| Q6 per-session counter, 10 per 15 min, "checked before verifying, never reading the login keys", still feeding login counters | `auth:fail:pw:<sessionId>`, `THROTTLE.perIpEmail`/`windowS`                                   | login keys are not read, and the login counters are fed; the check is not atomic with the record (Finding 1) |
| Q7 labels "Passar para atendente" / "Sair da empresa"; replaced last-admin text                                               | as written; confirmation button "Sair" per criterion 11                                       | holds                                                                                                        |

## Findings

1. **A burst of concurrent wrong current passwords gets past the 10-per-session limit** (`## Must never` row 1, criterion 1, Q6).
   - **Cause:** `isPasswordChangeThrottled` reads the counter, then `verifyPassword` runs, and only after that does `recordPasswordChangeFailure` increment it. Requests sent at the same moment all pass the check before any of them records a failure.
   - **Probe:** `/tmp/scratch-29/pwburst.test.ts`. It logs in one user, then sends 50 `POST /me/password` requests at once on the same cookie, each with a different wrong `currentPassword`.
   - **Returned:** `TALLY {"403":50}`. All 50 passwords were checked (403 `invalid_credentials`) and none got 429.
   - So one session can test as many guesses as it sends in one burst. `/auth/login` uses the same check-then-record pattern, but this feature's stated guarantee is "without limit … stops at the login throttle".
   - **Possible fix:** increment first and refuse when the result exceeds the limit (for example `INCR` + `EXPIRE NX`, and compare the returned value).
2. **An invitation accept that runs while a master un-archives its company fails with "deadlock detected"** (criteria 4-6; the plan's break-H2 note says the company lock in `acceptInvitation` closes the race with no deadlock).
   - **Cause:** `acceptInvitation` now locks the agency (`lockAgency`) and then the company (`FOR UPDATE`). `setCompanyStatus(…, 'active')` locks the company (`companyForUpdate`) and then the agency (`assertRoom` → `lockAgency`). Opposite order.
   - **Probe:** `/tmp/scratch-29/deadlock.test.ts`, on a throwaway database:
     - a company is archived while it has a pending agent invitation;
     - tx1 locks the company row as `setCompanyStatus` does, waits, then calls `setCompanyStatus(…, 'active')`;
     - tx2 runs `acceptInvitation` for a new account in the meantime.
   - **Returned:** `RESULTS ["ok","  deadlock detected"]`, then `INVITATION acceptedAt null COMPANY status active`.
   - The invitee's accept fails with an unmapped database error, which is presumably a 500 at the api; this was not probed through the api. The invitation stays pending, so a retry works and no data is lost.
   - Archiving does not take the agency lock and is not affected.

No `differs` rows: there are no captures to inventory.

## Notes

- No design captures exist, so there are no per-capture tables. The screens were looked at through the e2e stack at 1280x800 and 390x844 (4 of 4 passed); I did not inventory pixels or spacing.
- `viewInvitation` checks expired/revoked (410) before blocked/archived (409): an expired invitation into a blocked agency reads "expired". The spec does not say which wins. This looks right.
- `setMemberRole` self branch: for a company admin, any `userId` other than self, or any role other than `agent`, is 403 before the member row is read. This matches criterion 15.
- `removeMember` now locks the company row for masters too, which serialises a master's removal with an admin's self-leave. Every other path in `packages/db/src` that locks both the agency and the company also takes the agency first, except `setCompanyStatus('active')` (Finding 2).
- The password-change counter is not reset after a successful change; the window ends 15 minutes after the first failure. This is harmless.
- Ten wrong current passwords also count towards the e-mail's login throttle (criterion 2, as specified), so a stolen session can still lock the owner out of `/auth/login` for 15 minutes. This is the specified behaviour; noting it only.
- `rolesText` keeps duplicate codes as they come from the lookup (for example an admin of two companies gets "Admin da empresa, Admin da empresa"); this was already the case before the change.
- After leaving their only company, an admin reloads into "Sem acesso". That is expected, but there is no message saying why.
- README, STATE and AD-048 are updated. README line 58 still mentions `SUPERADMIN_EMAIL` as an alternative install path, which is still true; only the boot warning was removed.
