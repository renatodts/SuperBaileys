verified_sha: 2befea70ace5f56f857f71b442bb1ef446c66560
fix_pass_sha: a50faec7384b65535d059640c1e91675776f6506

# Review: 06-white-label

**Verdict: not ready. One finding, confirmed by a probe.** A person who loses access to an agency while they have a session on that agency's domain is not logged out on the pages the server renders. The API logs them out correctly, but `requireMe()` asks `/me` without the host, so those pages render with the user's other agency. This breaks criterion 18a ("the panel goes to `/login`"), PO answer Q6 ("Sessions already open become signed out") and Must never row 4 ("…or stays there after losing access…"). The rest of the request, the answers Q1-Q9 and Renato's mid-build reply hold, as far as I checked them.

How I checked: I read the diff `94bab21..HEAD` (nothing was uncommitted). I ran the db and api branding test files: 15 and 16 tests, all passing. I did not grade them. The running app was not changed. For every state that needed a login or a data change, I used a throwaway copy of the database (`pg_dump` into `sb_review_probe`) with a second api on port 3011 (Redis db 5) and a second `next start` on port 3002 that pointed at it. Chromium ran with `--host-resolver-rules=MAP painel.sol.test 127.0.0.1`. In the copy I added "Lua agency", a company "`Loja Lua`" and an agent membership for ana there. Afterwards I stopped both processes, dropped the copy and flushed Redis db 5. Scripts and screenshots are in `/tmp/review06/`.

Capture inventory: there are no captures, and the plan says "no binding capture", so there are no inventory tables. I looked at these screens at 1280×800 instead:

- the login page on the domain and on the main host
- the top bar for root, mario and ana
- `/admin`
- the Brand tab, including its low-contrast error
- an invite page on the main host

## Findings

1. **On an agency's domain, a session that lost the agency still gets server-rendered pages, built from another agency (criterion 18a, Q6, Must never row 4).** `apps/web/lib/server.ts` `requireMe()` calls `${api}/me` with only `cookie` and `x-forwarded-proto`, and no `x-forwarded-host`. So `authenticate()` sees no pin and uses `loadAccess(session.activeAgencyId)`, which falls back to the user's first remaining agency. `loadBrand()` does send the host, so the page carries the pinned agency's brand.
   - Probe 1 (`/tmp/review06/p1b.js`, copy database). Input: ana, an agent in Sol agency and Lua agency, logs in at `http://painel.sol.test:3002` (the session's active agency is Sol). Then her Padaria X membership is deleted.
     - `GET /api/me` through the proxy on the domain answered `{"error":"unauthenticated"}`, which is correct.
     - `/me` as `requireMe` calls it answered `activeAgencyId` = Lua agency with `companies:[{"name":"Loja Lua"}]`.
     - The SSR HTML of `/`, `/profile` and `/numbers` on `painel.sol.test` contained "Lua agency" and "`Loja Lua`" next to the "Sol agency" brand.
     - `/profile` stayed open after 3 s with the Sol logo, "Conversations" and "Numbers" (`p1-profile-first-paint.png`) and never went to `/login`. `/` reached `/login` only after the client-side calls got 401.
   - Probe 2 (`/tmp/review06/p2.js`, copy database). Input: mario, the master of Sol, logs in on `painel.sol.test`, then Sol is set to `blocked` (the Q6 case).
     - `/` and `/team` showed "Hello, Mario | You don't have access to any company yet…" with "Sign out" and stayed on the domain.
     - `/profile` rendered "Sol agency | Mario | Sign out | My profile…".
     - None of them went to `/login`, which Q6 and 18a require.
   - Every API call made from those pages answers 401, so the user cannot act in the other agency. What the user sees is the page and the other agency's names.

## Notes

- Criterion 22: the README runbook does not contain its last clause, "the escalation for the operator's DNS-only CNAME target goes to Renato". `.specs/STATE.md` records no escalation of the Dokploy or DNS steps that need Renato's accounts either, although the request says to "escalate anything that requires Renato's accounts". Whether the builder's own report escalates them is not visible from the repo.
- Renato's mid-build reply holds. root on the main host sees "SuperBaileys | Admin | Super admin | Sign out"; `/numbers` and `/` both end at `/admin`. root logging in on `painel.sol.test` gets "Incorrect email or password." (criterion 26, Q2).
- On the domain, login shows the logo (56 px) and "Sol agency". The title is "Sol agency" and the favicon is the logo URL. On the main host the title is "SuperBaileys" and no logo shows (criteria 13, 17).
- mario sees `--brand` `#0b5cad` and `--brand-weak` `#e2ebf5`, a 32 px top-bar logo and the title "Sol agency" on both hosts (criteria 1, 5, Q3).
- The Brand tab matches criterion 8 / Q1, including the text "Custom domain: painel.sol.test". The file input accepts `image/png,image/jpeg,image/webp`. `#ffcc00` shows "This color makes the button text unreadable. Choose a darker one." (criteria 8, 14, Q4).
- `/admin` shows a "Domain" column with "painel.sol.test" and "—" (criterion 20). I read the edit form's hint and error texts in the code; I did not open them on screen.
- The invite page on the main host shows "Sol agency" and its colour. Its primary button is `rgb(11, 92, 173)` (criterion 23). The api answers another agency's invitation on a pinned host with 404 (I read the code; the api test covers it).
- A login refused on a pinned host records throttle failures: `auth:fail:*` keys appeared in the probe's Redis db (criterion 18).
- `setAgencyDomain` refuses only the host of the current request. A super-admin working through another hostname (an IP is refused as invalid, but a second DNS name works) could give an agency the main host and lock everyone else out of logging in there.
- If the DB write in `PUT /account/branding/logo` fails after the S3 put, the new object is left orphaned. The previous logo stays, which is correct.
- When `GET /account/branding` fails, the Brand tab renders nothing and shows no error (`settings` stays null).
- After a logo upload the tab shows the new logo, but the top bar and favicon change only on the next load.
- `loadBrand()` runs twice per page (once in `generateMetadata`, once in the layout), so each render makes two `/branding` calls, and each of those runs `authenticate` and the host lookups.
- `GET /invitations/:token` runs `viewInvitation` before the pin check, so on a pinned host another agency's expired or used token gets its "gone" answer instead of 404.
- The api trusts `x-forwarded-host` from any caller. That is safe only while the api port stays unpublished (AD-017).
