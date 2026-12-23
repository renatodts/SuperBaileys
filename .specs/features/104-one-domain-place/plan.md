# 104-one-domain-place

A domain is changed in one place, and no two agencies or companies can have or register the same one.

**Approved**: 2026-12-23 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken.
**Break the plan:** 4 medium, 5 low. Taken: the tab does not wait for the list, the words about powers and the hold, the e-mail of a new
master counts as unsaved. Accepted: see Out.
**Side effects check:** the rows below; api, database and browser tests.
**Docs check:** self-hosting guide, 82-settings-page (19, 21), STATE, decisions index; the user guide needed no change.
**Review:** fresh reviewer, 2 medium and 3 low, all fixed or stated in Out. Visual gate on 12 real screenshots: clear, easy and organized,
all pass; its notes on the question and on the place of the error are taken.

## Request

Renato, 2026-12-23 (translated): "It makes no sense that the domain can be changed both on the AGENCIES page and on the brand and domain
one. Make just a button to manage it, saying that the form will lose what was not saved, and redirect there with the right agency picked.
And VALIDATE whether the domain is not already in use, so there are no duplicates." His screenshot is the agency form with the field
"Custom domain".

## Problem

The super-admin's agency form sets a domain at once, beside the tab that registers it with its DNS. And only domains in use are
unique (indexes and the trigger of AD-100): two agencies can register the same host at once, and the second learns it only at the end.

## Must never

| Must never                                                                  | Mechanism                                                                                           | Criterion |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------- |
| A super-admin who is no master of an agency loses its domain                | the tab Domain of that agency, on routes of the super-admin alone                                   | 3         |
| Somebody else than a super-admin changes another agency's domain            | the route checks `session.isSuperAdmin`, as every `/admin` route; it is false on a company's domain | 3         |
| A host left in an old registration stays blocked                            | a registration holds its host for 7 days from its start or its proof; the audit log names it        | 5         |
| The answer names who has the host                                           | one code, `domain_taken`                                                                            | 4         |
| The migration fails, or breaks a registration, on a host repeated before it | the trigger checks only a host that changes; a repeated one still ends with one owner               | 6         |

## Criteria

1. The agency form SHALL show the domain to read, or that there is none, with one button "Manage domain"; saving the form never changes it.
2. The button SHALL ask first, IF a field was changed and not saved; then open Brand and domain, tab Domain, on that agency.
3. For an agency the super-admin is no master of (or whose switch is refused), the button SHALL open a tab Domain beside Details, with the
   same card: register, follow, change, remove; by hand while registration is off, as in 80-company-brand criterion 16. A reload keeps
   it. Anybody else gets 403, an unknown agency 404.
4. Registering or setting a host that another agency or company has live or is registering SHALL answer 409 `domain_taken`, ignoring case
   and a trailing dot, also for two at the same moment (the database decides).
5. IF an agency or company already has that registration, even an old one, THEN registering it again changes nothing. A registration SHALL hold its host for 7 days from its start or its proof. After that another may register it; the one that proves it and
   answers over HTTPS first has it, and the other sees that it is taken.
6. Domains and registrations from before SHALL stay as they are.

## Side effects

| Row         | Applies | What changes                                                                                   |
| ----------- | ------- | ---------------------------------------------------------------------------------------------- |
| Access      | yes     | new routes under `/admin/agencies/:id/domain`, super-admin alone; `GET /admin/domains` is gone |
| Migration   | yes     | 0077 replaces the function and both triggers; no data changes                                  |
| Error texts | yes     | `domain_taken` speaks of a registration too, in both catalogs                                  |
| Audit       | yes     | the same actions, by the super-admin                                                           |
| Screen      | yes     | the agency form, its tab Domain, the address; checked by a fresh agent on real screenshots     |

## Out

- While the version before runs against the new trigger, or after a rollback, a repeated registration answers 500 there; nothing is written.
- With registration switched off, one left from before still holds its host until its 7 days end.
- Whoever registers the same host again and again keeps it from others. A company's registration is cancelled by its admin or a master of
  its agency, not by a super-admin who is neither.
- A blocked agency may register a domain, but gets no certificate until it is unblocked, as before.

- `PATCH /admin/agencies/:id` still takes `domain`: the web of the version before sends it during a deploy. Remove it after the next version.
- A host kept outside the instance by the operator (another proxy) while registration is on: it needs the same records as any other.
