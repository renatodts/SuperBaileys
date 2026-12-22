# 84-new-deal-form

One "New deal" form, the same on the board, in the chat and on a contact: the store's products, discount, shipping, money received
and the company's deal fields in one place, saved in the funnel or closed as a sale in one click. Stage 2 of the sales redesign Renato
approved on 2026-12-22 20:45 UTC ([proposal](https://claude.ai/artifact/PN5o1jhmJHYRyJyLXC8Zzu),
[screens](https://claude.ai/artifact/Rom9La4JmDKKBcHda3XXG3)). It follows 63-sales-pipelines (AD-082), 69-store-products (AD-088),
70-store-sale-link (AD-089) and 79-store-sales (AD-099). Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, 2026-12-22, with findings 1 to 7
taken before the build

**Break the plan:** 2026-12-22, the same agent, 10 findings.

- Taken: an id chosen by the browser could reach another company's sale through `track_deal_sale`, so the api keeps making the id and the
  form sends a `requestId` (1); Enter in a search or a quantity never submits (2); a deal that existed is shown as it is, never as
  sold (3); the discount is capped by the limits the store says at the save (4); after a close the board shows won deals (5); the
  history of the creation has products, terms and fields (6); picks that will not be saved are said (7); the store is told at once (8);
  a filled form asks before it is thrown away (9).
- Not taken: a panel newer than the api during the deploy (10), since the api is deployed first (AD-049).

**Side effects check:** walked. Applied: audit sentence (`deal.create` says products, terms and fields), access (two companies on both new
reads and on the save), error texts, realtime, migration (additive), screen, copy, decisions. Gaps fixed: the fold's line had the look of a
button; the board's list of orders took its contact picker from a file that no longer has it.

**Docs check:** `user-guide.md` (the form, "Show when creating"), `decisions.md`, STATE, the AGENTS of db, web and e2e. `architecture.md` needs
nothing: no table, queue or package is new.

**Review:** `review.md`, nine findings, one high; all fixed.

## Problem

A sale takes nine clicks, three dialogs and two tabs: the form asks for a value that the products replace later, and knows neither the
products nor the company's fields. When this ships a person picks products, types the discount and the fields, and closes the sale with
its link, without leaving the screen.

## Must never

| Must never                                                  | Mechanism                                                                                                  | Criterion |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------- |
| One click, or a repeat after a lost answer, makes two deals | the form sends one `requestId`, unique in the company; it is looked up first and inserted once             | 6         |
| A sale is closed at a price the person did not see          | the store is read again for the save, and each price is compared with the one on the screen                | 4         |
| A person gives more discount, or marks money, than allowed  | `termsPower` and the checks of `setDealTerms`, shared by both routes                                       | 5         |
| Half a deal: created without its products or fields         | deal, products, terms, fields and result are one transaction; the store is read before it, holding nothing | 3         |
| Enter in a field closes a sale                              | the form's submit is "Save in the funnel"; closing is only its own button; searches do not submit          | 9         |
| A store that is down stops people from creating deals       | the value takes the place of the products, with the reason and a way to read again                         | 8         |
| A field's value outlives the field                          | `lockDealFields` before any row, as every save of values (AD-082)                                          | 3         |
| The store misses a sale, or hears of it twice               | the trigger `track_deal_sale` writes the version at the commit, as for every won deal (AD-089)             | 7         |

## Shape

- Migration: `deal_fields.show_on_create boolean not null default true`; `deals.request_id uuid`, unique with the company.
- `packages/db/src/deal-create.ts`: one insert, `insertDeal`, under `createWonDeal` (AD-099 (6)) and `createDeal`, which moves here and
  takes `requestId`, `fields`, `items`, `terms`, `won`. `prepareDeal` says what must be read before the save: a deal that exists already, the
  store, or nothing. `deal-items.ts` and `deal-terms.ts` give their checks (`priceNew`, `checkTerms`) instead of copies.
- `packages/db`: `dealForm(companyId)`: the fields to show, whether there is a store and it takes sales, and what this person may do to
  the terms. `companyStoreToRead`: the store of a company for a member.
- api: `GET /companies/:id/deal-form` (database only), `GET /companies/:id/store-products` (same answer as the deal's, same limit a
  minute), `POST /deals` with the new keys, `showOnCreate` in `/deal-fields`.
- web: `apps/web/app/sales/new-deal.tsx` with rules in `lib/new-deal.ts`. The product list and the terms fields are taken out of
  their dialogs (`products.tsx`, `terms.tsx`) and used by both; a field's input is taken out of `FieldsEditor`.

```mermaid
sequenceDiagram
  participant P as Form
  participant A as api
  participant D as Postgres
  participant L as Store
  P->>A: GET deal-form, then store-products
  A->>L: GET /info and /products
  P->>A: POST /deals {requestId, items, terms, fields, won}
  A->>D: exists already? else what to read
  A->>L: GET /info and /products (only with products)
  A->>D: fields lock, store shared, contact, stage: insert all
  D-->>L: sale.won by the queue, when won and sending
```

Locks: the company's field values (shared), conversation, the store (shared), contact, stage, then the new rows.

## Criteria

### S1 - One save (database and api)

1. `GET /companies/:id/deal-form` answers a member of the company `{ store, sending, can, fields }` without reading the store; `fields`
   are those with "Show when creating" on, in order. Another company's: 404 or 403 as `/assignees` does.
2. `GET /companies/:id/store-products` answers what `/deals/:id/store-products` does, and what this person may do to the terms. Store off or none: 409 `store_off`. It never
   answers a key or an address.
3. `POST /deals` with `items`, `terms`, `fields` and `won` writes all of it or nothing. Without the new keys it does what it did. With
   products `valueCents` is refused (`value_from_products`) and the value is products - discount + shipping. `terms` without products:
   409 `no_products`. An unknown field or an invalid value: 422 `invalid_field` with its key.
4. The products take the store's names and prices of now; a price other than the one seen is 422 `invalid_items` `price_changed`, and
   sold out, not for sale, short stock, too many and repeated are refused as in `PUT /deals/:id/items`. A store that does not answer:
   503 `store_unavailable`, nothing written.
5. The discount above the person's limit, or the store's at that moment, and money marked by who may not, are refused as in `PUT /deals/:id/terms`.
6. A deal of the company with that `requestId` already there: 409 `deal_exists` with its id, before the store is read and whatever else
   the body says; two at once make one; another company's is never seen nor touched.
7. `won` creates the deal already won, in the stage, owner and conversation chosen, with one history line that says products, terms and
   the fields filled; with products and a store
   that takes sales, the store hears of it once, at version 1. A later change is version 2, as today.

### S2 - The form

8. The same form opens on the board (which asks for the contact), in the chat and on a contact. With a store on: its products, with a
   search; "Discount, shipping and money received" appears when there is a product. Without a store, or while it does not answer:
   the value, with the reason in the second case, and "Try again". What was picked comes back when the store does, and meanwhile the form
   says it will not be saved. With a store and no product picked, "Type only the value" opens the value.
9. "Save in the funnel" creates it open. The other button closes the sale: "Close sale and get link" with products and a store that
   takes sales, else "Close sale". The total is beside the buttons. Enter never closes a sale, and in a search or a
   quantity it does nothing. While the store is being read, closing waits. A second press while saving does nothing.
10. The company's fields show with their own input, none required. Pipeline, stage, owner, date and title come filled in, folded under one
    line that says them; it opens by itself when the error is in one of them.
11. After closing with a link, the same dialog shows the sale: its state, the link when it arrives, "Send on WhatsApp". Without
    one, it closes and the list or board shows the deal (won deals after a close).
12. A lost answer followed by a second press never makes another deal: the form shows the one that was created,
    open or won as it is.
13. The title is the contact's, as today, and follows the contact picked until the person types one.
    Closing a form with something typed or picked asks first; while saving it does not close.

### S3 - Fields

14. A deal field has "Show when creating", on by default, in "New field" and in its editor. A contact's field does not accept it.

## Slices

S1 (1-7), S2 (8-13), S3 (14), then docs and e2e.

## Side effects

| Item              | Applies? | Where                                                                                          |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------- |
| Audit sentence    | yes      | `deal.create` with `won` (sentence exists), `deal_field.update` (exists)                       |
| Access            | yes      | 1, 2: two companies                                                                            |
| Error texts       | yes      | `deal_exists` in `salesErrorText`; the form shows store, terms and sales codes through one map |
| Realtime          | yes      | `deal` published after the commit, as today                                                    |
| Migration         | yes      | additive, with a default                                                                       |
| Screen or control | yes      | 8-13 at both sizes, `english.spec`                                                             |
| Copy              | yes      | both catalogs                                                                                  |
| Contact data      | no       | same tables                                                                                    |
| Decisions         | yes      | AD-104                                                                                         |

## Decided by the product owner

1. Value without products, with a store on: yes, by a quiet "Type only the value"; hidden once a product is picked.
2. The title is the contact's, as today (never the name saved on the phone), editable.
3. A sale may be closed with neither products nor value; the total then says "No value".
4. No final question: the total is by the button, and money received that differs is warned in the form.

## Out of scope

The deal page with one next step (stage 3), the chat's panel (stage 4), Sales in two tabs and settings (stage 5), bots and AI filling
deal fields, required fields.
