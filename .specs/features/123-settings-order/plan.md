# Settings in a clearer order

**Review:** see `review.md` (1 high, 1 medium, low ones; screens: 5)
**Fix pass:** done; what was accepted is in `review.md`
**Approved**: 2026-12-24 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES", all applied. The way to Platform on a workspace's domain was chosen by Renato himself: "option A with a notice, and in a new tab. Security message, on the authorized domain"
**Break the plan:** round 1 - critical: 0, high: 4 - `panel_host_held` is not for the app role (the owner connection asks); the real flag of the super-admin is lost on a pinned host (a field of its own, never a permission); Platform would vanish after a save of the profile (built inside `me()`, tested); the port is dropped by the proxy (https and a dotted name only). Medium, all applied: registrations of any age, a check again on read, a former organization's domain, the return after signing in, zero workspaces, the Domain tab

## Problem

Renato used the panel on 2026-12-24 and found Settings hard to read: operation mode and currency share a tab called General though they have nothing in common; the default brand is a tab of Platform while
the workspace's brand is in Brand and domain, and its text does not say what happens on a custom domain; the theme takes most of the menu under his name; Workspace is the last item of the menu; two menu
buttons with a dark fill sit side by side; some texts explain that a change is saved instead of showing it; and Platform is missing, without a word, when he enters by a workspace's domain.

When this ships, each subject is in one place with its own name, and what was done is said by a toast.

## Must never

| Must never                                                                 | Mechanism                                                                                                                           | Criterion |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A login made on a workspace's domain gets power over the platform (AD-100) | `requestAccess` does not change: the api still answers `isSuperAdmin: false` and 403 there; the menu only leads to the main address | 9         |
| Anybody but the super-admin sees Platform on a workspace's domain          | `/me` has `platform` only when the user of the session is a super-admin                                                             | 8         |
| The menu leads to an address of somebody else                              | the address is written only from a super-admin's own request on a host that is no workspace's, live or registered; https only       | 10        |
| An old link to the default brand or to General ends nowhere                | `?tab=brand` of Platform redirects; the tab id `mode` stays                                                                         | 3, 5      |

## Shape

1. `apps/web/lib/settings.ts` (exists): order and groups of the categories, tabs of Platform, Brand and domain for the super-admin, Platform on a workspace's domain
2. `apps/web/app/settings/settings.tsx`, `menu.tsx`, `brand.tsx`, `mode.tsx`, `currency.tsx`, `[section]/page.tsx` (exist)
3. `packages/ui/src/menu.tsx`, `menu.css` (exist): a group of choices drawn as one row of icons; three-dot buttons without a fill
4. `apps/web/app/chrome.tsx` (exists): the theme as that row
5. `apps/api/src/main-address.ts` (new): remembers in Redis where the super-admin opens the main address; `routes.ts` puts it in `/me`
6. switches that save at once and did not say so: `bots/tools/offered-tools.tsx`, `bots/mcp/list.tsx`, `bots/skills/list.tsx`, `bots/switch.tsx`, `bots/conversation-bot.tsx`, `settings/workspaces.tsx`

Data: no migration. One Redis key, `panel:main-address`; without it the menu still shows and explains itself.

## Surface

| Route     | Answer                                                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /me` | on a workspace's domain, for a super-admin alone: `platform: { address: string or null }`. Absent for everybody else and on the main address |

## Criteria

### S1: the menus

1. The menu of Settings SHALL be My profile, Workspace, a line, People, Service, Sales, Brand and domain, Privacy, a line, Platform; who lacks a category does not see it, nor a line with nothing on one side. The drawer of a phone is the same.
2. In the menu under the person's name the theme SHALL be one row: its name and three icon buttons (system, sun, moon), the chosen one marked, each with its name for a tooltip and a screen reader. Picking one changes the page at once and leaves the menu open. ← and → walk the row; for ↑ and ↓ it is one stop, on the chosen icon; Home, End, Enter, Space and Esc work as before.

### S2: one subject, one place

3. Platform SHALL have no tab General: "Operation mode" and "Currency" are a tab each, before Audit. The address `?tab=mode` still opens the first.
4. Brand and domain SHALL hold the default brand too. For the super-admin, in the Workspaces mode, the selector at its top offers the workspaces they manage and, apart, "Default brand"; with it picked there is only the brand, since it has no domain. A super-admin who manages no workspace gets the category with the default brand alone.
5. Platform SHALL have no tab of the default brand; `/settings/platform?tab=brand` goes to it in Brand and domain.
6. The brand card SHALL say where that brand appears, before and after signing in, on the main address and on a custom domain: the default one in the sign-in of the main address and wherever a workspace has no brand of its own; and, after it, for who works in several; a workspace's on its own domain from the sign-in on, and on the main address after signing in, for who works only in it. In Personal: everywhere, the sign-in included.

### S3: what was done is shown, not explained

7. No text of the panel SHALL say that a change is saved at once (the only one, in the dialog of an AI connection, goes away in the thread of his item 5). Every switch of the files in Shape 6, and what saved in silence in People, Pipelines, fields, tags, brand and the admins of a workspace, answers with a success toast after the api said OK. The help of "Mark messages as read" SHALL speak only of the ticks. The three-dot buttons SHALL have no fill, and where one is on a line inside a card or panel that has its own, no outline either.

### S4: Platform on a workspace's domain

8. On a workspace's domain, a super-admin SHALL see Platform at the end of the menu of Settings. It opens a notice: for security the platform opens only on the authorized address, which it names, with a button that opens `/settings/platform` there in a new tab; signing in there comes back to it. Nobody else sees it. Settings is in the main navigation for them, also when they only answer conversations there.
9. The api SHALL keep refusing everything of the platform there (`/admin/*` answers 403).
10. The main address is the last one where a super-admin opened the panel on a host that belongs to no workspace, live or being registered. Only https and a dotted name count. Until it is known, or if it became a workspace's since, the notice says to open the panel once on the main address.

## Out of scope

| Excluded                                                                 | Why                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| The AI connections and their dialog, with the sentence Renato pointed at | another thread, at the same time (his item 5)                                                           |
| Queues called sectors, "New queue", the switch of typing                 | another thread (his items 9 and 10)                                                                     |
| Full power of the super-admin on a workspace's domain                    | who controls that domain's DNS could take a session of the whole platform (AD-100); Renato chose not to |

## Side effects

| Item              | Applies? | Where                                                                                     |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| Access            | yes      | 8, 9: api test on a workspace's domain, super-admin and not                               |
| Screen or control | yes      | all: both sizes, light and dark, visual review                                            |
| Copy              | yes      | keys in both catalogs                                                                     |
| Logs              | no       | nothing logged                                                                            |
| Docs, decisions   | yes      | user guide, self-hosting guide, ui-guidelines, AGENTS.md of web, api and ui, a new AD row |

## Assumptions

| Assumption                                                                        | Chosen default                       | Rationale                                                                          | Confirmed? |
| --------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------- | ---------- |
| "Unstick them, or vertical tabs, or more in the tab": the first of his three ways | a tab each, in the row that is there | a third column of vertical items beside two menus leaves too little room for lists | proxy      |
| Platform on a workspace's domain leads to the main address                        | yes, with a notice and in a new tab  | it gives him the menu without giving the domain any power                          | Renato     |

## Sources

- Renato, 2026-12-24, items 1, 2, 3, 4, 6, 7, 8 and 12 of his list, with a screenshot of each
