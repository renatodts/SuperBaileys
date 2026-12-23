verified_sha: 0348b9a88ed28c0ee34df85a20beecc1a67132b5
fix_pass_sha: 3892f4eedd4de85d292041ac3cc703e29dd66a29

# Review: 05-accounts (Accounts and access)

**Verdict: not ready.** Most of the feature works end to end in the running app: first install,
agencies with limits, block and unblock with paused numbers, companies, invitations, resets,
profile, and audit. The CLI calls the shared `@superbaileys/db` functions, as the mid-build reply
asked. Four probes found real problems:

1. A company admin can demote another admin through an "Attendant" invitation. This breaks PO Q6
   and a `## Must never` row.
2. "Companies" shows 0 people for every company.
3. "Load more" in the audit log loses rows that share a timestamp at the page boundary.
4. A `users` limit of 0 makes creating the agency fail.

How this was checked. The work under review is every commit after `526a041`, up to `0348b9a`; the
working tree was clean. I read the request, the plan's `## Answers` (Q1-Q12) and the mid-build
reply against the code (`packages/db/src/accounts.ts`, migrations `0006`/`0007`,
`apps/api/src/accounts-routes.ts`, `setup.ts`, the `routes.ts` and `main.ts` changes, the CLI and
the web screens). I then drove a fresh install in Chromium (Playwright) at 1280x800:

- api on port 3011 and web on 3010, because another api on `sb_e2e` was already holding port 3001,
  and I did not touch it;
- a throwaway database `sb_rev05`, dropped afterwards;
- Redis db 5;
- scratch files and screenshots in `/tmp/review05/`.

To reach states the data did not have, I edited only that throwaway database:

- set a number's `desired_state` to `running` and added a key row;
- moved one invitation's `expires_at` into the past;
- added filler and probe `audit_log` rows, removed afterwards.

The test suites pass: db 109/109, api 73/73, web 21/21.

**Captures.** `.specs/features/05-accounts/captures/` does not exist, and the plan says "None - no
binding capture; the vision doc is text". So there are no capture tables. The screens were checked
against the plan's literal wording instead. Screenshots are in `/tmp/review05/shots/`.

## Findings

### F1. A company admin can demote another admin by inviting them as "Attendant" (PO Q6, Must never row 3, criterion 22)

- **What's wrong.** `insertInvitation` refuses only an invitation for the _exact_ role the person
  already has (`already_member`). Then `acceptInvitation` upserts the company membership to the
  invited role (`onConflictDoUpdate set role`). So a company admin's `agent` invitation for another
  admin of the same company is accepted (201). Once that admin accepts, they are demoted to
  Attendant.
- **Which reply it breaks.** Q6: "They can't create, promote, demote or remove another admin" and
  "touch who is an admin, gets 403 `forbidden`". It also breaks the Must never row "A company admin
  creates, promotes, demotes or removes another admin".
- **Probe (`/tmp/review05/walk6.cjs`).**
  1. Bia, admin of `Loja Centro`, sent `POST /api/account/invitations
     {email:"admin2@ex.com", role:"agent", companyId:<Loja Centro>}`. Duda (admin2@ex.com) was
     already admin there. Answer: **201** with a token.
  2. Duda, logged in, opened the link ("Role: Attendant … Accept invitation") and sent
     `POST /invitations/<token>/accept`. Answer: 200.
  3. Duda's `GET /me` then returned `companies: [{name:"Loja Centro", role:"agent"}]` and
     `canManageTeam: false`.
- The same path lets a master's role in a company be changed by an admin's invitation. It only
  takes effect when the invitee accepts.

### F2. "Companies" shows 0 people for every company (criterion 17, "with its member count")

- **What's wrong.** `listCompanies` counts with
  `(select count(*)::int from company_members cm where cm.company_id = ${companies.id})`. The
  outer column seems to render unqualified inside the subquery, so it matches against `cm.id`.
- **Probe (`/tmp/review05/walk5.cjs`, `walk6.cjs`).** The database held 2 memberships in `Loja Centro`, which later became 3, per `select … from company_members`. Yet `GET /api/account/companies`
  answered `{"name":"Loja Centro", …, "members": 0}`, both for the master and for the admin. The
  "Companies" table showed "`Loja Centro` 0" and "`Loja Sul` 0".

### F3. The audit log's "Load more" skips rows at a page boundary (criteria 32, 33)

- **What's wrong.** The cursor is `createdAt.toISOString()|id`, which keeps milliseconds only, and
  `created_at` has microseconds. On the next page, `created_at < cursor` and
  `created_at = cursor AND id < …` are both false for rows in the same millisecond as the last item
  shown. Those rows are never listed.
- **When it happens.** Rows written in one transaction share `now()`: for example
  `agency.created` + `invitation.created`, or `company.*` + its release lines. Whenever such a pair
  straddles a 50-row page, one row disappears from both the master's and the super-admin's
  "Audit".
- **Probe (`/tmp/review05/probe-cursor.cjs`, throwaway database).**
  - Setup: 49 instance rows inserted at `2027-01-01 12:00:01.5+n s`, plus 2 rows ("Pair1",
    "Pair2") both at `2027-01-01 12:00:00.123456+00`.
  - `GET /api/admin/audit` returned page 1 ending with "Pair2" and
    `nextCursor = "2027-01-01T12:00:00.123Z|d759…"`.
  - Page 2 started at "Ana Master 2026-12-20T07:17:17Z".
  - "Pair" rows seen across both pages: **1 of 2**.

### F4. A `users` limit of 0 makes creating the agency fail (criterion 5: "limit `0` -> allowed")

- **What's wrong.** `createAgency` creates the first master's invitation inside the same
  transaction, and `insertInvitation` applies the users limit to it. So `users: 0` refuses the whole
  agency instead of creating it.
- **Probe (`/tmp/review05/walk2.cjs`).**
  - `POST /api/admin/agencies {name:"Zero", slug:"zero", limits:{users:0}, masterEmail:"z@ex.com"}`
    → **422** `{"error":"limit_reached","limit":"users","max":0}`, and no agency was created.
  - The same call with `limits:{companies:0}` → 201, as expected.
- **Caveat.** This is a refusal of something the criterion says should pass. One could argue that 0
  users means no master either, but criterion 5 does not carve out an exception.

No `differs` rows: there is no capture to inventory.

## Notes

- Criterion 22 asks for 403 for "anything in another company". An admin's invitation into another
  company of the same agency answers 404 `not_found`, because RLS hides that company. The 403
  branch in `createInvitation` can never be reached.
- An invitation into a blocked agency, or into an archived company, can still be accepted. The
  account and membership are created, and the invitee then lands on "No access".
- `POST /me/password` adds to the login throttle on a wrong current password but never checks it.
  Guessing the current password through it is unlimited.
- Plan "Changes underneath" says the pino redaction list gains `token` and `code`. `token` was
  already there; `code` was not added (`newPassword`/`currentPassword` were added instead). No code
  reaches a log today, because fastify logging is off.
- Plan "Changes underneath" says `bootstrapSuperAdmin` gains `name` and returns the id. Instead, a
  separate `completeSetup` was added and `bootstrapSuperAdmin` is unchanged.
- The password-reset token routes run `withSystem` on the runtime handle `db`, not `ownerDb`. This
  works and is less privileged, but it contradicts the `withSystem` doc comment ("Never pass a
  runtime handle").
- At boot on a fresh install, the api still logs the old warning "no super-admin exists: set
  SUPERADMIN_EMAIL…" next to the new `first-install` line.
- The setup-code throttle keys on the first `x-forwarded-for` entry, which the client controls.
  This existing pattern is harmless here given the 20-character code.
- In the super-admin "People" lookup, roles show as raw codes: "Alfa agency (agent); Beta (master)".
- An error message on the Team page (e.g. "User limit reached") stays visible after
  switching tabs.
- `revokeInvitation` on an accepted or revoked invitation answers 410 `used`, which is not in the
  Surface table (204/404/403).
- A master may create a reset link for their own account. This is allowed by criterion 30's wording.
- Checked and matching:
  - Setup:
    - the code is logged once;
    - a wrong code shows "Wrong installation code";
    - `/setup` redirects to `/login` once set up, and `POST /setup` then answers 409;
    - the login page shows the "First installation?" link only while needed.
  - Agency creation:
    - the slug is prefilled;
    - "This identifier is already in use";
    - the invite link is shown once, with "Copy link" and the 7-day note;
    - usage shows "0 / 1" and "0 / no limit".
  - Limits:
    - companies limit message;
    - users limit message (2 users + 1 pending at limit 3 → 422);
    - numbers limit counted agency-wide for an admin who sees none of the numbers (422 plus the
      message).
  - Block, unblock, archive, unarchive:
    - block and unblock flip `wa_numbers_to_run()` 1→0→1 with the key row kept;
    - the master sees "You don't have access yet…";
    - archive and unarchive behave the same way;
    - the confirmation texts match the plan word for word.
  - Invitations:
    - the invite page shows agency, company, the role in Portuguese and a read-only e-mail;
    - new-account accept lands on `/`;
    - reuse → 410 `used` and the "This invitation has expired…" page;
    - unknown → 404;
    - expired → 410 `expired`, listed as "Expired", and "Generate new link" works;
    - existing account: "You already have an account. Sign in to accept." → login → back to the invite →
      "Accept invitation";
    - wrong account → 403 `wrong_account` with "This invitation is for …".
  - Company admin:
    - only "People" and "Invitations" tabs, and the role picker offers only "Attendant";
    - `admin`/`master` invite → 403;
    - PUT role → 403;
    - remove another admin → 403;
    - revoke a master-made admin invite → 403;
    - audit → 403;
    - create company → 403;
    - reset → 403.
  - An agent gets 403 on `/account/*` and is sent home from `/team`.
  - Master management:
    - last master → "The agency needs at least one master.";
    - "This person already has this access.".
  - Resets:
    - a master's reset of a user who is also in agency Beta → 403, also with Beta blocked;
    - reset page → `/login?reset=1` with "Password changed…";
    - all of the user's sessions and their other reset links are ended.
  - Profile:
    - opens from the name in the top bar;
    - name change works;
    - a wrong current password → 403;
    - a password change keeps this session and ends the other (401 there).
  - Audit:
    - `user.login` is written under the agency, or as an instance row for the super-admin;
    - the runtime role holds only SELECT and INSERT on `audit_log`;
    - "Load more" pages 50 rows (apart from F3).
  - Super-admin:
    - sees no conversations or numbers, and `/` sends them to `/admin`;
    - a non-super-admin gets 403 on `/admin/*`.
  - The web proxy forwards PATCH, PUT and DELETE.
- Mid-build reply ("the CLI uses the same one the API will use too" (translated)): matches. Every CLI command goes through
  `insertAgency`, `insertCompany`, `createUser`, `setUserPassword`, `upsertCompanyMember` and
  `insertAgencyMaster`, the same functions the api routes call. Audit rows are written as "operator CLI".
- Not probed, with no suspicion found in the code: concurrent limit requests and concurrent accepts
  (`FOR UPDATE` on the agency and invitation rows), and release of a removed member's conversations
  (it mirrors `releaseConversation`).
