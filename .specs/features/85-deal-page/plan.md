# 85-deal-page

The deal page rearranged: what the sale is worth at the top, one next step at a time, one place to change products and amounts and one
to change the data. Stage 3 of the sales redesign Renato approved on 2026-12-22 20:45 UTC
([proposal](https://claude.ai/artifact/PN5o1jhmJHYRyJyLXC8Zzu), [screens](https://claude.ai/artifact/Rom9La4JmDKKBcHda3XXG3), board 3 and
the sale of board 1). It follows 84-new-deal-form (AD-104), 70-store-sale-link (AD-089), 79-store-sales (AD-099) and
81-store-link-sent (AD-101). Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with the conditions taken in below.

**Break the plan:** the same round, 8 findings, all taken:

1. A save of only the amounts sent through `/items` on a won deal without a sale was refused as closed: it follows the rules of `/terms`.
2. The amounts can be changed and saved while the store does not answer, when the products stay the same.
3. With no product left there are no terms to send: the dialog leaves them out and says they go too.
4. In the dialog after a new deal the step has no stage, close, lose or reopen, and its links open in a new tab.
5. A lost deal with money to return, or changed after its order, still says so; the button is there only with the order's address.
6. A link renewed, or of a deal closed again, is news to the customer: sending is highlighted again, the time of the last send stays.
7. Somebody else answers the conversation: "Copy link" is highlighted, and the box says who sends it.
8. A conflict of products or of amounts refreshes both; "Date" compares with the values of when it opened.

Losing is a plain button in the box, as in the approved screen; reopening a won deal and deleting are in "More options".

## Problem

The page has four places to build a sale, each with its own save (data, products, discount, fields). A won deal still reads "New", its
link is below the products, out of sight, and nothing says what to do next. When this ships, the top of the page says how the sale is and
highlights one button: close it, send the link, renew it, or fix what is wrong.

## Must never

| Must never                                                           | Mechanism                                                                                                     | Criterion |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------- |
| The store hears of half a change: new products with the old discount | products and terms changed together are one save, one transaction, so one version of the sale                 | 1         |
| A person gives more discount, or marks money, than allowed           | the same `checkTerms`, `termsAfterItems` and `assertUnlocked` of the two routes that exist                    | 2         |
| A save undoes what somebody else changed meanwhile                   | products and terms are compared with what the dialog opened with; the data sends only what the person changed | 1, 9      |
| The highlighted button is one the api refuses                        | the step reads `sale.can`, the link and the locks the api gives; tested over every state of a sale            | 4         |
| Something that could be done before is gone                          | criterion 6 lists every action of the old page and where it is                                                | 6         |
| A second click, or a lost answer, sends the link twice               | the message id is kept by the step, not by the button, as before (AD-089)                                     | 5         |

## Shape

- `packages/db/src/deal-items.ts`: `DealItemsInput` takes `terms: { base, terms }`, optional. `PUT /deals/:id/items` passes it on. No
  migration.
- `apps/web/lib/next-step.ts`: `nextStep(...)` answers `{ title, tone, primary, others, progress }` from the deal, its sale and its order:
  pure and tested. `saleEdits(deal, sale)` says whether products and terms may change, for the step and for the products card.
- `apps/web/app/sales/[id]/`: `step.tsx` (the box: takes the place of `SaleSection`, also in the dialog after a new deal),
  `products.tsx` (card and the one dialog; `terms.tsx` goes away), `data.tsx` (card and its dialog), `history.tsx`, `deal.tsx`.

What is highlighted, in this order:

| Deal | Sale in the store                                    | Highlighted                                                                   |
| ---- | ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| open | any                                                  | "Close sale and get link" with products and sending on, else "Close sale"     |
| lost | given up                                             | "Try again"                                                                   |
| lost | changed after the order, refund due                  | "Open in the store" when the order gives its address                          |
| won  | none                                                 | nothing: closed                                                               |
| won  | sending, waiting, or a change pending a payment      | nothing: it goes by itself                                                    |
| won  | given up                                             | "Try again"                                                                   |
| won  | sending turned off                                   | "Open the store page", for an admin                                           |
| won  | refused: contact                                     | "Open the contact"                                                            |
| won  | refused: products, discount, shipping, received      | "Change products and amounts" when they may change                            |
| won  | refused: another reason                              | nothing: the text says who solves it                                          |
| won  | product sold out or not for sale                     | "Change products and amounts" when they may change                            |
| won  | link expired                                         | "Renew link" when it can be renewed; nothing when it has an order             |
| won  | changed after the order, refund due, another problem | "Open in the store" when the order gives its address                          |
| won  | link ready, not sent since its last renewal          | "Send on WhatsApp", or "Copy link" without a conversation this person answers |
| won  | link sent, paying, paid, canceled there, unknown     | nothing: the store moves it                                                   |

## Criteria

### S1 - One save for products and amounts (database and api)

1. `PUT /deals/:id/items` takes `terms: { base, terms }`. Products and terms are written in one transaction with one history line that
   says both, and a won deal gets one new version. If `base` is not what the deal has: 409 `terms_changed`, nothing written. Without
   `terms` it does what it did; with no change of products it does what `PUT /deals/:id/terms` does; with no product left, 409 `no_products`.
2. The discount is checked against the new sum: a discount that changed by the person's limit, one that did not by the rule of
   today. Marking money, a locked sale and a paid order are refused as in the two routes.

### S2 - One next step

3. The box under the header names the situation, and for a won deal in the store shows its way: closed, link sent, paid, delivered. A step
   counts when a later one happened. An order canceled, or a sale canceled there, shows no way.
4. At most one button is highlighted, by the table above; every other action the sale allows is a plain button.
5. The box keeps everything the store section said: who in the store asked for the sale or gave it up, the state and its time, the
   problem, the link, who sent it and when, also from the store's panel. The link is sent at most once for a double click. After it is
   sent the button says "Send again" and is no longer highlighted.
6. Nothing is lost: stage (in the box while open, in the data once closed), mark as lost with its reason, reopen and delete with
   their warnings, the check before closing, update prices, orders with their actions, the link to the conversation and to the contact, "create deal
   fields" for an admin.
7. After an action the focus stays in the box when its button is gone.

### S3 - The rest of the page

8. Header: title, contact, owner, since when, company when the person has several, state, late, and the value in large type.
9. "Products and amounts" has the products, discount, shipping, total and money received, and one button that opens one dialog for
   all of it, with only what this person may change. Without a store and products the card is not there.
   "Date" shows the company's fields, expected date, owner, pipeline, and when and why it closed; "Edit" opens one dialog with title, value
   (when there are no products), owner, date, stage of a closed deal and the fields, in one save. An error names the field.
   A live refresh never changes what is being typed; closing a dialog with something changed asks first.
10. The page works at 1280x800 and 390x844, in both languages, without sideways scroll.

## Slices

S1 (1-2), S2 (3-7), S3 (8-10), then docs and e2e.

## Side effects

| Item              | Applies? | Where                                                                     |
| ----------------- | -------- | ------------------------------------------------------------------------- |
| Audit sentence    | yes      | `deal.items` with `terms`: the sentence already says them; tested         |
| Access            | yes      | 2; same route, same guards                                                |
| Error texts       | yes      | the dialog reads codes of items and of terms                              |
| Realtime          | no       | `deal` is published as today                                              |
| Migration         | no       |                                                                           |
| Screen or control | yes      | 3-10                                                                      |
| Copy              | yes      | both catalogs; "close sale" on this page and in its check, as in the form |
| Contact data      | no       |                                                                           |
| Decisions         | yes      | AD-105: one rule of the next step, one save for products and terms        |

## Out of scope

The chat's panel (stage 4, which reuses the step), Sales in two tabs and settings (stage 5), bots and AI filling deal fields (another
thread). The board keeps saying "won" and "lost".

**Side effects check:** done, the table above; no migration, no new event, the audit sentence already said the terms.

**Docs check:** user guide, `apps/web/AGENTS.md`, `docs/decisions.md` and STATE (AD-105) updated.

**Review:** [review.md](review.md), 2 medium and 5 low findings, all fixed but one accepted.
