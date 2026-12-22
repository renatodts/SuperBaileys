# 79-store-sales

A person of the store's team creates, changes or gives up a sale from the store's own panel. Phase 3 of the contract Renato closed
on 2026-12-22 19:41 UTC. It follows 78-store-messages (AD-098) and 70-store-sale-link (AD-089).

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, 2026-12-22, with the title rule and
findings 1 to 6 taken

**Break the plan:** 2026-12-22, the same agent, 13 findings.

- Taken: a `saleVersion` above ours (a restored backup) is `sale_changed` and lifts our version above it (1), as does an answer of the
  store with a newer one (2); a sale that starts over in another store forgets request and renewal (3); `terms_shape` of what
  exists is computed by the migration (4); "Try again" locks the store before the deal (5); data of another contact never fills this
  one (6); the store's old sum goes with any change (7); the version grows exactly once (8); the contact counts as told in every
  answer that has the sale (9); a refunded order does not hold the sale (10); the database's clock (11); one deadline (13).
- Known (12): a "Renew link" made by the version before this one, during the deploy, has no `renewedAt`; clicking again fixes it.

**Settled mid-build:** the kind of a request is `create`, `change` or `loss` in one column; the panel's reason of a loss is a fixed text in Portuguese,
as the other texts kept with a deal.

**Side effects check:** walked. Gaps fixed: "Try again" locked the deal before the store; the simulated store renewed for any new version; the list of
tables in the tests.

**Docs check:** `store-contract.md` (new section, `renewedAt`, `requestId`, simulated store), `user-guide.md` (new section), `decisions.md`, STATE,
the AGENTS of db and e2e.

**Review:** `review.md`, seven findings, none critical or high; six fixed, one accepted.

## Problem

The store's team sells by phone or in person and has to open this panel to register the sale, get the link and come back. When this
ships, their click in the store's panel makes the won deal here, the store gets the sale in the answer, and both sides show the same.

## Must never

| Must never                                                       | Mechanism                                                                                                            | Criterion |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| One click makes two sales                                        | `store_requests` is unique by store and `requestId`, written with the deal; looked up again under the contacts' lock | 2         |
| A click over an old screen undoes what somebody changed here     | `saleVersion` against `deal_sales.changed_version`, under the deal's lock                                            | 5         |
| A repeat of what worked sounds like a conflict                   | the `requestId` is looked up before anything else                                                                    | 2, 5      |
| Something is done and the store hears that it was not            | every refusal comes before the transaction commits; screens, events and the sweep after it cannot change the answer  | 1         |
| A paid order's sale is changed or lost                           | the state the store told and its order, both looked at under the lock                                                | 7, 8      |
| An expired link renews because of a contact                      | `renewed_at` changes only by a request applied and by "Renew link"                                                   | 6         |
| A message, a bot or an owner comes with the sale                 | the deal is written directly, without owner or conversation; nothing of the inbox is called                          | 3         |
| The store is never told of a loss of a sale it learned by answer | the sale made by a request counts as told (`tried_at`), and so does its contact                                      | 8         |
| One company reads or changes another's deal                      | the tenant of the store address, forced RLS, deal looked up by company                                               | 1         |

## Shape

- Migration: table `store_requests` (forced RLS; `id`, tenant, `store_id`, `request_id`, `kind` sale|loss, `made` for the one that
  created the deal, `deal_id` without a key so a deleted deal never lets a repeat make another, `requested_by`, `requested_by_id`,
  `created_at`; unique `(store_id, request_id)`); `deal_sales.request_id`, `renewed_at`, `terms_shape`, `changed_version`.
  `track_deal_sale` also keeps `terms_shape` (products, discount, shipping, received; or `lost`) and, when it differs, sets
  `changed_version` to the new version. Rows that exist get both from the deal as it is.
- `packages/store`: `readRequest` reads the two new types; `SaleWon` gets `requestId?` and `renewedAt`; the simulated store asks for
  sales and follows the `renewedAt` rule.
- `packages/db/src/deal-create.ts`: `insertWonSale`, a won deal with products and terms in one go, for any caller; `store-sales.ts`:
  `planSale` (what a request needs before the store is read), `applySale`, `applyLoss`.
- `apps/api/src/store-requests.ts`: reads `/info` and `/products` once between the two, outside a transaction.
- `apps/web`: the deal page says "Asked for by the store, by Bia" and who gave it up; events of both types; history.

```mermaid
sequenceDiagram
  participant L as Store
  participant A as api
  participant D as Postgres
  L->>A: sale.requested, signed
  A->>D: known requestId? answers the sale as it is
  A->>L: GET /info and /products (5 s at most)
  A->>D: store shared, contacts, deal, sale: check and write, version now
  A->>L: 200 sale
  D-->>L: sale.won by the queue, same version
```

Locks: the store (shared), contacts of the company, the deal, its sale. The version is written before the answer by running the
deferred triggers inside the transaction.

## Answers

200 `{ sale }` with the `data` of `sale.won`; a loss is 200 `{ applied: true }`. 422 `{ error, message, field? }`: `invalid`,
`sale_not_found`, `sale_not_won`, `sale_changed`, `sale_already_paid`, `unknown_variant`, `sold_out`, `not_for_sale`,
`discount_too_high`, `ambiguous_contact`. 503: `store_off` (also with the sending of sales off), `store_changed`,
`store_unavailable`, `busy`. The `message` names the product when it is one.

## Criteria

### S1 - A sale is asked

1. A signed `sale.requested` answers within 15 s. A wrong field is 422 `invalid` with its place, also a product twice, none, more
   products or units than `/info` allows, `received` without `receivedCents`, a change without `saleVersion`. Unknown fields are
   ignored. After any other first answer than 200 nothing is stored.
2. The same `requestId` twice, or two at once, is one sale; the repeat answers the sale as it is now, before anything else is looked
   at and without reading the store. When it is no longer won, 422 `sale_not_won`. The `requestId` of another kind of request is
   `invalid`.
3. Creating: the contact is the one of `contact.id`, also joined to another; else by WhatsApp with or without the ninth digit; else
   by e-mail in the field of the store page; else a new one, source `store`. Two with the same e-mail and no phone: 422
   `ambiguous_contact`; with a phone, a new one. Only an e-mail and no field chosen: `invalid`, `data.contact.email`. A name alone makes a contact;
   nothing at all is `invalid`, `data.contact`. Only what is empty is filled: name, e-mail, and the number when no other contact has it.
   The deal is born won, without owner, in the first stage of the default funnel, with the store's names and prices; no
   message, bot or conversation. Its title is the first product and how many more; a change never rewrites it. The agent's discount limit and the lock of received money do not apply; the discount limit of
   `/info` does.
4. Creating with `received: false` refuses `sold_out` (also fewer units than asked; `available: null` never ends) and
   `not_for_sale`. `received: true` refuses neither. A product that is not in `/products` is `unknown_variant` in both.
5. Changing: 422 `sale_not_found` when it is no sale of this store, `sale_not_won` when reopened or lost, `sale_changed` when products,
   discount, shipping, received money or the status changed after `saleVersion`. A version that changed only the contact or renewed the
   link does not count. A stock is never a reason. A product already in the sale is never `unknown_variant`: gone from the store it
   keeps its name and price. When it is asked as received, all products already there keep theirs; else they take the price of now. The contact is filled, never changed.
6. A change replaces products, discount, shipping and received money, always grows the version, once, and sets `renewedAt`. "Renew
   link" sets it too. A contact, a merge or the creation do not. `requestId`, the last one applied, and `renewedAt`, or null, are in
   every `sale.won`, in the reading of changes and in the answer; a sale born here has no `requestId`. `receivedCents` is kept as it
   came.
7. A sale whose order is paid is not changed: 422 `sale_already_paid`.
8. `sale.loss_requested` makes the won deal lost in one step: one `sale.lost`, also when the `sale.won` had not left. Already lost,
   reopened, or deleted is 200 `{ applied: true }` and nothing changes; a reopened deal stays open, and
   its history says that the store gave up. A paid order: 422
   `sale_already_paid`. One that is no sale of this store: `sale_not_found`.
9. The store that does not answer `/info` and `/products` in 5 s, or answers wrong: 503 `store_unavailable`, nothing written, and the
   queue of sales is not held.
10. The deal page says who of the store asked for the sale and who gave it up; the history has each change with who asked; the
    events page lists each request with ids and codes, and opens the deal. `requestedById` is only stored.

## Slices

S1 migration, contract, rules, api (1-9). S2 panel, events, simulated store, docs (10).

## Side effects

Outbox and feed (version, `renewedAt`), contacts outbox, board and lists by realtime, reports of won deals (the deal has no owner),
queue of the inbox (nothing), AI context of deals (no link), merge and erasure of a contact (deal follows), deleted deals.

## Out of scope

`linkSentAt` (phase 4), cancelling or refunding an order, a sale without the store, choosing owner or funnel from the store.
