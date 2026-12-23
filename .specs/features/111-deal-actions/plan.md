# 111-deal-actions

The buttons that change a deal say what happens now, not what happens the first time. Asked by Renato on 2026-12-23 17:51 UTC (translated):

- "When reopened, it says close and generate link, but a link already exists; it should just go back to the previous link. The button is confusing."
- "When creating a deal, the main button is 'Close sale' and generate link. The main one must be save in the pipeline; then, in a dropdown, these new options."
- "Review the whole flow of options and state buttons of the deals, see if you find more inconsistencies."

It follows AD-089, AD-090, AD-104, AD-105, AD-112. No migration. Dev only.

## What was found

His screenshots: order 1005 was paid, is being canceled in the store, and the deal was reopened here.

1. New deal: the highlighted button closes the sale; saving, the common case, is the quiet one.
2. A reopened deal offers "Close sale and generate link" whatever the store has: a stopped link, a paid order, a canceled one.
3. A reopened deal with a paid order says "In negotiation", then "Paid", then in red "the sale changed after it was paid", though nobody changed it: reopening alone causes that.
4. A reopened deal whose link was not used says "Canceled in the store" in bold, as if the store had done it.
5. Reopened with money received: "the sale was canceled with the money received: somebody must give it back".
6. A won deal whose order is being canceled or was canceled has no way out: "Mark as lost" needs a reopening first, which stops at each problem above.
7. A deal lost after its order was canceled stays in "needs attention" for ever, with nothing left to do.
8. "Open in the store" shows twice in the same box, once for the box and once on the order's card.
9. Reopening an order that is being canceled says "the order is paid and stays in the store: cancel it there".
10. Before the sale is read, the button of a reopened deal says one thing and changes under the finger.
11. Going back to a paid sale asks to check prices and stock, which no longer count.
12. The same thing has two names: the chip says "Won" and "Open"; tabs, titles and buttons say "Closed sale" and "In negotiation".

## Shape

- `apps/web/lib/next-step.ts` stays the only place that decides the box. New: what the earlier sale of an open deal is (`earlier`), used by the label, the lines and the highlight.
- `GET /deals/:id/sale` gains `hadLink`: the store has answered for this sale with a link (`link_hash` kept and `accepted_version > 0`). Never the link itself.
- `canTransition` also allows won to lost, as the store's own request already does (AD-099); same amounts as reopening and losing in two steps.
- New deal: a split button, "Save in the pipeline" with a `Menu` at its side.

## Criteria

### New deal

1. The footer has one highlighted button, "Save in the pipeline", joined to a button "More ways to save" that opens a menu with "Close sale and generate link" (store taking sales and products picked) or
   "Close sale". Enter saves in the pipeline. The same on the board, the contact and the chat panel. While it saves or a pick waits, neither acts, as today.

### An open deal, by its earlier sale in the store

2. The box, by what the store has now:

   | Earlier sale                                      | Title                     | Says                                                                                          | Buttons (first highlighted)                                         |
   | ------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
   | none, or never got a link                         | In negotiation            | nothing                                                                                       | Close sale [and generate link]; Mark as lost                        |
   | link not paid, valid or expired                   | In negotiation            | the link is stopped; closing brings the same address back, with the products and prices of now | Close sale with the same link; Mark as lost                         |
   | order paid                                        | Order N: its state        | the order goes on in the store, nothing changed in it                                         | Back to closed sale; Mark as lost                                   |
   | order paid, being canceled                        | Order N: Being canceled   | the cancellation ends in the store                                                            | Open in the store (on the order's card); Mark as lost; Back to closed sale |
   | order canceled after paid                         | Order N: Canceled         | mark as lost; to sell again, create another deal                                              | Mark as lost; Back to closed sale                                   |

   The stage stays editable in all of them. With the sending off, a sale without an order says only "Close sale".
3. While an open deal's sale (and its order, when it has one) is being read, no button is shown; a failed read shows "Close sale".
4. An open deal never says "changed after it was paid", "canceled in the store" or "canceled with the money received" because it was reopened. With money marked as received it says that somebody must give it
   back if the sale does not go on. While the store is told, "Stopping the link in the store…".
5. "Back to closed sale" does not compare prices and stock.

### A won deal

6. "More options" of a won deal has "Reopen" and "Mark as lost". The box offers "Mark as lost" when its order is being canceled or canceled, highlighted when canceled; being canceled highlights "Open in the store".
7. The api takes won to lost, writes the history as won to lost, and tells the store `sale.lost` once. Lost to won stays refused.
8. The notes before reopening or losing follow the order: paid, being canceled ("the cancellation goes on in the store"), canceled (nothing to say).

### A lost deal

9. A deal lost after its order was canceled is not "needs attention", on its page, in the contact's list and in Closed sales, whose filter and count agree.

### Everywhere

10. "Open in the store" shows once in the box: on the order's card, highlighted there when it is the next step.
11. The status has one name everywhere: "In negotiation", "Sale closed", "Lost".

## Must never

| Never                                                 | Mechanism                                                                      | Criterion |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | --------- |
| A second link or a second charge is promised or made  | the label comes from what the store answered; the address is one for life      | 2         |
| The link reaches who could not see it                 | only a boolean is new                                                          | 2         |
| An order still to be resolved leaves "attention"      | only `changed_after_order` with the sale's own order canceled is silenced      | 9         |
| A button changes its meaning under a click            | nothing is offered before the read                                             | 3         |

## Tests

db: won to lost with its version and value; trouble with a canceled order and with a paid one; `hadLink`. web: `next-step` and `sale` over the table. e2e: the paths that exist (new deal, store) follow the new buttons, and
one reopening goes back to the same link.

## Side effects

| Item            | Applies? | Where                                                                                    |
| --------------- | -------- | ---------------------------------------------------------------------------------------- |
| Migration       | no       |                                                                                          |
| Store contract  | no       | same events; `sale.lost` after `sale.won` exists                                         |
| Access          | no       | same route and right as today's reopening and losing                                     |
| Screen, copy    | yes      | board, contact, chat panel, closed sales, deal page; both languages and sizes            |
| Docs, decisions | yes      | user guide (New deal, deal page, purchase link), AD-129, decisions index                 |
