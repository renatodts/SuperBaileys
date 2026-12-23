# 92-sales-tabs

Sales gets two tabs, "In negotiation" (today's board) and "Closed sales" (what the team sold and what was bought on the site), and
pipelines, stages, deal fields and the store move to one category "Sales" of Settings. Stage 5, the last, of the sales redesign Renato
approved on 2026-12-22 20:45 UTC ([proposal](https://claude.ai/artifact/PN5o1jhmJHYRyJyLXC8Zzu),
[screens](https://claude.ai/artifact/Rom9La4JmDKKBcHda3XXG3), board 2). It follows AD-082, AD-090, AD-102, AD-105 and AD-108. Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with its conditions taken in below: the store
tab is a short list whose rows open, a sale outside the store counts by its closing and has its own filter, "Resend link", a sale keeps the origin it began
with, and no explaining paragraphs. Two choices go beyond what Renato saw drawn and are told to him: those sales in "paid this month", and the store as a list.

**Break the plan:** 12 findings, all taken: an index for the send of a link and numbers only with page 1 (1), no double count after the store's address changes (2),
what "paid" is (3), `companyId` becomes `company` (4), a contact also by the order (5), a table of states (6), one order read by id and a deal shown beside (7), a
new sale is never hidden (8), "paid and canceled" kept (9), a lost deal in trouble has a row (10), a failed send is told (11), texts and docs that name the old place (12).

## Problem

No screen shows all that a company sold: a won deal is on the board, a purchase of the site is in "Store orders". The head of Sales has six
buttons, four of them settings touched once. When this ships, one list has every closed sale with what each still needs, and the head has
"Configure" and "New deal".

## Must never

| Must never                                                                 | Mechanism                                                                                                   | Criterion |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------- |
| A sale is counted or listed twice, or an order is on neither side          | the rule of AD-108 over the company: an order has no row only when it is the one that speaks for a won deal | 2         |
| A row says other than the page of its deal, or a filter other than its row | one SQL expression gives the state, used by the row, the filters, the counts and the sums                   | 3, 4      |
| Money is shown as paid that nobody said was paid                           | only what is paid now, or a won deal outside the store, whose closing is all there is to know               | 5         |
| An old address Renato has in hand stops working                            | redirects, with the company                                                                                 | 13        |
| Something that could be done before is gone                                | criterion 14 lists it                                                                                       | 14        |
| Another company's sales are read                                           | `assertMember` and RLS, as the board                                                                        | 1         |

## Shape

- `packages/db/src/closed-sales.ts`: `companySales(tx, actor, companyId, filters, page)` beside `contactSales`, sharing its rules. `GET /sales`.
  One migration, an index: `audit_log (target_id, created_at)` of the sends of a link.
- `apps/web/app/sales/`: `sales.tsx` (head, company, tabs, shared search), `board.tsx` (only the board), `closed.tsx` (the list and its panel). The
  dialog of a new deal lives above the tabs, so its link outlives a change of tab.
  The board's filter "won" and the filter by payment go away with `paymentSql`.
- `apps/web/app/settings/`: `pipelines.tsx`, and the fields and the store inside the category `sales`. `Rows` can be ordered.
- `/sales/orders`, `/sales/fields`, `/sales/store` and `/sales/store/events` are redirects.

## Criteria

### S1 - The sales of a company (database and api)

1. `GET /sales?companyId=&state=&mine=&q=&contact=&page=` needs a session (401) and a member of the company (404). 20 a page, newest first by the
   day it closed or was ordered, with a tie-break.
2. It has the won deals of the company, the lost ones whose page asks for attention, each with the order that speaks for it, and every other order. An order
   of any other deal has its own row and leads to the deal.
3. One state for each row, the first that holds:

   | State       | When                                                                                                    | The row says                    |
   | ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------- |
   | `attention` | the page of the deal says so; or its order is being canceled or was not delivered                       | attention, or the order's state |
   | `paid`      | the order is paid; or the store says "ordered" and no order came yet                                    | the order's state               |
   | `link`      | the customer has not got the link as it is now, by the rule of the deal's page                          | link to send                    |
   | `waiting`   | the order waits for payment; or the store waits for the customer, also after an order that ended unpaid | awaiting payment                |
   | `returned`  | the order was paid and then canceled                                                                    | canceled                        |
   | `canceled`  | the order expired or was canceled unpaid; or the store canceled the sale                                | the order's state               |
   | `sending`   | it is a sale of the store, which has not answered yet                                                   | on its way to the store         |
   | `done`      | won, with no order and no sale in the store of now                                                      | sale closed                     |
   | `other`     | an order in a state this version does not know                                                          | the order's state               |

   An order paid and then canceled whose link the store offers again is `link` or `waiting`, as on the page of the deal.

4. Filters: a state, `none` (an order without contact, whatever its state), the person's own deals, a contact (of the deal or of its order), and a search by title,
   contact, buyer, phone or order number. `sending` and `other` pass by themselves and have no filter on screen, only "All". `counts` has the number of each under the other filters, with page 1 only.
5. `month`, with page 1 only: what came in this month in the company's time zone, as `team` and `site`. It counts what is paid now, also when it asks for
   attention: an order by the day it was paid (without one, the day it was made), its total minus a refund, done or waiting, never below 0; a sale the store says is
   ordered with no order here, and one that is `done`, by the day it closed and its value. `site` is an order that carries no sale of ours. It ignores the filters.

### S2 - Two tabs

6. Sales opens on "In negotiation"; `?tab=closed` opens the other, and the address follows the tab. The company, the search, "My deals" and a contact of the link hold in both.
7. "In negotiation" is the board of open deals, with a switch to the lost ones. Every link that opens a funnel or a contact's deals still does.
8. "Closed sales": the month on top ("Paid this month", "By the team", "Straight on the site"; a company that never had a store has only "Sold this month" and no
   filters), the filters with their counts (one with nothing is not shown, unless it is the one picked), then the list: who, what, by whom or where, state, value and
   day. A sale the store's panel asked for says who asked, whoever changed it later.
9. A row opens a panel that slides over the list, which keeps its layout, with the deal (its next step and actions, as in the conversation) or the order (as its card says today). Its button
   says "See details" on every row, because it only opens (both changed at Renato's request on 2026-12-23). After an action the list and the panel follow, also when the
   row left the filter: `GET /store-orders/:id` reads one order.
10. Closing a sale in "New deal" leaves the person on "Closed sales" with every filter off, so that it is there; saving in the pipeline, on the board.
11. Loading, failure, empty and "Load more" states; it follows changes live, also a link WhatsApp refused. 1280x800 and 390x844, both languages, no sideways scroll of the page.

### S3 - Settings › Sales

12. A category "Sales" for who manages a company, after Service, with one company picked: **Pipelines** (each a row with its stages under the name and "default";
    it opens to rename, order, add and delete stages, make default, delete; "New pipeline"), **Fields** (deal fields) and **Store**: only
    the connection until there is one, then a list, Connection, Sales, Store messages, Contacts, Orders, Events, each with its state, and its problem without opening it. A row opens
    what its card has today in a dialog; closing it with something typed asks first. Pipelines and fields are ordered by the handle.
13. `/sales/fields` and `/sales/store` (and its events) lead to the tab, `/sales/orders` to "Closed sales", on the same company (`company` in Settings). Links, texts and docs
    name the new place. Who manages no company goes to Sales.
14. Nothing else is lost: orders without contact, change the contact of an order, track it, open it in the store, lost deals, search, my deals, several companies.
    What goes: won deals drawn by stage and picked by pipeline.
    "Paid and canceled later" is a filter of "Closed sales".
15. "Configure" in Sales, only for who manages that company, opens the category on it. A master with no company sees `NoCompany`.

## Slices

S1 (1-5), S2 (6-11), S3 (12-15), then docs and e2e.

## Side effects

| Item              | Applies? | Where                                                                                                               |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| Audit sentence    | no       | no new action                                                                                                       |
| Tenant isolation  | yes      | 1: no table; read under RLS                                                                                         |
| Access            | yes      | 1, 13, 15                                                                                                           |
| Error texts       | no       | no new code                                                                                                         |
| Realtime          | yes      | 11: listens for `deal`, `order` and `contact`; `deal` is also published when a link fails                           |
| Migration         | yes      | 1: only an index                                                                                                    |
| Screen or control | yes      | 6-15                                                                                                                |
| Copy              | yes      | both catalogs; keys of what goes are removed                                                                        |
| Contact data      | no       | reads only                                                                                                          |
| Decisions         | yes      | AD-112: closed sales are one list with one state (replaces the filter of AD-090 (4)); settings of sales in Settings |

**Side effects check:** every item as declared; no line that applies was left out.

**Docs check:** AD-112 in STATE and decisions; user guide, store contract, web and db maps and the e2e list name the new places.

## Out of scope

A period other than this month. Export of sales.
