# Agency domains: own domain and HTTPS from the panel

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** pending

## Problem

An agency that wants its panel on its own domain depends on the operator for every step: the
super-admin types the domain in Admin, explains the DNS by hand, adds the domain to Coolify and
redeploys the web app. Nobody in the agency sees whether the DNS is right or whether HTTPS works,
and an installation outside Coolify has no described way to get the certificate at all.
Evidence: backlog item `dominioui` and the known gap of 06-white-label ("provision the agency's
domain and HTTPS from the UI, without depending on a specific orchestrator").

When this ships, an agency master registers the domain in the panel, copies the DNS records,
and watches it go from pending to verified to certificate active, with no operator step per
domain on an installation whose operator turned agency domains on once.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| An agency takes over a host it does not control (the panel's main host, another agency's domain, a domain left pointing here) | a claim changes nothing public; `agencies.domain` (what pins a host, AD-026) is written only after the TXT record with the claim's random token is seen | 3, 5, 6 |
| A certificate for a domain that is not verified, was removed, or belongs to a blocked agency | the TLS edge asks the api before it issues or renews; `tls_allowed_for_host` answers true only for the live domain of an active agency | 11, 12 |
| One agency burning the installation's certificate quota | 5 live-domain changes per agency in 7 days, counted from `audit_log` | 8 |
| A working domain going down while its replacement is being set up | claim and live domain are stored apart; the live one changes only when the new one verifies | 7 |
| The check being used to reach internal addresses | the HTTPS probe connects only to public addresses (`guardedLookup`), follows no redirect, reads at most 64 KiB and shows only a fixed code | 10 |
| Production routing changing because this was merged | with `CUSTOM_DOMAIN_TARGET` unset the panel offers no registration, the api refuses it, and no edge runs; compose profile `domains` is off by default | 2, 13 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| Caddy `on_demand_tls` calls `ask` with `?domain=` before issuing, and again before loading a stored certificate after a restart; a refusal fails the handshake | sandbox | 2026-12-21, Caddy 2.11.9 + Pebble 2.10.3: allowed host got a certificate, refused host got a TLS alert and no order |
| Traefik 3.8 sends a TLS name it has no router for to a `HostSNI(*)` passthrough router, TLS-ALPN-01 included, and keeps serving its own hosts | sandbox | 2026-12-21, Traefik 3.8.3 with Coolify 4.7.13's flags: own host stayed on Traefik, other host got its certificate from Caddy through it |
| Coolify's default catch-all (`default_redirect_503`) wins over that router, so it must be off | sandbox | 2026-12-21: with the file 503, without it Caddy answers |
| Traefik with an HTTP-01 resolver answers `/.well-known/acme-challenge/` itself (404), so Caddy must use TLS-ALPN-01 | sandbox | 2026-12-21, same lab |
| PROXY protocol v2 from Traefik gives Caddy the browser's address, and Caddy drops a client-sent `X-Forwarded-For` | sandbox | 2026-12-21: `X-Forwarded-For: 6.6.6.6` from 127.0.0.2 reached the backend as 127.0.0.2 |
| Let's Encrypt limits (50 certificates per registered domain a week, 5 failed validations per host an hour, 300 orders per account in 3 h) | doc | https://letsencrypt.org/docs/rate-limits/ |
| A new DNS record may take minutes to hours to show, because resolvers cache a missing name | doc | RFC 2308 |

## Shape

Reuses the white-label rules (`branding.ts`, AD-026), the SSRF guard of `@superbaileys/ai`, the
public `GET /branding` as the probe target and `Card` / `Modal` from `@superbaileys/ui`. The rules
that change an outcome (claim, what counts as verified, status, limit, who may get a certificate)
live in `packages/db/src/agency-domains.ts` and are tested there; DNS and HTTPS are injected.

1. master, Team > Branding -> `PUT /account/domain` -> `claimDomain` (new) - stores the claim and
   its token in `agencies.domain_setup` (door 1); returns the records to create
2. `POST /account/domain/check` -> `checkAgencyDomain` (new, api) - looks up TXT and addresses,
   probes `https://<live>/api/branding`
3. `recordDomainCheck` (new) - under the agency lock: a claim with both records right becomes
   `agencies.domain` (exists), with its audit row; stores the results
4. browser -> the TLS edge (Caddy, `infra/edge`, door 2) - first visit to a new host
5. edge -> `GET /internal/tls-allowed` -> `tls_allowed_for_host` (door 3) - 200 or 403
6. edge -> web -> api (exists) - the host pins the agency as today

```mermaid
sequenceDiagram
    participant M as Master (Team, Branding)
    participant A as apps/api
    participant D as packages/db agency-domains
    participant E as TLS edge (Caddy)
    participant B as Browser on the domain
    M->>A: 1. PUT /account/domain
    A->>D: claimDomain
    M->>A: 2. POST /account/domain/check
    A->>D: 3. recordDomainCheck
    B->>E: 4. TLS handshake
    E->>A: 5. GET /internal/tls-allowed
    A->>D: tls_allowed_for_host
    E->>A: 6. through web, pinned by host
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | `agencies.domain` keeps its meaning (the host that pins the agency); it is now also written by a master through a verified claim. AD-026's "set only by the super-admin" is superseded in part by the new AD |
| stored data | `agencies.domain_setup` jsonb, null for every existing row; an agency with a domain and no setup counts as verified by the operator |
| readers | Team > Branding (card instead of the last line), Admin agency list and invite links (unchanged, read `domain`) |
| shared code | `setAgencyDomain` shares its write with the claim and drops a claim for the same domain - callers: `apps/api/src/accounts-routes.ts`, `packages/db/test/branding.test.ts`; `forward` in `apps/web/lib/proxy.ts` refuses `/api/internal/*` - caller: `apps/web/app/api/[...path]/route.ts` |

```mermaid
erDiagram
    agencies ||--o{ audit_log : "domain changes"
```

New: nothing related - one column on `agencies`. One-way constraint kept: `lower(domain)` unique.

```mermaid
stateDiagram-v2
    [*] --> pending : master registers
    pending --> verified : TXT and address right
    pending --> [*] : cancelled
    [*] --> verified : super-admin sets it
    verified --> active : HTTPS answers as this agency
    verified --> error : no HTTPS after 10 minutes
    error --> active : HTTPS answers
    active --> error : HTTPS stops answering
    verified --> [*] : removed
    active --> [*] : removed
    error --> [*] : removed
```

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `GET /account/domain` | - | `{enabled, live, claim}` | 200; 401; 403 | master of the active agency |
| `PUT /account/domain` | `{domain}` | same | 200; 400 `invalid_domain`; 409 `domain_taken`, `domains_disabled`; 422 `domain_in_use`; 429 `domain_limit`; 401; 403 | master |
| `POST /account/domain/check` | - | same | 200; 401; 403 | master |
| `DELETE /account/domain/:domain` | - | same | 200; 404; 422 `domain_in_use`; 401; 403 | master |
| `GET /internal/tls-allowed` | `?domain=` | empty | 200 allowed, 403 not | the edge, on the internal network; the web proxy answers 404 for `/api/internal/*` |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. Stored claim | `agencies.domain_setup jsonb` = `{claim?: {domain, token, at, check?}, live?: {domain, at, check?}}`, read tolerantly like `branding`; the token is 32 hex characters | writing the claim to `agencies.domain` with a flag: the release still serving would pin the host at once |
| 2. TLS edge | optional Caddy (`infra/edge`): on-demand TLS with `ask`; in front of web on a plain Docker host (`--profile domains`), behind an existing Traefik as a passthrough target (`infra/coolify/edge.yml`) | calling the Coolify API per domain: ties the product to one orchestrator |
| 3. Permission to issue | `tls_allowed_for_host(text) returns boolean`, `SECURITY DEFINER` | reading through the owner pool on a request path (AD-018) |
| 4. DNS records | `TXT _superbaileys.<domain>` = `superbaileys-verify=<token>`; `CNAME <domain>` to `CUSTOM_DOMAIN_TARGET`, or `A` to its address | address alone: whoever registers first owns any domain that points here, the main host included |

- Nothing else in this change is hard to reverse

## Criteria

### S1: register and verify a domain (P1)

A master registers a domain, sees the records and sees it verified.

**Acceptance Criteria**

1. WHEN a master sends a valid domain THEN the system SHALL store a claim with a new random token,
   write `agency.domain_requested` to the audit log, leave `agencies.domain` as it was, and return the
   TXT and the CNAME / A records to create; registering the same pending domain again keeps its token
2. WHERE `CUSTOM_DOMAIN_TARGET` is unset the system SHALL answer `enabled: false`, refuse `PUT` with 409
   `domains_disabled`, and the card SHALL show the live domain, if any, with no registration
3. WHEN a check sees the claim's TXT value and the right address THEN the system SHALL make it the agency's live domain and write `agency.domain_set` with the person checking
   - TXT right, address elsewhere → still pending; address right, TXT of another agency → still pending
   - two TXT values on the name, one right → verified
4. The system SHALL count the address as right only when the domain has at least one address and every one
   of them is an address of the target
   - A here and AAAA elsewhere → wrong; behind a proxy such as Cloudflare → wrong
5. IF the domain is already another agency's live domain THEN the system SHALL refuse it with 409
   `domain_taken`, both when registering and when a check would make it live (race)
6. IF the domain is the host in use or `CUSTOM_DOMAIN_TARGET` THEN `PUT` SHALL answer 422 `domain_in_use`
7. WHILE a new domain is pending the live domain SHALL keep working and stay listed
8. IF the agency had 5 domains go live in the last 7 days THEN `PUT` SHALL answer 429 `domain_limit`
9. IF the DNS lookup itself fails (timeout, server failure) THEN the system SHALL keep the previous
   results and report `lookup_failed`; a name that does not exist counts as a missing record

### S2: HTTPS status and permission to issue (P1)

**Acceptance Criteria**

10. WHEN a check runs for a live domain THEN the system SHALL request the public brand route over HTTPS on it and report
    `active` when a valid certificate answers with this agency's id; otherwise `verified` for the first
    10 minutes after it went live and `error` after that, with `certificate`, `unreachable` or `other_site`
    - a domain resolving to a private address → `unreachable`, no connection made
    - checks run one at a time per agency and at most every 10 seconds; an extra one returns the last state
11. The system SHALL answer `GET /internal/tls-allowed` 200 only for the live domain of an active agency
    - other case → 200; claim only → 403; blocked agency → 403; removed → 403; unknown or missing → 403
12. The web proxy SHALL answer 404 for `/api/internal/*`
13. The system SHALL ship a Caddy edge that issues on demand only after that permission: compose profile
    `domains` (ports 80 and 443, the panel's own host in `PANEL_DOMAIN`) and a Coolify stack for
    the same edge behind Traefik (door 2)

### S3: the card in Team > Branding (P1)

**Acceptance Criteria**

14. WHEN a master registers a domain on the card THEN it SHALL show the records with a copy button each, and
    whether each was found
15. WHILE the tab is open and a domain is pending or without HTTPS the card SHALL check on opening and every 15
    seconds, and "Check now" SHALL check at once; status is one of pending, verified, certificate
    active, error, with one line on what to do
16. WHEN a master confirms Remove or cancels a pending domain THEN the system SHALL drop it, audit it and show
    the form again; IF the master is using that domain THEN 422 `domain_in_use` and nothing changes
17. The Admin edit panel's domain field SHALL point to the Branding card instead of the README

## Side effects

| Item | Applies? | Where |
| --- | --- | --- |
| Audit sentence | yes - `agency.domain_requested`, `agency.domain_cancelled` | 1, 16 |
| Tenant isolation | yes - a column on `agencies`, no new table | 1 |
| Access | yes - master only; company admin 403 | S1 routes |
| Error texts | yes - `domains_disabled`, `domain_limit` | 2, 8 |
| Env var | yes - `CUSTOM_DOMAIN_TARGET` (api), `PANEL_DOMAIN` (edge) | 2, 13 |
| Migration | yes - additive column and function | door 1, 3 |
| Screen or control, Copy | yes | S3 |
| Logs | ids and codes only | 10 |
| Deploy, Docs, Decisions | yes - self-hosting guide, architecture, new AD | docs check |
| Queue, Realtime, Dependency, WhatsApp, Contact data, Paid service | no | - |

## Out of scope

| Excluded | Why |
| --- | --- |
| Turning this on in production (edge app, DNS target, proxy setting, env) | needs Renato's explicit OK; asked with the exact change after the merge |
| Checking domains while nobody has the card open | the check runs when the card opens; no notification exists to deliver the result |
| Several domains per agency, wildcard domains | not requested; `agencies.domain` is one |
| Moving the existing hand-made domain to the edge | it keeps its certificate in the current proxy |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Who registers | the agency's master; the super-admin keeps the field in Admin, without DNS proof | the backlog asks for it in the agency's panel; the operator already vouches today | n |
| Proof of control | a TXT record besides the CNAME / A | without it any master could take the main host | n |
| Automatic checks | only while the card is open | no job and no notification needed | n |
| Limit | 5 live changes in 7 days per agency | far above real use, far below the certificate quota | n |
| Merge before production is ready | yes, the feature stays hidden until the operator sets the variable | merging is safe and reversible | n |

**Open questions:** the five `n` rows above, for the product-owner proxy.

## Answers

- none yet

## Differences from the source

None - no binding capture

## Sources

- Backlog item `dominioui` (dashboard Backlog, read 2026-12-21) - binding text - scope and security
- AD-017, AD-018, AD-025, AD-026, AD-030 - constraints
