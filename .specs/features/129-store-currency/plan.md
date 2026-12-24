# 129-store-currency

An online store can sell in any currency of the panel, not only in reais.

**Approved**: 2026-12-24 - by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken.
Decided: the panel's 12 currencies, always the platform's; the month adds only its currency.

**Break the plan:** 4 high, 3 medium, 2 low, all taken: sales made in another currency are never sent again (criterion 10, and its
column), an old order without a currency stays in reais, the sale read on the deal page checks `/info` too, `/info` keeps any text so that JPY
says `other_currency`, amounts of a sale and of the month in the platform's currency, only ASCII codes in an order.

**Agreed with the store** (Romantize's project, 2026-12-24, through the coordinator): all four points of the proposal, no objection to
merging. Its `/info` stays `BRL`; it is adding `currency` to its orders. Asked by it and written in the contract: a currency
without cents, or with three decimals, needs the rule of the hundredths reviewed first.

**Side effects check:** migration, tenant isolation, error texts, copy, personal data (an order's currency is in the copy), docs, decisions - gaps
found by the review and fixed: lock order with the contacts, terms of open deals.
**Docs check:** README, screenshots, user guide, store contract, decisions, STATE, ui-guidelines, `AGENTS.md` of db and store; self-hosting
stays true; the changelog is written with the version.
**Review:** a fresh reviewer refused it with one high (terms typed in the old currency were sold in the new one) and four medium.
**Fix pass:** done, all of them: terms start from none (criterion 11), unpaid sales of before leave the month, buyers who were waiting are still
told, the contacts are locked in the order of the others, two tests no longer rely on ties and luck.

**Visual review:** a fresh reviewer read 20 real screenshots (closed sales, an old order, Sales in the chat, the store's error, the locked
currency; 1280x800 and 390x844, light and dark) and refused three things, all fixed: the month says what was paid in another currency under its
total, the store's error names the platform's currency and the two ways out, and the locked currency says where the store is turned off.
Not done: naming the store's workspace there, since the page of the platform only counts stores.

## Request

Renato, 2026-12-24 (translated): "Coordinate with Romantize the edit of this: 'Amounts are in Brazilian reais because the online store
integration works in reais. Without a store, you can choose among 12 currencies.' We can accept any kind of currency in the integration.
Remove that from README.md and docs/ and change it in the code."

## Problem

The store contract already has the store's currency in `GET /info`, but only `BRL` is accepted. An installation in another currency cannot
turn a store on, and one with a store on cannot leave reais. The panel and the AI also write "R$" beside every amount the store tells.

## Must never

| Must never                                                    | Mechanism                                                                                         | Criterion |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------- |
| A price in one currency shows, or is sold, as another         | every read of the store compares its currency with the platform's before anything is used or sent | 1, 2      |
| An amount typed in one currency is sold in another            | a store turned on in another currency starts its sales over, as one at a new address does         | 10        |
| The platform changes currency between that read and the write | the change is refused while a store is on; one advisory lock; turning on compares again under it  | 3, 4      |
| An old order changes its amount's currency                    | the order keeps its own currency; orders from before this are in reais                            | 5, 6      |
| A store of today stops working                                | contract stays `1`, `BRL` works as before, the new field is optional                              | 5         |

## Shape

- Contract: `currency` of `/info` is one of the 12 of `CURRENCIES` and has to be the platform's. New optional `currency` in an order
  (`order.changed` and `GET /orders`). Amounts stay whole hundredths. An order's currency goes in `store_orders.data`.
- `stores.currency`, text, default `BRL`: what the sales of the store are in. Turning it on in another one writes it and moves `site_since`,
  which already leaves behind the sales and prices of before. Contacts and people of the store are the same ones, so they are carried over.
- `stores.currency_since`: prices from before it are in the old currency, and so are the terms of their deals.
- `StoreAccess` and `StoreToRead` carry `currency` as a required field, read with the connection; `refusalOf` compares. The constant
  `STORE_CURRENCY` goes away in `packages/store`, `packages/db` and `apps/web`.
- `turnStoreOn` takes the shared lock and refuses with `store_changed` when the platform's currency is not the one the store was read
  with. `store_needs_brl` goes away: the test before it already says `other_currency`.
- `setCurrency` refuses any other currency while a store is on, `BRL` too.
- `ShopLook` brings the store's currency, for the prices that an AI agent reads and checks.

## Criteria

1. WHEN a store whose `/info` has the platform's currency is read THEN it SHALL be accepted, for each of the 12
2. WHEN it has another one THEN every read (test, turn on, products, sending, the sale on the deal page, orders, team, AI agents) SHALL end with `other_currency`,
   nothing SHALL be sent, and the panel SHALL say that the two currencies have to be the same
3. WHILE a store is on THE platform's currency SHALL not change: 409 `currency_store`
4. WHEN the platform's currency changed since the store was read THEN turning it on SHALL be refused with 409 `store_changed`, also when
   both run at the same moment
5. WHEN an order comes with `currency` THEN it SHALL be kept with it; without one, or with something that is not a code of three letters, with the
   store's at that moment. A later version without it SHALL keep the one it had; one from before this feature, reais
6. Orders and refunds SHALL show in the currency of the order; one kept before this feature, in reais. A person's copy of their data SHALL
   say it
7. The month of closed sales SHALL add only orders in the platform's currency, say the sum of each other one apart, and no sale that was never paid in the store of before
8. An AI agent SHALL be told a product's price, and have it checked, in the store's currency
9. README and `docs/` SHALL no longer say that amounts are in reais because of the store
10. WHEN a store is turned on in another currency than its sales THEN no sale of before SHALL be sent again, and a deal SHALL not be won with
    products priced before until its prices are updated; its contacts and the links of its people SHALL stay. Off and on in the same
    currency, also after the platform went to another and back, SHALL change nothing

11. WHEN the last product priced before the change leaves an open deal THEN its discount, shipping and money received SHALL start from none,
    but for what was typed in that save

## One-way doors

1. The contract accepts more currencies and one optional field. Agreed with the store through its project before the merge.

## Out of scope

- Converting; a store in another currency than the platform; a currency for each workspace
- Currencies outside the 12, those without two decimals (JPY, CLP) among them
- The numbers of deals saved before a change of currency: AD-121 already says that they keep their numbers, after a question

## Slices

1. S1: contract, client, db, api, worker, AI (1 to 5, 7, 8)
2. S2: panel (2, 6), docs (9)

## Side effects

| Item             | Applies? | Where                                                                                 |
| ---------------- | -------- | ------------------------------------------------------------------------------------- |
| Tenant isolation | yes      | `instance_settings` is read-only to the runtime role; no new table                    |
| Error texts      | yes      | `other_currency` reworded, `store_needs_brl` removed                                  |
| Migration        | yes      | two columns, one with a default and one empty; the version in production ignores them |
| Screen, copy     | yes      | amounts of orders; one sentence in both catalogs                                      |
| Personal data    | yes      | the copy of a person's data says the currency                                         |
| Deploy order     | yes      | an old worker refuses a store that is not in reais until it is replaced; no harm      |
| Docs             | yes      | README, screenshots, store contract, user guide, AGENTS of store and db, decisions    |
| Decisions        | yes      | a new AD that amends AD-088 and AD-121                                                |
