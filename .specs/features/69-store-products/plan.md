# Store connection and the store's products on a deal

Stage 1 of five of the store integration. **Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 14, 2 by 20 and door 7, 3 by 10 and door 6, 4 by 2, 5 by 1 and Must never, 6 by Differences - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 0, high: 1, medium: 5, all fixed - H1 the api cannot tell that the price changed since the person saw it: the save carries the price seen, only compared (14); M1 a slow read lands on a connection changed meanwhile: revision compared under lock (5, 14); M2 a new origin kept the old store's other secrets: cleared (4), and door 5 for products of another store; M3 page views eat the limit of saves: one comparison per page open, separate limits (20, 21); M4 stage 1 creates won deals with products before sending exists: door 6; M5 `http` for the simulated store, the size of the answer and the deletion of a deal (1, 11, Entities)

**Settled mid-build:** a failed read of the store answers 503, already used by the api, instead of 502, which proxies in front of the panel may replace with their own page.

**Side effects check:** audit, tenant isolation, access, error texts, realtime, env var, migration, screen, copy, dependency, logs, decisions, docs - gaps found and fixed: a section on `STORE_MODE` in the self-hosting guide; still to do after the merge: `STORE_MODE=test` in the dev api

**Docs check:** user guide, self-hosting, architecture, development, testing patterns, root and package `AGENTS.md`, e2e - store pages, package, tables, variables and routes added

**Review:** fresh sub-agent, 2026-12-22 - critical: 0, high: 0, medium: 4, low: 5 (`review.md`)

**Fix pass:** all nine fixed, with tests

## Problem

A company sells the products of its online store in WhatsApp chats, but the panel knows neither the
products nor their prices: an attendant types a value into the deal and may quote an old price. The
store is another system, with another database, and each company may have a different one.

When this ships, a company admin connects the store (its address and four secrets), tests the
connection and turns it on; anyone of the company picks the store's products on an open deal, with
the price and stock of that moment, and the deal's value becomes their sum. SuperBaileys publishes a
neutral **store contract**: any store that answers it can be connected, and no store's name or rule
is in the code. A simulated store answers the same contract, so nothing here waits for a real one.

Nothing about a customer or a deal leaves SuperBaileys in this stage: only two reads of the store.

## Must never

| Must never                                                              | Mechanism                                                                                                                         | Criterion |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A secret comes back to a screen, a log, an audit row or an error        | sealed columns, views say only "filled in"; the answer of the store is read into known fields and never logged or shown raw       | 3, 7      |
| The store's key is sent to an address it was not typed for              | another origin asks for the read key again; no redirects; private addresses refused                                               | 4, 8      |
| A test install talks to a live store, or a production one to a test one | the store says `test`; compared with `STORE_MODE` on every read, not only on the test button                                      | 9         |
| A person or a client types a product's price                            | name and price come from the store, read by the api at the save; the price the client says it saw is only compared, never written | 14        |
| The value of a deal disagrees with its products                         | both are written in one transaction under the deal's lock; a typed value is refused while there are products                      | 17, 18    |
| A store that is down blocks the rest of the deal                        | the deal page reads the database only; the store is read apart, and its failure shows in the products section alone               | 20        |
| A company without a store notices a change                              | no store on and no products: the deal page has no products section                                                                | 12        |
| A real store's name is in the code, a screen or the contract document   | neutral examples; a search before the pull request                                                                                | 1         |
| Saving one product reprices the others                                  | only a new or increased product, or "Update prices", takes the price of now                                                       | 14        |
| Another company sees the store or its products                          | RLS with composite tenant keys; 404                                                                                               | 2, 13     |

## External behavior

The contract is `docs/store-contract.md` (new), taken from the text Renato approved
(`/mnt/project-files/store-integration/prompt-romantize.md`). Its routes do not exist in a real store
yet, so the simulated store is the only thing it can be verified against now; checking a real one is
left to the dev environment when the store's team says it is up. A store that departs from it gets an
error with a reason, never a guess.

- `GET {base}/info` and `GET {base}/products`, `Authorization: Bearer <store's read key>`.
- Unknown fields are ignored; a missing or wrong field makes the answer invalid.

## Shape

- `packages/store` (new): `contract.ts` (zod schemas of the answers, version `1`), `client.ts`
  (`readStore`: both reads in parallel, through `sendHttp` of `packages/ai`), `sim.ts` (the simulated
  store) and its command `pnpm store:sim`.
- `packages/db/src/stores.ts` (connection) and `deal-items.ts` (products of a deal): every rule.
- `apps/api/src/store-routes.ts`; `apps/web/app/sales/store` (page) and `app/sales/[id]/products.tsx`.

```mermaid
sequenceDiagram
  participant W as Panel
  participant A as api
  participant S as Store
  W->>A: PUT /deals/:id/items (list opened, new list, prices seen)
  A->>A: access, status, store on
  A->>S: GET /info + GET /products
  S-->>A: test, limits, prices, stock
  A->>A: lock deal, compare with the seen list, write items and value
  A-->>W: ok; realtime `deal`
```

## Entities

- `stores`: company, `base_url`, `active`, four sealed secrets (nullable but the read key), the last
  check (`checked_at`, `check_code`, `store_name`), `revision` (grows with each change of the address, a
  secret or on/off). A company has at most one, kept by a lock on the
  company, not by a unique index, so more than one later needs no migration.
- `deal_items`: deal, store, `variant_id` (the store's id, text), `name`, `variant`, `price_cents`,
  `quantity`, `position`, `priced_at`. Unique by deal, store and variant.
  Deleted with its deal (`ON DELETE CASCADE`).

## Surface

| Route                           | Who                   | Answers                                                                                                                           |
| ------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /stores?companyId=`        | company admin, master | `{ store: view or null }`; 403 an agent, 404 another company                                                                      |
| `POST /stores`                  | same                  | 201 view; 400 `invalid_store` `{field}`; 409 `store_exists`                                                                       |
| `PATCH /stores/:id`             | same                  | view; 400 `invalid_store`, `store_key_required`                                                                                   |
| `POST /stores/:id/test`         | same                  | `{ ok, code?, name?, products?, view }`; 429 `store_rate_limited`                                                                 |
| `POST /stores/:id/active`       | same                  | view; turning on: 409 `store_check_failed` `{code}`, `store_changed`                                                              |
| `GET /deals/:id/store-products` | member                | `{ store, limits, products, readAt }`; 409 `store_off`; 503 `store_unavailable` `{code}`; 429                                     |
| `PUT /deals/:id/items`          | member                | `{ id }`; 409 `items_changed`, `deal_closed`, `store_off`, `store_changed`; 422 `invalid_items` `{reason, name?, max?}`; 503; 429 |
| `PATCH /deals/:id` with a value | member                | new: 409 `value_from_products` while the deal has products                                                                        |
| `GET /deals/:id`                | member                | new: `products: { store: {name} or null, items }`                                                                                 |

Codes of a failed read: `unauthorized` (401, 403), `not_found` (404), `other_environment`,
`other_contract`, `other_currency`, `invalid_answer`, `busy` (429, 5xx), `refused` (another status),
`redirect`, `timeout`, `too_large`, `blocked_address`, `unreachable`, `key_unreadable`.

## Doors

1. Migration `0055`: tables `stores` and `deal_items`. Additive.
2. The store contract, version `1`: public, other teams build against it. Changes only with Renato.
3. The id in `stores.id` will be part of the address the store calls in stages 3 and 4, so a
   connection is edited or turned off, never deleted and created again.
4. `STORE_MODE` (`production` by default, `test` in the dev environment) and `STORE_SIM_HOSTS`.
5. A deal may hold products the store no longer has, also after the company moves to another store.
   Stage 2 must refuse to send such a sale and say which product to change.
6. Deals won before sending exists may hold products. Stage 2 needs its own starting moment (compare
   `closed_at`), never "won and with products": the owner decided that old sales are never sent. A store
   turned on in this stage may only be read: stage 2 sends nothing until an admin fills in the missing
   secrets and turns sending on, as a separate switch.
7. The store charges its own price of the moment it receives a sale. Stage 2 must show the difference
   from the deal's prices before the deal is won.

## Criteria

### S1 - The contract, its client and the simulated store

1. The client reads `/info` and `/products` of a base address that may have a path
   (`https://store.example/api/integration` + `/info`), each with the bearer key, a 15 s limit and at
   most 2 MB (`sendHttp` takes the size; its default stays 256 KB), and gives name, limits and products, or one of the codes of Surface. It never throws for
   what the store does. The simulated store (`pnpm store:sim`, and in tests) answers the contract, checks
   the key, and can be told to be slow, down, refuse, answer garbage, change price, stock and `test`. The contract document
   and the simulated store name no real store.

### S2 - The connection

2. A company admin or master opens **Sales › Store** (a button beside "Deal fields"; on a phone, in "More options"), and saves the
   address and the secrets. An agent gets 403 and does not see the button; another company, 404.
3. The four secrets are: the signing secret of what we send, the one of what the store sends (both
   `whsec_` and the base64 of 24 to 64 bytes), the store's read key and our read key (16 to 500
   printable characters without spaces). Only the store's read key is needed to save; each of the others may come later,
   and the screen says which are filled in. No two may be equal. No answer, log or audit row carries one.
4. The address is `https`, without user, query or fragment; a final `/` is dropped; at most 300
   characters. Saving another origin (scheme, host, port) without typing the store's read key again
   answers `store_key_required` and, when saved, clears the other three secrets not typed again: they
   belong to the old store. Otherwise a blank secret keeps the stored one.
5. Any change of the address or of the read key clears the last check; a change of the address also
   turns the store off. The result of a read that started before such a change is thrown away: turning on
   and saving products answer `store_changed`, a test shows its result without storing it.
6. A second connection of the same company answers `store_exists`, also when two saves race.
7. The history of the company (Audit) says who connected, changed (which fields), turned on and turned off the
   store, with no secret.
8. "Test connection" reads the store with the saved data and shows its name, how many products it has
   and whether it is a test store, or what went wrong in words that say what to check. The result
   and its time stay on the page. At most 20 tests a minute per company.
9. A store whose `test` differs from this install's mode, whose contract is not `1` or whose currency
   is not `BRL` is refused on every read, with its own message.
10. A new store starts off. Turning on reads the store at that moment and is refused with the reason if
    the read fails. Turning off always works. "On" in
    this stage only lets the panel read the store.
11. Private and local addresses are refused. Only with `STORE_MODE=test` may the operator name hosts of
    simulated stores in `STORE_SIM_HOSTS`, which may also use `http`; the api does not start with that list in production mode.

### S3 - Products on a deal

12. With the store on, the deal page has a "Products" section for every member of the company. Without
    a store on, it shows only if the deal already has products.
13. "Choose products" lists the store's products with price and stock of now, found by name or variant
    (accents and case ignored), and says when one is sold out, not for sale or how many are left. A product
    not for sale is listed only if it is already on the deal.
14. The person picks products and quantities, sees subtotal and total, and saves. For a new
    product, or more units of one already there, the api reads the store again and stores its name,
    variant and price of that moment. Any other product keeps its stored price and time. The save also carries the price
    shown for each new or increased product, and for every one when prices are updated: if the store's is another, the save answers `invalid_items` / `price_changed`, and the dialog shows the new prices to
    save again. The same product cannot be there twice.
15. More products or units than the store's limits are refused with the limit. A new product, or more
    units of one already there, must be for sale and in stock (`available` null means not counted). One
    already there with the same or fewer units stays, even sold out or gone from the store; one gone
    keeps the last price.
16. If the products changed since the person opened the dialog, the save answers `items_changed` and
    the dialog keeps what was picked.
17. The deal's value becomes the sum of price times quantity, in the same transaction, also on the board
    and in totals. The dialog says that it replaces a value typed before. Over the deal's maximum value
    is refused. A save that only takes
    products or units out needs no store, not even on; with none left, the deal has no value.
18. While there are products, the value field is read-only and a typed value sent to the api answers
    `value_from_products`.
19. Products change only on an open deal; a won or lost one shows them and says to reopen it. The deal's
    history has one line per save, with the products and the value before and after. Other open screens refresh.
20. An open deal with products compares their prices with the store's once, when the page opens (not on
    each live refresh): a changed
    price (old and new, saying that the store charges the new one), a product sold out, short in stock or gone is marked, and "Update prices" saves the
    current ones. If the store does not answer, the products stay on screen with the time of their price
    and the reason.
21. Each company reads the store at most 60 times a minute to show products and, apart, 60 to
    save them.

## Not in this stage

| What                                                 | Why                                 |
| ---------------------------------------------------- | ----------------------------------- |
| discount, agreed shipping, money received, the link  | stage 2                             |
| anything sent to the store; its addresses to call us | stages 2 to 4                       |
| products when creating a deal, and by bots or the AI | not in the approved stage           |
| the e-mail field and who may give a discount         | stages 2 and 4, with what uses them |
| a second store of a company                          | decision 9: one for now             |

## Side effects

| Item             | Applies? | Where                                                                        |
| ---------------- | -------- | ---------------------------------------------------------------------------- |
| Audit sentence   | yes      | 7, 19: `store.create`, `store.update`, `store.on`, `store.off`, `deal.items` |
| Tenant isolation | yes      | 2, 13                                                                        |
| Access           | yes      | Surface                                                                      |
| Error texts      | yes      | `storeErrorText` in both catalogs                                            |
| Realtime         | yes      | 19: kind `deal`; a store turned on or off publishes `deal` without ids       |
| Env var          | yes      | 11: `STORE_MODE`, `STORE_SIM_HOSTS`; dev api in Coolify gets `test`          |
| Migration        | yes      | additive                                                                     |
| Screen, copy     | yes      | both sizes, both languages, e2e with the simulated store                     |
| Dependency       | yes      | no new third-party one; a new workspace package                              |
| Contact data     | no       | products say nothing of the contact beyond the deal                          |
| Logs             | yes      | none added; 3                                                                |
| Decisions, docs  | yes      | AD-088; store contract, user guide, self-hosting, architecture, AGENTS       |

## Assumptions

None left open.

## Answers

Renato, comments of 2026-12-22 on the discovery document, "Approved" on each of its nine decisions. For
this stage: neutral names with `GET /info` (7), one store per company with the database ready for more
(9), limits belong to the store and are only checked here before (contract), "the price is not typed".

By the product-owner proxy, 2026-12-22: Q1 Sales › Store, admins and masters - yes. Q2 only the read key
is needed to save - yes, naming what is missing. Q3 the value is the sum and cannot be typed - yes, a
service goes in its own deal. Q4 only open deals change products - yes for this stage. Q5 stock is needed
only for what is added - yes. Q6 stored prices never change alone - yes, and the mark says what the store
charges. Q7 no deletion of a connection - yes. Q8 not in the new-deal form - yes.

## Differences from the source

- The discovery puts the page "Store" in the company's settings; the panel has no such page, so it is
  Sales › Store. Confirmed: product-owner proxy, Q1.
- The four secrets are asked for on one page, but the three that nothing uses yet may come later.
  Confirmed: product-owner proxy, Q2.

## Sources

- discovery https://claude.ai/artifact/FGqAWRwqcLFBsZeinJPuwz, stage 1 - binding
- `/mnt/project-files/store-integration/prompt-romantize.md`, then `contrato-original.md` - binding, the first wins
- `.specs/STATE.md` AD-003, AD-006, AD-034, AD-066, AD-082, AD-084 - binding
