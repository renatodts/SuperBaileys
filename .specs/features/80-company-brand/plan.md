# A company's own brand and domain

**Approved**: the change itself by Renato, 2026-12-22 19:50 UTC (two decision cards): brand and domain belong to the company, the agency's stay as the default, and the master and the company's admin edit them. It amends the vision, where white-label is the agency's. Plan details: approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner sub-agent), with the conditions below.
**Break the plan:** done with the approval. Accepted: a session made on a company's domain works only there (`user_sessions.company_id`, door 5) and no super-admin power exists there; the trigger is `SECURITY DEFINER` and locks the host; `panel_for_host` answers whatever the status, so an archived company's host stays pinned; an invitee with an account accepts with its password on a pinned host; `/me` lists that agency alone; `branding_for_host` answers the agency for a company's host; `companyId` is a required parameter of every rule and access is checked before a logo is stored; probes compare the company; company admins get the domain of the links.
**Conditions of the approval:** "exactly one company" is counted in the active agency; a reset link's second copy uses the company's domain only for who works in one company; the picker never offers the agency's default to a company admin; with registration off, a company's card says domains are not available; the guide says that moving a domain from the agency to a company takes it offline.
**Review:** approved with fixes by a fresh reviewer (`review.md`): no high finding, one medium, four low, two test gaps.
**Fix pass:** done. AD-100's row finished; the guides corrected (super-admins, archived companies) and a section added to the user guide; a reset link counts active companies only; tests added for live events, the password limit and the drawer's name. Finding 2 is accepted and written in AD-100: until a claim is live its host is not pinned, as in AD-067, and whoever controls that DNS could copy the login page anyway.
**Side effects check:** every row below done; the live events and tenant rows have tests in `company-domain-api.test.ts`.
**Docs check:** self-hosting guide, user guide, architecture, decisions index, STATE and the three `AGENTS.md` updated; `pnpm docs:check` passes.

## Problem

The brand (06-white-label, AD-026) and the custom domain (52-agency-domains, AD-067) exist only for
the agency. An agency serves several companies, and each one wants the panel its team opens to be
its own. Renato, 2026-12-22: "Custom domains and brand are part of the company, not of the agency."

When this ships, a company has its own name, logo, colour and domain. The agency's stay as the
default: for a company with none, for who works in several companies and before a company is known.

## Must never

| Must never                                                                          | Mechanism                                                                                                                                                                                   | Criterion |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Somebody of another company gets in, or sees another company, on a company's domain | one function decides the access of a request from its host; login, session, live events, agency switch and invitation accept all go through it                                              | 6, 7, 8   |
| One host belongs to an agency and a company, or to two companies                    | unique index per table and a trigger on both that locks the host and looks at the other table                                                                                               | 11        |
| A company admin changes another company's or the agency's brand or domain           | `requirePanel` in `packages/db`: no company means master only; a company means its admin or a master. RLS below it covers `companies`; on the agency's row `requirePanel` is the only guard | 2         |
| What an agency configured changes by this release                                   | additive migration; agency rows, routes and rules stay                                                                                                                                      | 5, 10     |
| A certificate for an archived company, or for a claim that was not proved           | `tls_allowed_for_host` asks for an active company of an active agency                                                                                                                       | 12        |

## Shape

Reuses the rules of `branding.ts` and `agency-domains.ts`: each takes the manager plus an optional
`companyId`; without it, it is the agency's, as today.

1. `companies` gains `branding`, `domain`, `domain_setup`, the same shapes as on `agencies` (door 1).
2. Host to panel: `panel_for_host(host)` and `panel_for_company(id)` (door 2) return the agency, the
   company if any, and both brands. `branding_for_host` stays for the version still running.
3. `requestAccess(db, req, userId, preferredAgency)` in `apps/api/src/session.ts` replaces the four
   places that pinned the agency by hand. On a company's host it keeps that company alone, and a
   master or super-admin acts there as an admin of that company, not of the agency.
4. Routes: `/account/branding*`, `/account/domain*` (agency) and the same under
   `/account/companies/:id/` (company), registered by one function.
5. Team > Branding: a picker chooses a company or the agency's default. The new Settings page
   (another thread) will move this tab; nothing here depends on where it sits.

| One-way door   | Literal shape                                                                                                                                               | Alternative rejected                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1. Columns     | `companies.branding jsonb not null default '{}'`, `domain text`, `domain_setup jsonb`; unique `lower(domain)`; trigger `panel_domain_unique` on both tables | a table of hosts: moves live agency data for no gain today                          |
| 2. Functions   | `panel_for_host(text)`, `panel_for_company(uuid)` -> `agency_id, company_id, company_name, company_branding, agency_branding`                               | changing `branding_for_host`: the previous version runs while the migration applies |
| 3. Logo        | key `branding/<agencyId>/<companyId>/<uuid>`, served at `/api/branding/logo/company/<companyId>?v=<uuid>`                                                   | the agency's route with a query                                                     |
| 4. `/branding` | gains `companyId` (null for the agency's)                                                                                                                   | none                                                                                |
| 5. Session     | `user_sessions.company_id uuid null` references `companies` on delete cascade: the company whose domain the login happened on                               | trusting the cookie's host: whoever controls the DNS can replay it elsewhere        |

## Criteria

1. A master or the company's admin sets the company's name, colour and logo, under the agency's rules (length, contrast, file type and size). Audited as `company.branding_updated` with the company.
2. An agent, an admin of another company and no session are refused (403, 403, 401); a company of another agency is 404 for a master and 403 for an admin. The agency's own brand and domain stay master only.
3. Which brand a company shows: the colour is its own, else the agency's. Name and logo go together: with either set, its logo (or none) and its name (or the company's name); with neither, the agency's name and logo.
4. After login on the main address or the agency's domain, who works in exactly one company and is not a master sees that company's brand; a master and who works in several see the agency's.
5. A company with nothing set shows the brand it shows today.
6. On a company's domain the login page already has its brand, and only its people and the agency's masters get in; anyone else gets the answer of a wrong password.
7. There, everybody sees that company alone, in every list, route and live event, and a master has the powers of an admin of that company only. A super-admin who is neither a master nor of the company does not get in. A session made there works only there, and one made elsewhere does not work there. A session that loses the company (removed, archived, agency blocked) ends there.
8. There, an invitation of another company, or of a master, is not found; one of that company is accepted, by who already has an account with its password.
9. An invitation to a company shows that company's brand, and the one-time link has a second copy on the company's domain, else on the agency's.
10. An agency's domain keeps working as before, for all its companies.
11. A host in use by any agency or company is refused as taken, when registered, when going live and when two requests race.
12. Registering, proof, HTTPS, going live, replacing, removing and the certificate permission work for a company as for an agency (AD-067), with its own limit of 5 verified domains in 7 days. An archived company gets no certificate.
13. The panel's Branding tab opens for company admins too; it says which company, or the agency's default, is being edited, and after saving it comes back to the same one.
14. On a custom domain, the phone drawer names the company when the brand is the company's, else the agency.
15. Every text exists in both languages, and works at 1280x800 and 390x844.
16. With registration off, a super-admin who is a master sets, changes and removes a company's or the agency's domain in the Domain tab, at once and without the proof, under criterion 11; not from the domain being changed. Everyone else reads it only. (Added 2026-12-23: Renato could not edit one in dev.)

## Side effects

| Item             | Applies? | Where                                                                     |
| ---------------- | -------- | ------------------------------------------------------------------------- |
| Audit sentence   | yes      | five `company.*` actions, 1 and 12                                        |
| Tenant isolation | yes      | columns on `companies`, whose RLS exists; new functions return brand only |
| Access           | yes      | 2, 6, 7, 8                                                                |
| Error texts      | yes      | `domain_taken` and `domain_limit` speak of a company too                  |
| Realtime         | yes      | the stream uses the request's access, 7                                   |
| Env var          | no       | `CUSTOM_DOMAIN_TARGET` serves both                                        |
| Migration        | yes      | additive                                                                  |
| Screen, copy     | yes      | 13, 14, 15                                                                |
| Deploy           | yes      | nothing to configure; the edge asks the same route                        |
| Decisions, docs  | yes      | AD-100, self-hosting guide, user guide                                    |

## Out of scope

- More than one domain per company; e-mails and installable app with the brand.
- Moving a domain from the agency to a company in one step: remove it there, then register it.
- The new Settings page.

## Slices

1. Database: columns, functions, trigger, rules and their tests (1 to 5, 11, 12).
2. api: access by host, routes, invitations (2, 4, 6 to 10, 12).
3. Panel: tab, links, drawer, texts, browser tests (9, 13 to 15).
4. Docs and AD-100.
