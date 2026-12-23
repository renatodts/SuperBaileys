# 88-chat-sales-panel

The conversation gets one side panel with two tabs, Contact and Sales, in place of a dialog of deals, a panel of orders and a panel of
the contact. A sale is made, closed and its link sent in it. Stage 4 of the sales redesign Renato approved on 2026-12-22 20:45 UTC
([proposal](https://claude.ai/artifact/PN5o1jhmJHYRyJyLXC8Zzu), [screens](https://claude.ai/artifact/Rom9La4JmDKKBcHda3XXG3), boards 1 and 4;
his one change: the button says "New deal"). It follows 84-new-deal-form (AD-104), 85-deal-page (AD-105) and 71-store-orders (AD-090).
Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with the conditions taken in below:
at least 360 px for the messages beside the panel, lighter rows, short headings, an open deal and its own order counted once, the short
path proved in a browser test, and what was left out of board 1 said to Renato.

**Break the plan:** 10 findings, all taken: the id of a sent link outlives the box (1), the refresh of a sale names the conversation too (2),
room for the messages (3), the save of a form outlives it (4), a draft follows a joined conversation and never keeps a contact (5), a row
never contradicts the deal's page (6), both tabs stay mounted (7), Esc and focus (8), one column in the panel (9), a listed deal's order
reloads the list (10).

## Problem

In the conversation, Deals opens a dialog, Orders a panel and Contact another panel, which repeats the deals. The panel covers the
person's own messages and the send button, the form of a new deal covers all of it, and a deal opens in another tab. The history of a
customer is in three places. When this ships it is in one, beside the messages, which stay usable.

## Must never

| Must never                                                                  | Mechanism                                                                                                                        | Criterion |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| What was typed in a new deal is lost by opening another conversation        | the draft lives in the inbox by conversation, as the files to send do (AD-077); the form starts from it                          | 9         |
| A form left while it saved makes the deal twice                             | the inbox owns the request, not the form: the answer closes the draft, a refusal stays with it; same `requestId` (AD-104)        | 9         |
| The link is sent twice after leaving the deal and coming back               | the message id is kept outside the box, by deal and conversation, until it is known to be sent                                   | 13        |
| The link goes to another conversation of the contact than the one on screen | `GET sale`, `sale/refresh` and `sale/send` take the conversation; one that is not of the deal's contact is refused               | 13        |
| A sale is on the list twice, or an order is on neither side                 | one query: an order is left out only when it is the one that speaks for a closed deal of the same contact, which shows its state | 2         |
| Paging skips or repeats a row                                               | the api orders and pages deals and orders together, with a tie-break, and the screen re-reads pages 1..n                         | 3         |
| A draft in the message box, a file or a recording is lost by the panel      | the box stays mounted whatever the panel shows                                                                                   | 6         |
| Something that could be done before is gone                                 | criterion 14 lists it                                                                                                            | 14        |

## Shape

- `packages/db/src/closed-sales.ts`: `contactSales(tx, actor, contactId, page)`, the closed deals of a contact and the orders that no such
  deal stands for, newest first (`closed_at`, `ordered_at`), 20 a page, and `goingOn`: open deals plus active orders. Stage 5 widens its
  scope to the company. `GET /contacts/:id/sales`. No migration.
- `packages/db/src/deal-sales.ts`: `dealSale` and `sendSaleLink` take an optional conversation; `to.noWhatsapp`.
- `apps/web/app/chat-panel/`: `panel.tsx` (tabs, close, remembered), `sales.tsx` (list, form, deal, order). `lib/chat-panel.ts`: what is
  remembered, and the words of a row. `contacts/panel.tsx` becomes the Contact tab.
- `apps/web/lib/deal-drafts.ts`: what is typed in a new deal, its save and what it made, by conversation, held by the inbox; tested.
- `apps/web/app/sales/new-deal.tsx`: the form is one component with two frames, dialog and panel, over that store.
- `apps/web/app/sales/[id]/deal.tsx`: `DealBody` also in the panel, without history and delete.
- `sales/chat-deals.tsx` goes away.

## Criteria

### S1 - What a contact bought (database and api)

1. `GET /contacts/:id/sales?page=` needs a session (401), and answers 404 for a contact of a company the person is not in.
2. It has the won and lost deals of the contact, and its store orders. A deal whose sale has an order shows the state of the order that
   speaks for it (AD-090), and that order has no row of its own. Any other order has one: of the site, of an open deal, of a deleted deal, of another contact's
   deal, or a second order of the same sale.
3. Newest first by the day it closed or was ordered; a page never repeats or skips a row that did not change. `goingOn` counts every
   page.
4. The state of a deal's row, in this order: "needs attention" when its page says so; for a lost one "lost"; the state of its order, unless that one ended
   without being paid and the store waits for the customer again; "awaiting payment" when the store waits; else "won". `goingOn` counts an
   open deal and the order that speaks for it once.

### S2 - One panel

5. In a conversation with a contact the header has Contact and Sales, each opening the panel on its tab and closing it when it is the tab on screen;
   Sales has the count of what is going on. On a phone both are in "More options". A group keeps its own panel.
6. From 1200 px wide the panel is beside the messages, under the header, and covers nothing; the messages keep at least 360 px (the list of
   conversations gets narrower). Narrower it is over them, and on a phone it is the whole screen. The message box works beside it.
7. At 1200 px or more the panel stays open, on the same tab, in the next conversation and after a reload (kept in the browser, by user); narrower
   it starts closed. The first time it is closed.
8. The tabs are a tab list with arrow keys. Esc closes the panel only from inside it, or when it is over the messages. An Esc that cancels a recording does only that. Closed from inside, the focus goes back to its
   button, or to "More options" on a phone; a list, form, deal or order that opens takes it, and going back returns it to the row. Both tabs stay mounted, so nothing typed in Contact goes; the panel never takes the focus when a conversation opens.

### S3 - Selling in it

9. "New deal" opens the same form in the panel. Closing the form with something typed asks first. Closing the panel, changing tab or conversation keeps what
   was typed, and coming back shows it. A save that ends meanwhile leaves the deal, or the reason it was refused, in the panel.
10. "Save in the pipeline" goes back to the list with the deal in it. "Close sale" shows the deal, with its next step and the link when there is one. A deal that
    already existed says so.
11. The list: "Open" (title, value, stage, and late when it is), hidden when there is none, then "History", each with its state, value and day; a
    purchase says it came from the site and its number. Each part has "Load more", loading, failure and empty states, and follows changes live.
12. A deal opens in the panel: title, value, state, the next step with every action of its page, products and amounts, data. "Open the deal's page" opens
    a new tab, as every link of the panel that leaves the conversation. An order opens with what its card says today.
13. In the panel the link goes to the conversation on screen, and "somebody else answers it" is said of that conversation. A contact with no WhatsApp address is not
    offered "Send", here and on the deal's page: "Copy link" is highlighted, and the box says why.
14. Nothing is lost: move a deal between stages and funnels, see all in the pipeline, track an order, open it in the store, change its contact, tags,
    fields, bot and AI switches, link to the contact.
15. It works at 1280x800 and 390x844, in both languages, without sideways scroll.

## Slices

S1 (1-4), S2 (5-8), S3 (9-15), then docs and e2e.

## Side effects

| Item              | Applies? | Where                                                                                  |
| ----------------- | -------- | -------------------------------------------------------------------------------------- |
| Audit sentence    | no       | no new action                                                                          |
| Tenant isolation  | yes      | 1: read under RLS, membership checked; no table                                        |
| Access            | yes      | 1, 13                                                                                  |
| Error texts       | yes      | 13: `invalid_conversation` in the texts of a sale                                      |
| Realtime          | yes      | 11: listens for `deal`, `order` and `contact`; nothing new is published                |
| Migration         | no       |                                                                                        |
| Screen or control | yes      | 5-15                                                                                   |
| Copy              | yes      | both catalogs; keys of the old dialog removed                                          |
| Contact data      | no       | reads only; the draft is in memory and goes with the page                              |
| Decisions         | yes      | AD-108: one panel in the conversation; an order stands on its own unless its deal does |

## Out of scope

Sales in two tabs and settings (stage 5). The contact's page keeps its two cards. The mark of a payment inside the messages,
drawn on board 1, is a follow-up: the panel says "paid" live, and Renato is told.

**Side effects check:** done, the table above; no migration, no new event, no new audit action.

**Docs check:** user guide, `apps/web/AGENTS.md`, `packages/db/AGENTS.md`, `e2e/AGENTS.md`, `docs/development.md`,
`docs/decisions.md`, UI guidelines and STATE (AD-108) updated.

**Review:** [review.md](review.md), 2 medium and 5 low findings, all fixed but one accepted.
