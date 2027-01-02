# SuperBaileys branding and the star invitation

**Approved:** 2027-01-02 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken: the texts,
"No, thanks" in place of "Not now", a quiet line with an outlined button, no error after "Star on GitHub", the notes for who resells.
**Break the plan:** round 1 - critical: 0, high: 4, all taken - who works in no workspace never ends the welcome, so the wait is not for them (5); the signature
between 821 and 1060 px has an answer (3, decision 6); a refusal that could not be saved says so (6); the seeds and the two tests of the exact keys are named.

**Review:** a fresh code reviewer (2 low, both docs) and a fresh visual reviewer (the three pass; 1 medium, 3 low).
**Fix pass:** done - the switch is named by what it shows, because the panel's own logo stays when it is off, and its help says where that one is; the toast of a
refusal not saved says so; 403 tested; the two docs. Left out: "Dispensar" stays (product owner), the two lines on a phone go with one press.
**Side effects check:** audit sentence, access, migration, screen, copy, docs, decisions - the row of tabs of Platform no longer fitted at 1280 px, fixed.
**Docs check:** `docs/user-guide.md`, `docs/self-hosting.md`, `docs/architecture.md`, `docs/decisions.md`, the `AGENTS.md` of `packages/db` and `apps/web`; `apps/api/AGENTS.md`
says nothing false.

## Problem

Renato, 2027-01-02 (translated): "Put an option in the platform to turn the SuperBaileys branding on or off, and besides that a friendly notice
at the bottom of the page, saved in the account (not in localStorage) when refused, about giving a star on GitHub if they are enjoying it. It
needs no option to hide this invitation, just show it ONLY IF the SuperBaileys branding is on (on by default)."

Today nothing in the panel says which software it is once the platform has a name of its own, so there is nothing to turn off: the branding has to
be made. It is a small signature, "Powered by SuperBaileys", which leads to the project on GitHub.

## Must never

| Must never                                                          | Mechanism                                                                                                                          | Criterion |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A panel with the branding off shows the signature or the invitation | both read one value of `GET /branding`; missing, malformed or not read in time it is off                                           | 2, 3, 4   |
| The invitation comes back for who refused it                        | the moment is saved on the account, `users.onboarding.star`, and never set back; a refusal that was not saved is not shown as done | 6         |
| The invitation covers what the person works with                    | it is in the flow of the page, under the content, never floating; not beside an open chat on a phone                               | 5         |
| Somebody who is not the super-admin changes it                      | `superAdmin` route; only the owner connection writes `instance_settings`                                                           | 1         |
| GitHub learns who uses the panel without a press                    | plain links, `rel="noreferrer"`; nothing is loaded from GitHub (no badge, no star count)                                           | 3, 4      |

## External behavior

| Behavior relied on                                    | Verified by | Evidence                                              |
| ----------------------------------------------------- | ----------- | ----------------------------------------------------- |
| The repository is public at the address the links use | doc         | `README.md`, `CHANGELOG.md` already send people there |

There is no address that stars a repository by itself: the link opens the repository, where the person presses Star.

## Shape

1. `instance_settings.powered_by` (new column, `boolean NOT NULL DEFAULT true`), its rules in `packages/db/src/powered-by.ts`, as `currency.ts`.
2. `Brand.poweredBy` (new key of `GET /branding`): `resolveBrand` and `brandOfPanel` read it, so pages before signing in know it too.
3. `GET` and `PUT /admin/powered-by` `{poweredBy}`; audit `instance.powered_by_changed`.
4. `star`, one more key of `ONBOARDING_KEYS` (AD-117): `PATCH /me/preferences {onboarding: 'star'}` exists. No migration.
5. Web: `app/powered-by.tsx` has `PoweredBy` (the signature) and `StarInvite`; who sees the invitation is `showsStarInvite` in `lib/onboarding.ts`.

Landing (one-way): the column and the key of the public answer. Both only add; the version before ignores them. The key amends "exactly these keys" of
`GET /branding` (06-white-label) with one that says nothing of anybody; its two tests (`branding-api.test.ts`, `branding.test.ts`) change with that claim.

Seeds: the people of `e2e/seed.ts` and `e2e/demo/seed.ts` already refused the invitation, except one of the e2e; the demo has the branding on, and its pictures
with the menu are taken again only if the signature is on them.

## Criteria

1. WHEN the super-admin opens Settings › Platform › SuperBaileys branding THEN a switch "Show “Powered by SuperBaileys”" SHALL say whether it is on, save at once
   with a toast and an audit row, and the screen SHALL follow without a manual reload; not saved, it SHALL go back with an error toast; anybody else SHALL get 401 or 403
2. An installation, new or updated, SHALL have it on until somebody turns it off
3. WHILE it is on, "Powered by SuperBaileys" SHALL show under the box of the pages outside the panel (signing in, invitation, new password, setup) and at the foot of the
   menu (side rail on a computer, drawer on a phone; the row of a tablet, 821 to 1060 px, has no foot and shows none), on every domain, and open the repository in a new tab; WHILE it is off, or unknown, it SHALL not show
4. WHILE it is on, a person who did not refuse it SHALL see at the bottom of every page with the menu a friendly line that invites them to give the project a star on
   GitHub, with "Star on GitHub" and "No, thanks"; WHILE it is off, or unknown, nobody SHALL see it
5. The invitation SHALL take its own room under the content and cover nothing, with the message box in sight also in a low window (under 520 px of height it does not show); on a phone it SHALL not show with a conversation open; it SHALL not show while the
   person still has the welcome of the first visit to see, which only who works in a workspace has
6. WHEN the person presses "No, thanks" or "Star on GitHub" THEN it SHALL go at once and be saved on the account, so it is gone on every device and after signing in again,
   also if the branding is turned off and on again. IF "No, thanks" could not be saved THEN it SHALL come back with an error toast;
   after "Star on GitHub" nothing is said

## Decisions, all by the product owner

1. The switch controls a visible signature; without one it would control only the invitation.
2. It is a tab of Platform, before Audit: it holds for every workspace whatever its brand, and Personal has no "Default brand" to pick.
3. The signature shows on a workspace's own domain too. Who resells turns it off once; the changelog and the hosting guide say so.
4. Everybody who signs in sees the invitation, and "Star on GitHub" ends it too.
5. It waits for the welcome, and for nothing else.
6. No signature in the one-row menu of a tablet; the invitation shows there.

## Out of scope

| Excluded                                                        | Why                                                        |
| --------------------------------------------------------------- | ---------------------------------------------------------- |
| A switch for the invitation alone                               | refused in the request                                     |
| Reading whether the person gave the star, or how many there are | needs GitHub sign-in or a call to GitHub from every panel  |
| "SuperBaileys" as the name where the platform set none          | that is the app name, changed in Brand and domain          |
| A signature in messages to customers                            | not asked; customers of the workspace do not see the panel |

## Side effects

| Item              | Applies? | Where                                                                           |
| ----------------- | -------- | ------------------------------------------------------------------------------- |
| Audit sentence    | yes      | 1; `auditSentence`, both languages                                              |
| Access            | yes      | 1                                                                               |
| Migration         | yes      | one column with a default; the version before ignores it                        |
| Screen or control | yes      | 1, 3 to 6; both sizes, light and dark; visual review                            |
| Copy              | yes      | both catalogs                                                                   |
| Docs              | yes      | user guide, self-hosting (white-label), architecture, `AGENTS.md` of db and web |
| Decisions         | yes      | AD-154                                                                          |
