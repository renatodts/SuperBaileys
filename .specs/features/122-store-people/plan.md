# The store's people are the panel's people

**Approved**: 2026-12-24 (S1 and S2, then S3) - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES" (the changes are in Must never, 5, 7, 9, 10 and Assumptions)
**Break the plan:** round 1 - critical: 0, high: 3 - a column of what the link gave could not tell an owner set by hand (now the deal's own history tells it, 5); relinking somebody who left depended on when they last sold (5); ids of the store before the address moved could repeat (2). Medium: 4, all fixed: people are read from the requests and never written, so nothing is missed while v0.1.0 runs; the link takes the lock a sale already holds. Round 2, with S3 - critical: 0, high: 3 - nobody could be linked before a first sale (PUT); an old link came back with a repeated id (2); a list of the store before could be kept for the new one (10). Medium: 4, all fixed in 5, 10, 11, 14

**Side effects check:** audit sentence, tenant isolation, access, realtime, migration, screen, copy, docs - gap found: the erased deal's sentence of `deal.store_owner`, fixed

## Problem

The same person sells here and in the store's own panel. A sale made there is born here without an owner (79-store-sales criterion 3), because the store says only a name and an internal id. So "Only mine" in Sales hides it from who made it.

When this ships, an admin says once who each person of the store's panel is here. Their sales, the ones already there too, have them as the owner, and an alert shows while somebody is left.

## Must never

| Must never                                                      | Mechanism                                                                                                                                                                                | Criterion |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A link undoes an owner that somebody chose or removed by hand   | a sale whose history has a change of owner is never touched; the link writes an action of its own                                                                                        | 5         |
| A sale made while the link is being saved is left without owner | both hold the lock of the workspace's contacts (`lockContacts`), as every sale of the store already does                                                                                 | 3, 5      |
| A person of another workspace becomes an owner                  | the user is checked as a member, on the link and again on each sale                                                                                                                      | 3, 4      |
| The people of one store are taken for those of another          | only requests and links since `site_since` count                                                                                                                                         | 2         |
| The contract is changed here alone                              | `GET /team` and what `requestedById` is for were proposed and accepted by both sides on 2026-12-24, through Renato. The store hears nothing: no trigger of its queues fires on the owner | 3, 10     |
| A store that does not answer empties the list                   | only a good answer writes, and nobody is ever taken off for not being in it                                                                                                              | 10        |
| The e-mail undoes what an admin chose                           | it links only who waits                                                                                                                                                                  | 11        |
| Somebody who left loses the sales they made                     | leaving moves no sale, and a new link takes sales only from a user who is still a member                                                                                                 | 5         |

## Shape

1. `packages/db/src/schema.ts` + migration: `store_panel_users`, the store's list and the links
2. `packages/db/src/store-panel-users.ts` (new): the people, of the list and of `store_requests`; the owner of a new sale; the link
3. `packages/db/src/store-sales.ts`, `deal-create.ts` (exist): a new sale has the linked user as its owner
4. `apps/api/src/store-routes.ts` (exists): the routes
5. `apps/web/app/sales/store/people-card.tsx`, `app/sales/people-alert.tsx`, `lib/store-people.ts` (new), `store-parts.ts`, `store.tsx`, `sales.tsx` (exist): the part "People" of the store, and the alert

States of a person: waiting (nobody chose, or the user is no longer a member), linked, nobody (chosen: this person does not use this panel).

## Surface

| Route                           | Answer                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /store-people?workspaceId` | `{ storeId, people: { id, name, email, active, sales, state, user: { id, name } \| null }[], users: { id, name, email }[] }`; `storeId` null without a store; admins only: 403 for an attendant, 404 for another workspace |
| `PUT /stores/:id/people`        | body `{ personId, userId }`, `userId` null for nobody; answers `{ sales }`, how many changed owner; 403, 404 (also a person neither in the list nor with a sale), 422 `invalid_owner`                                      |
| `POST /stores/:id/people/read`  | reads `GET /team` now; `{ read }`, false when the store did not answer it well; 403, 404, 429 `store_rate_limited`, counted apart; asked once each time the part opens; `deal` is told only when something changed         |

## Landing

| One-way door                                    | Literal shape                                                                                                                                                                                                                                                                                                                                              | Alternative rejected                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1. `store_panel_users`                          | `id, workspace_id, store_id, person_id text, name text null, email text null, active boolean null, user_id uuid null -> users on delete set null, nobody boolean default false, seen_at`; unique `(store_id, person_id)`; forced RLS; goes with the store. A row is somebody of the store's list, or a choice; who only sold is read from `store_requests` | a row for each person as they sell: the version before this one would not write it |
| 2. AD-143: `requestedById` says whose a sale is | it was kept for the record alone (AD-098, AD-099). It still gives no access and is never shown; who created the sale counts, not who changed it later                                                                                                                                                                                                      | matching by the name that comes with it: names repeat and change                   |

## Criteria

### S1: whose a sale is (P1)

1. The people of a store SHALL be the ones of its list (S3) and who made a new sale in its panel (`create` requests with `requestedById`), each once, with the newest name. Who only asked for a message, a change or a loss is not one.
2. Only requests and links since `site_since` SHALL count: when the address moves to another store its people start from nothing, also when an id repeats, and the owners of the sales of before stay. A row kept from before loses its link when the id comes again.
3. A new sale of a linked person SHALL have the user as its owner. IF the user is no longer a member of the workspace, or the request has no `requestedById`, THEN the sale has no owner. What the store hears SHALL not change.
4. Only an admin of the workspace SHALL link: to a member of it, or to nobody. Two people of the store may be the same user.
5. WHEN a person is linked, or linked again, THEN in the same transaction (the deals locked before their history is read) the sales they created, whatever their status, that have no owner or have the user of the link before, SHALL have the new user as owner, or none with "nobody". A sale whose owner somebody chose or removed by hand stays as it is, and so do the ones of a user who is no longer a member. Each deal that changed has its line of history, and the link has one in the workspace's (`store.person`).
6. After the commit the screens SHALL hear it (`deal`, without an id), so Sales reads again.

### S2: choosing, and the alert (P1)

7. Settings, Sales, Store SHALL have the part "People", right after "Connection": each person of the store with how many sales they made there, and a choice of one member of the workspace, with the e-mail, or "Doesn't use this panel". Who waits comes first and shows "Choose who this is", never a choice already made. A choice is saved at once: a toast says who was linked and how many sales changed owner, or an error toast and the choice goes back. It can always be changed. With nobody yet, it says that people show up here when the store lists them or with their first sale in its panel.
8. The line of the part SHALL say how many are waiting, as a problem, or how many are linked.
9. WHILE somebody waits, whoever may link SHALL see one alert at the top of Sales, on the three tabs, for the workspace on screen: up to two names and "and N more", one sentence with what it causes, and the button "Link people", an address that opens the part in the same workspace. It leaves by itself when nobody waits. An attendant never sees it, and their page does not ask for it.

### S3: by e-mail, by itself (P1)

10. The panel SHALL read `GET /team` of the store (`{ people: [{ id, name, email, active }] }`, with the store API key, after the same check of environment as any read) when the store is tested or turned on, every hour (15), and when an admin opens the part "People" (at most as often as "Test connection"). A good answer keeps each person's name, e-mail and `active`. IF it answers anything else (404 while the store has no such route, 401, 429, 503, silence, a broken list) THEN nothing changes, no error shows, and neither the check nor turning on fails. Who is not in the list any more stays. The list is dropped if the connection changed since it was asked for, and one with the same id twice is broken. It is kept in a transaction of its own, after the test or turning on, and a failure to keep it fails nothing.
11. WHEN a good list is kept THEN each person who waits and whose e-mail, ignoring case, is the one of a member SHALL be linked to them, with the effects of 5. The e-mail links only who has no user and no "nobody", so it never changes a choice of an admin, nor who was linked and left the workspace. It never links to a user that another person of the store already has: an e-mail somebody left may be given to another. Two ids may be one user only by hand. WHEN the e-mail of a linked person changes in the store, also to the one of another user, THEN the link SHALL stay, however it was made: the id says who they are. What the e-mail links is in the history as done by e-mail, never by the admin who opened the part. Linked people whose sales have no owner, made while another version ran, get theirs in the same step, also when the store gave no good list.
12. Who left the store (`active` false) and made no sale there SHALL not wait: no alert. Who left and has sales waits like anybody, and the list says that they left the store.
13. WHEN the store is turned on in its connection dialog and somebody still waits THEN the dialog SHALL say how many and offer "Link people", which opens the part.
14. E-mails of the store's people are shown only in that part, to admins, go to no log and no model, and name and e-mail leave with the user they are of when that account is erased; the next list brings them back while the store still has the person.

### S4: always up to date (P1, asked by Renato on 2026-12-24 after the first real reading)

15. WHILE a store is on, its team SHALL be read when it is turned on and every hour, apart from the daily check of the orders, so nobody has to open the part "People" for the links to be made. A reading that fails is tried again in an hour, changes nothing and shows no error. The stores connected before this are read at the first sweep. Nothing changed tells no screen.
16. WHEN a signed `team.changed` comes from the store THEN the team SHALL be read again at once, also when a reading was under way. Nothing that comes in the message is read, kept or logged; the page of events has a line of it. It is optional for the store, an addition to the contract that Renato asked for and passes on to it.

One-way door 3: `stores.team_due_at timestamptz not null default now()` and `stores_to_read_team()` (ids only), in migration 0088. Rejected: a key in Redis, because which store is due is in the database (AD-093).

## Out of scope

| Excluded                                        | Why                                                                         |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| Sales without `requestedById`                   | nothing says whose they are; an admin picks the owner on the deal, as today |
| Purchases on the store's site                   | nobody of the team made them                                                |
| Who asked for a message, a change or a loss     | they do not make somebody the owner of a sale                               |
| Creating a user here from a person of the store | access is given by invitation only                                          |

## Side effects

| Item             | Applies? | Where                                                                                    |
| ---------------- | -------- | ---------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | 5: `store.person`, `deal.store_owner`                                                    |
| Tenant isolation | yes      | door 1; two workspaces in the test                                                       |
| Access           | yes      | 4, 9                                                                                     |
| Realtime         | yes      | 6                                                                                        |
| Migration        | yes      | adds only; the version in production ignores both                                        |
| Screen, copy     | yes      | 7 to 9, both catalogs, visual review                                                     |
| Contact data     | no       | people of the team, not contacts                                                         |
| Logs             | no       | nothing logged                                                                           |
| Docs, decisions  | yes      | store contract (what `requestedById` is for), user guide, `AGENTS.md` of db, api; AD-143 |

## Assumptions

| Assumption                                          | Chosen default | Rationale                                                                     | Confirmed? |
| --------------------------------------------------- | -------------- | ----------------------------------------------------------------------------- | ---------- |
| The alert is at the top of Sales, not on every page | yes            | it is where the sales are missing, and admins open it; nothing else is broken | proxy      |
| Old sales follow the link without asking            | yes            | inferred from his complaint, which is about sales that exist                  | proxy      |
| "Nobody" ends the alert for that person             | yes            | a person of the store may not work here; it can be changed                    | proxy      |

## Sources

- Renato, 2026-12-24 (translated), after opening the part in dev: "from time to time link the right people, when synchronizing; it was out of sync and opening the dialog synchronized it"; "it doesn't need to be so often: at installation and every hour"; "or when the store sends a webhook of it".

- The store's answer, passed on by Renato on 2026-12-24: it accepts `GET /team`; asks that several of its ids may be one user; an e-mail is never given to another person; only `sale.requested` with `saleId: null` says whose a sale is; ids come in every request since the first; 401, 404, 429 and 503 are not an empty list. All confirmed. The same day it corrected one point: a changed e-mail keeps the id, so the same id may come with another e-mail, and a link made by e-mail has to stay (11).

- Renato, 2026-12-24 (translated): "the filter 'only mine' hides mine that were made in the store's panel. It looks like integration is missing; when connecting the store here, create an option to select the matching users; for the ones not selected, show an alert somewhere visible and important of the platform, to who has the permission to change it. But do the matching by the registered e-mail by itself (many companies use the same employee e-mail as standard)."
