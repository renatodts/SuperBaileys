# 111-deal-actions

The buttons that change a deal say what happens now, not what happens the first time. Asked by Renato on 2026-12-23 17:51 UTC (translated):

- "When reopened, it says close and generate link, but a link already exists; it should just go back to the previous link. The button is confusing."
- "When creating a deal, the main button is 'Close sale' and generate link. The main one must be save in the pipeline; then, in a dropdown, these new options."
- "Review the whole flow of options and state buttons of the deals, see if you find more inconsistencies."

It follows AD-089, AD-090, AD-104, AD-105, AD-112. No migration. Dev only.

**Approved by proxy** (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with its conditions taken in below: no way back to a closed sale for an order being canceled or canceled (2), the
same link only when there was one, sending is on and there are products (2), a sale being paid when reopened counts as not paid (2), the next step is not repeated in the menu (6), a failed read still
offers closing and losing (3), and only `changed_after_order` is silenced (9). It approved won to lost at once and one name for each status.

**Break the plan:** round 1 - high: 4, medium: 5, low: 5 - all taken: the link is called paused only when the store said so (2), the money still to give back keeps its line (4, 9), a won sale read before the
reopening is not used (3), one SQL rule for page and lists (9), the value after won to lost (7), a menu that does not open while it saves (1), no promise about prices in the text (2).

**Side effects check:** every row below done. **Docs check:** user guide, ui-guidelines, decisions index and STATE.
**Review:** a fresh code reviewer and a fresh visual reviewer (`review.md`). **Fix pass:** done, one.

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

1. The footer has one highlighted button, "Save in the pipeline", joined to a button "More ways to save" that opens a menu with "Mark as won and get link" (store taking sales and products picked) or
   "Mark as won". Enter saves in the pipeline. The same on the board, the contact and the chat panel. While it saves or a pick waits, neither acts, as today.

### An open deal, by its earlier sale in the store

2. The box, by what the store has now:

   | Earlier sale                    | Title                   | Says                                                           | Buttons (first highlighted)                           |
   | ------------------------------- | ----------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
   | none, or never got a link       | In negotiation          | nothing                                                        | Mark as won [and generate link]; Mark as lost         |
   | link not paid, valid or expired | In negotiation          | the link is paused; closing makes the same link work again     | Mark as won with the same link; Mark as lost          |
   | order paid                      | Order N: its state      | the deal was reopened, the order is still paid in the store    | Mark as won again; Mark as lost                       |
   | order paid, being canceled      | Order N: Being canceled | the cancellation is not finished; it is completed in the store | Open in the store (on the order's card); Mark as lost |
   | order canceled after paid       | Order N: Canceled       | mark as lost; to sell again, create another deal               | Mark as lost                                          |

   The stage stays editable in all of them. With the sending off, a sale without an order says only "Mark as won".
3. While an open deal's sale (and its order, when it has one) is being read, no button is shown; a failed read of the sale shows "Mark as won"; of the orders, what the sale itself says.
4. An open deal never says "changed after it was paid", "canceled in the store" or "canceled with the money received" because it was reopened. With money marked as received it says that somebody must give it
   back if the sale does not go on. While the store is told, "Pausing the link in the store…".
5. "Mark as won again" does not compare prices and stock.

### A won deal

6. "More options" of a won deal has "Reopen" and "Mark as lost". The box offers "Mark as lost" when its order is being canceled or canceled, highlighted when canceled; being canceled highlights "Open in the store".
7. The api takes won to lost, writes the history as won to lost, and tells the store `sale.lost` once. Lost to won stays refused. The page sends the status it showed (`from`): one that changed meanwhile is not changed again.
8. The notes before reopening or losing follow the order: paid, being canceled ("the cancellation goes on in the store"), canceled (nothing to say of the order). Money marked as received has its own note in all of them. Both actions wait for the read.

### A lost deal

9. A deal lost after its order was canceled is not "needs attention", on its page, in the contact's list and in Won sales, whose filter and count agree.

### Everywhere

10. "Open in the store" shows once in the box: on the order's card, highlighted there when it is the next step.
11. The status has one name in chips, tabs, titles, buttons and history (Renato chose it on 2026-12-23 19:37 UTC, because "close" also reads as cancel): "In negotiation", "Won", "Lost".

### One switch in Sales (second pull request)

12. Sales has one switch: "In negotiation", "Won", "Lost" (Renato was offered it on 2026-12-23 19:55 UTC; it amends 92-sales-tabs criterion 7 and 48-screen-layout criterion 20). Lost is the same board; `?tab=lost` opens it, and a lost deal goes
    back to it. The search, the company, "Only mine" and the contact of a link hold in the three. On a phone "Only mine" is in sight, as in Won: no button opens a panel for one switch.

## Must never

| Never                                                | Mechanism                                                                                                | Criterion |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------- |
| A second link or a second charge is promised or made | the label comes from what the store answered; the address is one for life                                | 2         |
| The link reaches who could not see it                | only a boolean is new                                                                                    | 2         |
| An order still to be resolved leaves "attention"     | only `changed_after_order` with the sale's own order canceled and no money left to give back is silenced | 9         |
| A button changes its meaning under a click           | nothing is offered before the read                                                                       | 3         |

## Tests

db: won to lost with its version and value; trouble with a canceled order and with a paid one; `hadLink`. web: `next-step` and `sale` over the table. e2e: the paths that exist (new deal, store) follow the new buttons, and
one reopening goes back to the same link.

## Side effects

| Item            | Applies? | Where                                                                         |
| --------------- | -------- | ----------------------------------------------------------------------------- |
| Migration       | no       |                                                                               |
| Store contract  | no       | same events; `sale.lost` after `sale.won` exists                              |
| Access          | no       | same route and right as today's reopening and losing                          |
| Screen, copy    | yes      | board, contact, chat panel, closed sales, deal page; both languages and sizes |
| Docs, decisions | yes      | user guide (New deal, deal page, purchase link), AD-132, decisions index      |
