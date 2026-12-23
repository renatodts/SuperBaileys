# White-label: each agency shows its own name, logo and colour on its own domain, on the login and in the panel

**Approved**: 2026-12-20 - product-owner proxy: "I APPROVE: under the conditions that (1) the Q8 line about the public brand routes enters the `## Must never` table, with its exact-keys test; (2) the tab \"Brand\" shows the domain read-only, with the texts of Q1; (3) the gap of provisioning domain and HTTPS from the UI is recorded in `.specs/STATE.md` as phase 2 backlog, as in Q9; (4) the criteria of S4 are renumbered in order." - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** Renato, 2026-12-20: "and so why does the superadmin have a Numbers tab (if they can't add) and Messages (if they can't see)? shouldn't it be only the super-admin panel?" (translated) - the top bar shows "Conversations" and "Numbers" only to someone with an active agency and access to a company or the master role; a super-admin with no membership sees only "Admin" (criterion 26)
**Review:** sent at ad2db0f
**Fix pass:** done - finding 1: `requireMe()` now sends the browser's host as `x-forwarded-host`, so a server-rendered page on an agency's domain resolves the session with the host pin and goes to `/login` once the session lost that agency (criterion 18a; probe kept as `apps/web/test/server.test.ts`, and checked in the browser: blocked agency, `/profile`, `/team` and `/` go to `/login`); note on criterion 22: the README now says the operator's DNS-only target lives in Renato's Cloudflare account and is asked of him before the first agency domain; `loadBrand()` is wrapped in React `cache()` so a render calls `/branding` once. Other notes not fixed (listed in review.md)
**Break the plan:** round 1 - critical: 0 - high: 4, all changed the plan: H1 the pin held only at login and agency switch, so a blocked or removed membership, or an invitation of another agency accepted on the domain, put the session on another agency under the domain: `authenticate()` now re-checks the host pin on every request (a session whose access does not include the host's agency is treated as logged out there) and invitation accept on a pinned host refuses another agency's token with 404 (criteria 18a, 18b); H2 invite pages on the main host showed the default brand: the invitation view carries the invited agency's brand (criterion 23); H3 Dokploy applies a new domain only at deploy time: the runbook adds the redeploy through the CI `deploy` job and warns of the restart (criterion 22); H4 links built on an unverified domain: invite and reset links always use the current origin, plus a second line on the agency's domain when it has one (criteria 20, 24)

## Problem

Every screen of SuperBaileys says "SuperBaileys" in the SuperBaileys green, whoever opens it. The
top bar hard-codes the name (`apps/web/app/chrome.tsx` `<span className="brand">SuperBaileys</span>`),
the page title is fixed (`apps/web/app/layout.tsx` `metadata = { title: 'SuperBaileys' }`), the
colour is a constant (`apps/web/app/globals.css` `--brand: #12805c`), and the login page shows no
brand at all. The app answers on one host only (`superbaileys.criadordetecnologia.com.br`, hosting
notes 2026-12-20), so an agency has no address of its own to give its client companies and
attendants. `agencies.branding` exists as an empty JSON column that nothing reads
(`packages/db/src/schema.ts`). An agency reselling the service has to show its clients someone
else's product name and address, which is what the vision rules out for the MVP. Evidence: the
repository at `94bab21` (2026-12-20); the vision doc
(https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV, read 2026-12-20): "Brand: white-label already in the MVP.", MVP item 3 "White-label: the agency's own domain, name, logo and colors at login and in the panel.", the roles table (Agency master: "configure bots and the agency's brand"), the data
model (`agencies`: "brand (domain, app name, logo, colors)"); `.specs/STATE.md` AD-023.

When this ships, an agency master sets the app name, a logo and a main colour in the panel; every
person of that agency sees them in the top bar, the page title, the buttons and links. The
super-admin gives the agency its own domain; once the operator routes that domain to the server
(README runbook), the login page there shows the agency's brand, people who log in there land in
that agency, and invite and reset links created there use that domain.

## Must never

| Must never                                                                                                                                                                | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                     | Criterion        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| A person sees, or changes, another agency's brand settings, or a non-master changes their agency's brand                                                                  | `/account/branding*` routes require `access.isMaster` of the active agency and write through `withTenant` (`agencies` keeps forced RLS, AD-003); a company admin or agent gets 403 `forbidden`                                                                                                                                                                                                                | 6, 7             |
| A logo upload becomes a way to run script or HTML in the panel's origin (SVG, HTML renamed as PNG)                                                                        | only PNG, JPEG and WebP are accepted, decided by the file's magic bytes, not the declared type; the logo route answers with the stored type, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`                                                                                                                                                                                         | 9, 10, 12        |
| Two agencies get the same domain, or an agency gets the domain the super-admin is using, which would lock the super-admin's own login to that agency                      | unique index on `lower(domain)` (door 1); `setAgencyDomain` refuses the host of the request that sets it with 422 `domain_in_use`                                                                                                                                                                                                                                                                             | 15, 16           |
| Someone who is not a member of the agency logs in on that agency's domain, or stays there after losing access, and works in another agency under the first agency's brand | on a host that belongs to an agency, `/auth/login` accepts only users whose access includes that agency, answering 401 `invalid_credentials` (the same as a wrong password) otherwise; `authenticate()` re-checks the pin on every request and treats a session without that agency as logged out; invitation accept there refuses another agency's token; `/me/agency` there refuses another agency with 404 | 18, 18a, 18b, 19 |
| A chosen colour makes the white text of buttons unreadable                                                                                                                | `parseColor` rejects a colour whose contrast with white is below 4.5:1 with 422 `low_contrast`                                                                                                                                                                                                                                                                                                                | 4                |
| The public brand routes reveal anything beyond an agency's brand (other agencies' domains, status, limits, members)                                                       | `GET /branding` and `GET /branding/logo/:agencyId` read only through `branding_for_host` / `branding_for_agency`, which return `(agency_id, branding)` only; `/branding` answers exactly the keys `{agencyId, appName, color, logoUrl, pinned}`, asserted by a test, and an unknown host gets the default brand with `agencyId` null                                                                          | 1, 2, 12, 17     |
| The brand of an agency breaks the panel for its people when the api cannot read it (S3 down, bad row)                                                                     | the layout falls back to the default brand when `/branding` fails or returns nothing; the logo is an `<img>` with the app name beside it, so a missing file shows the name only                                                                                                                                                                                                                               | 13, 21           |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                    | Verified by | Evidence                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A custom domain reaches the web app only after the operator adds it to the compose's `web` service in Dokploy, which creates a Traefik router for that host and, with HTTPS on, a Let's Encrypt certificate (HTTP-01, so the domain must already point at the server) | doc         | https://docs.dokploy.com/docs/core/docker-compose/domains (read 2026-12-20); runbook in README, criterion 22                                                                                                                            |
| A CNAME from an agency's own DNS to a Cloudflare-proxied hostname of another Cloudflare account fails with error 1014 (CNAME Cross-User Banned); a DNS-only target or an A record to the server IP works                                                              | doc         | https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1014 (read 2026-12-20); runbook tells agencies to use an A record to the server IP or a CNAME to a DNS-only host, criterion 22 |
| Traefik passes the original `Host` header to the web container, so Next sees the agency's domain                                                                                                                                                                      | doc         | Traefik routers match and forward the request's Host unchanged (Dokploy domain docs above); covered locally by a test that sends a `host` header through `forward()`                                                                    |
| S3 stores and returns a logo like any media object                                                                                                                                                                                                                    | test        | the api's media tests already put and get objects against SeaweedFS (`apps/api/test/media-api.test.ts`); the logo tests do the same                                                                                                     |

## Shape

This reuses the session and `/api` proxy (AD-017), `loadAccess`/`withTenant` (AD-018, AD-024's
manage scope for masters), the S3 client and bucket of 04-inbox-media (AD-004), the audit log
(AD-025) and the existing CSS variables `--brand`/`--brand-weak` that every button and link already
uses. The rules that change an outcome (who may edit, what a valid name, colour, logo and domain are,
which brand a request gets, who may log in on a domain) live in `@superbaileys/db` (`branding.ts`,
migration `0008`) and the api route handlers, driven by Vitest against real Postgres, Redis and S3;
the web app renders what `/branding` returns.

1. browser -> `apps/web` root layout (exists, changes) - server-side, calls `apps/api` `GET /branding` with the session cookie and `x-forwarded-host` = the request's `host`; renders the CSS variables, the `<title>`, the favicon and a brand context for client components
2. `apps/api` `GET /branding` (new) - with a session that has an active agency: that agency's brand; otherwise the brand of the agency whose `domain` is the host, read through `branding_for_host(host)` (door 3); otherwise the default brand
3. master -> `apps/web` Team "Brand" tab (new) -> `apps/api` `/account/branding*` (new) - reads and writes `agencies.branding` (door 2) in the manage scope; the logo goes to S3 at `branding/<agencyId>/<uuid>`; writes `audit_log` `agency.branding_updated`
4. anyone -> `apps/api` `GET /branding/logo/:agencyId` (new) - reads the agency's logo pointer through `branding_for_agency(id)` (door 3) and streams it from S3
5. super-admin -> `apps/web` `/admin` (exists, changes) -> `apps/api` `PATCH /admin/agencies/:id` (exists, changes) - sets or clears `agencies.domain` (door 1), audit `agency.domain_set`
6. `apps/web` `/api` proxy (exists, changes) - passes the request's host as `x-forwarded-host`; `apps/api` `authenticate()`, `POST /auth/login`, `POST /me/agency` and `POST /invitations/:token/accept` (exist, change) pin the session to the host's agency
7. out: every page shows the brand on the next load; invite and reset links use `window.location.origin`, and when the agency has a domain the page also shows the same link on that domain; `GET /invitations/:token` carries the invited agency's brand

```mermaid
flowchart LR
    B[browser] --> L[1. apps/web layout, exists]
    L -->|"GET /branding + host"| API[apps/api, exists]
    API -->|"2. branding_for_host(host), door 3"| DB[(Postgres, exists)]
    B -->|3. Brand tab| P[apps/web /api proxy, exists]
    P -->|"6. x-forwarded-host"| API
    P -->|"3. /account/branding*"| API
    API -->|3. withTenant manage scope| DB
    API -->|3. logo object| S3[(S3, exists)]
    B -->|"4. GET /branding/logo/:agencyId"| P
    API -->|"4. branding_for_agency(id), door 3"| DB
    B -->|5. /admin domain| P
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | `agencies.branding` (empty until now) means `{appName?, color?, logo?: {key, type}}` (door 2); `agencies.domain` is new; a host that matches a domain now decides which agency a login lands in - readers: `/auth/login`, `/me/agency`, `GET /branding`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| stored data | nothing to migrate: every `branding` row is `{}` (= default brand) and `domain` starts null                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| readers     | root layout and `TopBar` (brand name and logo), login, invite, reset and setup pages (brand from context), `globals.css` (`--brand`, `--brand-weak` set from the colour), the admin agencies list (`domain` column and edit), the Team page (new tab)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| shared code | `AgencyItem` gains `domain` (callers: `listAgencies`, `createAgency`, `updateAgency`, `setAgencyStatus` in `packages/db/src/accounts.ts`; `apps/web/lib/types.ts`; `apps/web/app/admin/admin.tsx`); `updateAgency` input gains `domain` (caller `PATCH /admin/agencies/:id`); `forward()` in `apps/web/lib/proxy.ts` gains `x-forwarded-host` (callers: the `/api/[...path]` route, `apps/web/test/proxy.test.ts`); `authenticate()` gains the host pin (`apps/api/src/session.ts`; callers: `authed` in `routes.ts`, the SSE stream recheck, `accounts-routes.ts` accept); `POST /auth/login`, `POST /me/agency` and `POST /invitations/:token/accept` gain it too; `viewInvitation` output gains `brand` (callers: `GET /invitations/:token`, `apps/web/app/invite/[token]/page.tsx`); `inviteLink`/`resetLink` callers in `team.tsx` and `admin.tsx` show a second link; `TopBar` reads the brand context (callers: every page using `TopBar`); `RootLayout` becomes async and wraps children in the brand provider |

```mermaid
erDiagram
    agencies ||--o| branding_logo : "points at (S3 object)"
    agencies ||--o{ audit_log : "agency.branding_updated, agency.domain_set"
```

New: `agencies.domain` (door 1), the shape of `agencies.branding` (door 2), SQL functions
`branding_for_host` and `branding_for_agency` (door 3). One-way constraints: `lower(domain)` unique
(door 1).

States: none - a brand is either set or default; a domain is either set or null; nothing else
moves through states.

## Surface

All non-GET routes require `x-sb-csrf: 1` (AD-017). Errors are `{error: <code>}` as in 03-inbox.

| Route                                 | In                                                                            | Out                                                                                                                            | Status                                                                                                   | Who                         |
| ------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------- |
| `GET /branding`                       | header `x-forwarded-host`; session cookie if any                              | `{agencyId: uuid or null, appName, color, logoUrl: string or null, pinned: boolean}` (`pinned`: the host belongs to an agency) | 200                                                                                                      | anyone                      |
| `GET /branding/logo/:agencyId`        | `?v=` (ignored, cache-busting)                                                | the image bytes                                                                                                                | 200; 404 `not_found` (no logo, unknown or invalid id)                                                    | anyone                      |
| `GET /account/branding`               | -                                                                             | `{appName: string or null, color: string or null, logoUrl: string or null, domain: string or null}`                            | 200; 401; 403 `forbidden`                                                                                | master of the active agency |
| `PATCH /account/branding`             | `{appName?: string or null, color?: string or null}` (null = back to default) | same as GET                                                                                                                    | 200; 400 `invalid_request`; 422 `low_contrast`; 401; 403                                                 | master                      |
| `PUT /account/branding/logo`          | raw body, PNG/JPEG/WebP, at most 512 KiB                                      | same as GET                                                                                                                    | 200; 413 `too_large`; 415 `unsupported_image`; 503 `storage_unavailable`; 401; 403                       | master                      |
| `DELETE /account/branding/logo`       | -                                                                             | same as GET                                                                                                                    | 200; 401; 403                                                                                            | master                      |
| `PATCH /admin/agencies/:id` (changes) | adds `domain?: string or null`                                                | the agency, now with `domain`                                                                                                  | 200; adds 409 `domain_taken`, 422 `domain_in_use`, 400 `invalid_domain`; 403 `forbidden` for anyone else | super-admin                 |
| `GET /admin/agencies` (changes)       | -                                                                             | each agency gains `domain`                                                                                                     | 200; 403 `forbidden` for anyone else                                                                     | super-admin                 |
| `POST /auth/login` (changes)          | unchanged; reads `x-forwarded-host`                                           | unchanged                                                                                                                      | 401 `invalid_credentials` also when the host belongs to an agency the user cannot access                 | anyone                      |
| `POST /me/agency` (changes)           | unchanged                                                                     | unchanged                                                                                                                      | 404 also when the host belongs to another agency                                                         | logged in                   |

## Landing

| One-way door                                                         | Literal shape                                                                                                                                                                                                                                                                                                                    | Alternative rejected                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. `agencies.domain`                                                 | `domain text null`, stored lower-case without port or trailing dot, unique index `agencies_domain_key` on `lower(domain)`; valid = 4-253 characters, at least two labels of `a-z 0-9 -` (1-63, not starting or ending with `-`), last label alphabetic, not an IP                                                                | a key inside `branding` JSON: no unique constraint, and a host lookup could not use an index; a separate `agency_domains` table (several domains per agency): nothing in the vision asks for more than one             |
| 2. `agencies.branding` shape                                         | `{"appName"?: string 1-40 chars trimmed, "color"?: "#rrggbb" lower-case with contrast >= 4.5:1 against #ffffff, "logo"?: {"key": "branding/<agencyId>/<uuid>", "type": "image/png" or "image/jpeg" or "image/webp"}}`; absent key = default (`SuperBaileys`, `#12805c`, no logo); `--brand-weak` is derived in CSS, never stored | storing several colours (background, text): more ways to make the panel unreadable, and the vision says "colors" of the brand, served by one main colour; storing the logo bytes in Postgres: AD-004 keeps files in S3 |
| 3. `branding_for_host(host text)` and `branding_for_agency(id uuid)` | `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`, `EXECUTE` to `superbaileys_app`; both return `(agency_id uuid, branding jsonb)` and nothing else; `branding_for_host` matches `lower(domain) = lower(host)`                                                                                   | reading `agencies` with the owner pool from a public route: widens what a bug in an unauthenticated route can reach (AD-003)                                                                                           |
| 4. logo URL                                                          | `/api/branding/logo/<agencyId>?v=<uuid of the key>`, served with `Cache-Control: public, max-age=31536000, immutable`                                                                                                                                                                                                            | a presigned S3 URL: the bucket stays private and unreachable from browsers (AD-020)                                                                                                                                    |

- Nothing else in this change is hard to reverse

## Criteria

### S1: a master sets the app name and colour, and the panel shows them (P1)

The thinnest path: master -> Brand tab -> name and colour saved -> every page of that agency shows them.

**Acceptance Criteria**

1. WHEN `GET /branding` is called with a session whose access has an active agency THEN the api SHALL answer that agency's `appName` and `color`, falling back to `SuperBaileys` and `#12805c` for each absent key, with `logoUrl` null when there is no logo
2. WHEN `GET /branding` is called with no session (or a session with no active agency) and the host matches no agency domain THEN the api SHALL answer the default brand with `agencyId` null and `pinned` false
3. WHEN a master sends `PATCH /account/branding` with `appName` and `color` THEN the api SHALL store them in `agencies.branding` (trimmed name, lower-case colour), write `audit_log` `agency.branding_updated` with `detail` `{from, to}` of name and colour, and answer the new settings; `null` for a key SHALL remove it (back to default)
   - `appName` " Sol agency " -> stored "Sol agency"; 41 characters -> 400; "" -> 400; `color` "#12805C" -> "#12805c"; "12805c" or "#fff" or "red" -> 400
4. IF the colour's contrast ratio with white (WCAG relative luminance) is below 4.5 THEN the api SHALL answer 422 `low_contrast` and store nothing
   - `#12805c` (4.9) -> accepted; `#ffcc00` -> 422; `#767676` (4.54) -> accepted; `#777777` (4.48) -> 422
5. WHEN any page of the panel renders THEN it SHALL show the brand of `/branding`: the app name in the top bar and in the document title, `--brand` set to the colour, and `--brand-weak` derived from it, so primary buttons, links and the selected conversation use the colour
6. IF a company admin or an agent calls any `/account/branding*` route THEN the api SHALL answer 403 `forbidden`; without a session, 401
7. WHEN a master of agency A changes the brand THEN people of agency B SHALL keep seeing their own brand (the write goes through `withTenant` of A; a test asserts B's row is unchanged)
8. WHEN a master opens Team THEN a "Brand" tab SHALL show the app name field (placeholder "SuperBaileys"), a colour picker with the hex value beside it, a preview of a primary button and a link in the chosen colour, "Save" and "Back to default", and the read-only line "Custom domain: <domain>" or, without one, "Custom domain: none. Ask the instance administrator to configure it."; WHEN they save THEN the page SHALL reload with the new brand; WHEN the api answers `low_contrast` THEN the tab SHALL say "This color makes the button text unreadable. Choose a darker one."; company admins SHALL not see the tab

### S2: the logo (P1)

**Acceptance Criteria**

9. WHEN a master uploads a PNG, JPEG or WebP of at most 512 KiB with `PUT /account/branding/logo` THEN the api SHALL store it in S3 at `branding/<agencyId>/<new uuid>`, point `branding.logo` at it, delete the previous object (best effort, a failure is only logged), write `agency.branding_updated` with `detail.logo` `set`, and answer `logoUrl` `/api/branding/logo/<agencyId>?v=<uuid>`
10. IF the body's first bytes are not a PNG, JPEG or WebP signature THEN the api SHALL answer 415 `unsupported_image`, whatever `content-type` says; IF it is larger than 512 KiB THEN 413 `too_large`; IF S3 fails THEN 503 `storage_unavailable` and the brand SHALL keep its previous logo
    - an SVG sent as `image/png` -> 415; a 512 KiB PNG -> accepted; 512 KiB + 1 byte -> 413; a GIF -> 415
11. WHEN a master sends `DELETE /account/branding/logo` THEN the api SHALL remove `branding.logo`, delete the object (best effort), write `agency.branding_updated` with `detail.logo` `removed`, and answer `logoUrl` null
12. WHEN anyone calls `GET /branding/logo/:agencyId` for an agency with a logo THEN the api SHALL stream it with the stored `content-type`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`; without a logo, for an unknown or malformed id -> 404 `not_found`
13. WHEN the brand has a logo THEN the top bar and the login page SHALL show it (at most 32 px high in the top bar, 56 px on the login) next to the app name, and the favicon SHALL be the logo; WHEN the image fails to load THEN the page SHALL show the name alone
14. WHEN a master uses "Upload logo" in the Brand tab THEN the browser SHALL offer only PNG, JPEG and WebP files, show the new logo after upload, and show "Use a PNG, JPEG or WebP of up to 512 KB." on 413 or 415; "Remove logo" SHALL ask for confirmation and then remove it

### S3: the agency's own domain (P1)

**Acceptance Criteria**

15. WHEN the super-admin sets `domain` with `PATCH /admin/agencies/:id` THEN the api SHALL normalise it (trim, lower-case, drop one trailing dot), store it, write `agency.domain_set` with `{from, to}`, and answer the agency with `domain`; `null` or "" SHALL clear it
    - "Painel.AgenciaSol.com.br." -> "painel.agenciasol.com.br"; "https://x.com" or "x.com/a" or "localhost" or "10.0.0.1" or "x.com:8080" -> 400 `invalid_domain`
16. IF the domain is already another agency's (any case) THEN the api SHALL answer 409 `domain_taken`; IF it equals the host the super-admin's request came through THEN 422 `domain_in_use`; two requests at once for the same domain SHALL end with one 409 (unique index)
17. WHEN `GET /branding` is called with no session and the host is an agency's domain THEN the api SHALL answer that agency's brand with `pinned` true; the login page SHALL then show the agency's logo and name above the form and the title SHALL be its app name; a blocked agency's domain SHALL still show its brand
18. WHILE the host is an agency's domain, WHEN someone logs in with valid credentials THEN the api SHALL open the session on that agency as active agency when their access includes it, and IF it does not (another agency's person, the super-admin outside it, a member of a blocked agency) THEN answer 401 `invalid_credentials`, record a throttle failure and open no session
    18a. WHILE the host is an agency's domain, WHEN a request comes with a session whose access no longer includes that agency (agency blocked, membership removed) THEN the api SHALL answer it as logged out (401 `unauthenticated`, the panel goes to `/login`) and SHALL never fall back to another agency there; a session that includes it SHALL run with that agency active

18b. WHILE the host is an agency's domain, IF an invitation of another agency is viewed or accepted there THEN the api SHALL answer 404 `not_found` and create no user, membership or session

19. WHILE the host is an agency's domain, a session's `POST /me/agency` to another agency SHALL answer 404, and the top bar SHALL not show the agency selector (`pinned` true)
20. WHEN the super-admin opens `/admin` THEN each agency row SHALL show its domain or "—", the edit form SHALL have a "Custom domain" field with the hint "E.g.: panel.youragency.com.br. After saving, follow the README steps to point the DNS and turn HTTPS on."; the errors SHALL read "This domain already belongs to another agency." (409), "You are using this domain right now." (422) and "Invalid domain." (400); the master invite link SHALL be shown on the current origin and, when the agency has a domain, also as "On the agency's domain (once the DNS and HTTPS are active):" with the same token on the agency domain over https
21. IF the layout's call to `/branding` fails or times out (2 s) THEN the page SHALL render with the default brand, never an error page
22. The README SHALL have a "An agency's own domain" runbook: set the domain in Admin; the agency creates an A record to the server's IP (or a CNAME to a DNS-only host of the operator, never to a Cloudflare-proxied one, error 1014); the operator adds the domain to the `web` service in Dokploy (port 3000, HTTPS, Let's Encrypt); Dokploy applies domains only on deploy, so the operator redeploys through the CI `deploy` job (`workflow_dispatch` on a green `main`, never Dokploy's own Deploy button), knowing every service restarts and WhatsApp sessions reconnect without QR; then checks that `/login` there shows the brand; the escalation for the operator's DNS-only CNAME target goes to Renato

### S4: invites, resets and first pages carry the brand (P2)

**Acceptance Criteria**

23. WHEN an invite page renders THEN it SHALL show the brand of the invited agency (from `GET /invitations/:token` `brand`: logo and name above the form, colour); reset and setup pages SHALL show the brand of `/branding` for that host, like the login page

24. WHEN a master creates an invite or reset link in Team and the agency has a domain THEN the page SHALL show the link on the current origin and also on the agency domain over https, labelled as in criterion 20

25. The `x-forwarded-host` the web proxy sends SHALL be the `host` header that reached the web app with any port removed; a request with no `host` SHALL send none, and the api SHALL then treat the request as the default host

26. WHEN a user with no active agency, or with an agency but no company and not master, sees the top bar THEN it SHALL not show "Conversations" or "Numbers"; a super-admin with no membership SHALL see only "Admin" (and their name and "Sign out"); `/numbers` for such a user SHALL redirect to `/` like the inbox (settled mid-build)

## Out of scope

| Excluded                                                                                     | Why                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adding the domain to Dokploy and issuing the certificate from the panel                      | the vision wants infra provisioned by the SaaS, but this ties the code to Dokploy and needs its API key in the app; the runbook (criterion 22) covers the first agencies; backlog |
| Several domains per agency, or a subdomain per agency under the operator's domain (wildcard) | the vision asks for "custom domain"; a wildcard needs a wildcard certificate (DNS-01 with the operator's Cloudflare token)                                                        |
| Per-company brand                                                                            | the vision places the brand on the agency                                                                                                                                         |
| Brand on WhatsApp messages, e-mails, the `/status` page                                      | WhatsApp shows the number's own profile; there are no e-mails; `/status` is the operator's                                                                                        |
| Dark mode, fonts, a second colour                                                            | one main colour covers "colors" for the MVP (door 2)                                                                                                                              |
| Hiding the agency selector everywhere for users of one agency                                | it already shows only with more than one agency (05-accounts)                                                                                                                     |

## Assumptions

| Assumption                             | Chosen default                                                                    | Rationale                                                                                                                                          | Confirmed? |
| -------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Who sets the domain                    | the super-admin, not the master                                                   | a domain only works after the operator routes it (Dokploy, certificate), and a wrong domain can lock logins; the master sets name, logo and colour |            | y   |
| Login on an agency domain              | only that agency's people; everyone else gets the same answer as a wrong password | a brand on someone else's login page would mislead; the super-admin always has the main host                                                       |            | y   |
| Panel brand on the main host           | the active agency's brand, not the default                                        | the vision puts the brand "in the panel", and most agencies will start without their own domain                                                    |            | y   |
| Colours                                | one main colour, contrast >= 4.5:1 with white                                     | buttons have white text                                                                                                                            |            | y   |
| Logo formats and size                  | PNG, JPEG, WebP up to 512 KiB, no SVG                                             | SVG can carry script                                                                                                                               |            | y   |
| Blocked agency's domain                | keeps showing its brand on the login page; nobody can log in                      | showing the SuperBaileys brand would reveal the vendor to the agency's clients                                                                     |            | y   |
| Where brand settings live in the panel | a "Brand" tab in Team, masters only                                               | Team is the master's settings place already                                                                                                        |            | y   |

**Open questions:** none - all resolved by the product-owner proxy (Answers).

## Answers

- Q1 who sets the domain: "Accepted. The super-admin sets and clears `agencies.domain` in `PATCH /admin/agencies/:id`. The master can't edit the domain. [...] The master still sets the name, logo and color. Addition: the tab \"Brand\" shows the domain read-only: \"Custom domain: <domain>\". Without a domain, it shows \"Custom domain: none. Ask the instance administrator to configure it.\"" - criteria 8, 15, 20; Assumptions
- Q2 login on an agency domain: "Accepted. On an agency's domain, only who has access to that agency gets in. Everyone else gets the same `401 invalid_credentials` of a wrong password, with the failure recorded in the throttle and no session opened [...] Criteria 18a [...], 18b [...] and 19 also apply" - criteria 18, 18a, 18b, 19
- Q3 panel brand on the main host: "Accepted. On the main host, the panel shows the brand of the session's active agency. With no session, or no active agency, it shows the default brand (`SuperBaileys`, `#12805c`, no logo)." - criteria 1, 2
- Q4 colours: "Accepted. One main color, `#rrggbb` in lower case, with contrast of at least 4.5:1 against `#ffffff` [...] `422 low_contrast` [...] `--brand-weak` is derived in CSS and never stored." - criteria 3, 4, 5, 8
- Q5 logo: "Accepted. It takes PNG, JPEG and WebP up to 512 KiB (524288 bytes). The type is decided by the magic bytes [...] `413 too_large` [...] `415 unsupported_image` [...] \"Use PNG, JPEG or WebP of up to 512 KB.\"" - criteria 9, 10, 12, 14
- Q6 blocked agency's domain: "Accepted. The domain of a blocked agency keeps showing its brand at login, and nobody gets in [...] Sessions already open become signed out (criterion 18a)." - criteria 17, 18, 18a
- Q7 where: "Accepted. The brand settings sit in a tab \"Brand\" on the Team page, visible only to the master of the active agency." - criteria 6, 8, 14
- Q8 must never: "I change it. I accept the six lines [...] and add a seventh" (public brand routes reveal nothing beyond the brand, exact-keys test) - Must never row 6; criteria 1, 2, 12, 17
- Q9 missing or to cut: "I change it. Nothing to cut. [...] recorded in `.specs/STATE.md` as a known gap against the vision: \"provision the domain and HTTPS from the UI, without depending on one specific orchestrator\", in the phase 2 backlog. [...] Include in the tab \"Brand\" the read-only domain line [...] Renumber the criteria of S4 in order" - STATE.md backlog; criterion 8; S4 order

## Differences from the source

None - no binding capture; the vision doc is text and this plan follows it.

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding for scope and roles - "Brand: white-label already in the MVP.", MVP item 3, roles table, `agencies` data model
- `.specs/STATE.md` AD-003, AD-004, AD-017, AD-018, AD-020, AD-023, AD-024, AD-025 - binding - tenancy, storage, proxy, order
- Dokploy compose domains https://docs.dokploy.com/docs/core/docker-compose/domains - non-binding - runbook
- Cloudflare error 1014 https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1014 - non-binding - runbook
