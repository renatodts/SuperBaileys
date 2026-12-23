# A won deal goes to the store and gives back its purchase link

Stage 2 of five of the store integration. **Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 30, 2 by 28, 3 by 20, 4 by 24 and 25, 5 by 19, 6 by 5, 7 by 5 and 12, 8 by 2 and 19 - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 1, high: 8, all fixed - C1 a refunded
sale could be won again as already paid: reopening a lost deal clears it (6); H2 an old answer overwrote the
value (18); H3 `pending` and a version ahead of ours were read as done (18, 25); H4 products change on a won
deal too, as the contract says, instead of lost and won again (7a); H5 one bad sale held the queue (14); H6 a
failed `/info` had no wait nor reason (13); H7 `site_since` left dead ends (3, 10); H8 sales that never left
are dropped when sending is turned off (2); H9 a slow store delayed the others (14a)

**Settled mid-build:** products and terms are changed on a won deal only while its order is not paid, and the
page hides what the api refuses; the same click within 3 s of a sent link sends nothing new (24); browser tests
run the `store-send` queue alone, not the worker, whose other queues would change what other specs look at

**Side effects check:** audit, tenant isolation, access, error texts, queue, realtime, env var, migration, screen,
copy, dependency, contact data, logs, decisions, docs - gaps found and fixed: none in the diff; still to do after
the merge: `STORE_MODE=test` in the dev worker

**Docs check:** store contract, user guide, self-hosting, architecture, decisions, STATE, and the `AGENTS.md` of
db, store, shared, worker, web and e2e - events, answers, retries, queue, table and screens added

**Review:** sent at 0918ff7; fresh sub-agent, 2026-12-22 - critical: 0, high: 1, medium: 3, low: 4 (`review.md`)

**Fix pass:** done - all eight fixed, with tests: money received and the discount count by the store's sum while it
is of the same products; the terms dialog keeps only what the person changed; a sale won while the store is held
says why it waits; the link is hidden in any spelling; stopped sales counted once; no wait shown nor time counted
while sending is off; an old failed read goes away. Of the notes, the store page now says that sending is off

## Problem

Since stage 1 an attendant quotes the store's products on a deal, but closing the sale is still done by
hand: somebody builds the same cart again in the store and types the customer's data, or asks the
customer to. Discount, agreed shipping and money already received have no field, so they live in the
chat and get lost.

When this ships, a deal marked as won sends the sale to the company's store, which answers with a
purchase link. The deal shows the link, the state of the sale and any problem in plain words, and an
attendant sends the link to the customer with one click. If either side is down, nothing is lost and
nothing is sent twice with a different meaning.

## Must never

| Must never                                                                 | Mechanism                                                                                                                                                                                     | Criterion  |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A sale won before sending was turned on reaches the store                  | tracking starts only when sending is on and `closed_at >= sending_since`                                                                                                                      | 9          |
| Customer data reaches a store before an admin turned sending on            | sending is a switch apart, off by default, off again when the store is turned off or its address changes                                                                                      | 1, 2       |
| Customer data or a sale reaches another store than the one it was made for | `site_since` grows with the store's origin: older sales are never sent there, older products cannot be won                                                                                    | 3, 10      |
| A test install sends to a live store, or the other way round               | the worker reads `/info` before it sends to a store in each sweep and stops on another environment                                                                                            | 13         |
| A change is lost between saving and sending                                | a database trigger grows the version in the same transaction as the change; the row is the outbox                                                                                             | 8, 11      |
| The customer gets a message nobody sent                                    | only `POST /deals/:id/sale/send`, a click of a member who may answer the conversation; nothing else writes one                                                                                | 24         |
| An order is released without payment by who may not                        | `received` is set and unset only by an admin, or by an agent where the company allows it; while set, terms and products are locked for the others; a lost deal reopened is no longer received | 6          |
| The link leaks                                                             | sealed column; only `GET /deals/:id/sale` opens it; not in logs, audit, events or errors; replaced in what a model reads                                                                      | 19, 26, 27 |
| A name saved as a private note reaches the store                           | `customerName`                                                                                                                                                                                | 12         |
| A refused sale blocks the others                                           | a 400 settles that version of that sale only; another failure delays that sale, and the store only when it is the store's                                                                     | 15         |
| A deal changes by itself because of the store                              | an answer writes the sale's own row and the deal's value, never status, stage, products or terms; the value is not part of what makes a new version                                           | 18         |
| A store's name or rule is in the code                                      | limits come from the store's `/info`; neutral words; a search before the pull request                                                                                                         | 29         |

## External behavior

The contract is the owner's text (`/mnt/project-files/store-integration/prompt-romantize.md` over
`contrato-original.md`), accepted by the store's team in writing (`resposta-da-loja.md`). The real routes
may not be up, so all of it is verified against the simulated store, which gains the same rules. What
the plan relies on:

| Behaviour                                                                                        | Known by                                                                                                            |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `POST {base}/events` signed as Standard Webhooks 1.0.0; the owner's example signature            | recomputed here on 2026-12-22, equal; becomes a test                                                                |
| an equal or lower version, or a repeated message, answers 200 and changes nothing                | the owner's contract; the store's written answer                                                                    |
| one address of the link for each sale; a renewal shows in `problem`, not in the link             | the store's written answer, attention point 1                                                                       |
| the same sale, with a higher version and the same contact, renews an expired link and its prices | the store's written answer 3                                                                                        |
| a sale lost and won again is valid again; with a paid order that order stays                     | the store's written answer 2                                                                                        |
| a paid order canceled later never reopens its sale                                               | the store's written answer, attention point 3                                                                       |
| `name`, `email` and `whatsapp` may be `null`                                                     | the store's written answer 1                                                                                        |
| a received sale that is lost and won again keeps its old prices                                  | not confirmed: a refusal is shown as any other 400                                                                  |
| what `sale.lost` answers for a sale the store never saw                                          | not in the contract: one that never left is not sent (11), and an answer without `sale` is accepted for `sale.lost` |

## Shape

It reuses the connection, the guarded HTTP client and the products of stage 1, the sweep pattern of
`inbox-distribute` and `postMessage` of the inbox. Every rule is in `packages/db`, in the trigger or in
`packages/store`, all under tests.

- Migration `0056`: columns on `deals` and `stores`, table `deal_sales`, trigger, `stores_to_send()`.
- `packages/store`: `sale.ts` (signature, `sendSaleEvent`, `readSale`), answer schemas in `contract.ts`; the
  simulated store receives events and applies the contract's rules.
- `packages/db`: `deal-terms.ts` (discount, shipping, received, who may), `deal-sales.ts` (view, claim, answer,
  failure, renew, retry, send, hiding links).
- `packages/shared`: queue `store-send`. `apps/worker/src/store-send.ts`: the sweep.
- `apps/api/src/sale-routes.ts`; `apps/web/app/sales/[id]/sale.tsx`, a card on the store page.

```mermaid
sequenceDiagram
  participant W as Panel
  participant A as api
  participant D as Postgres
  participant K as worker
  participant S as Store
  W->>A: PATCH /deals/:id {status: won}
  A->>D: deal won; at the commit the trigger writes version 1
  A->>K: queue store-send (a hint, the sweep of 10 s is the guarantee)
  K->>D: claim the sale: version, message id, lease of 2 min
  K->>S: GET /info, then POST /events (signed)
  S-->>K: state, link, problem
  K->>D: settle the version, seal the link
  K-->>W: realtime `deal`
  W->>A: POST /deals/:id/sale/send (one click)
  A->>D: message in the conversation, then the normal send queue
```

```mermaid
stateDiagram-v2
  [*] --> due: version grows
  due --> settled: 200
  due --> refused: 400 or 413
  due --> due: 401, 429, 5xx, silence (waits 1, 2, 4... 60 min)
  due --> given_up: 3 days of failures
  given_up --> due: Try again
  settled --> due: the sale changes, or Renew link
  refused --> due: the sale changes
```

## Entities

- `deals`: `discount_cents` (default 0), `shipping_cents` (null: not agreed), `received_cents` (null: not
  received).
- `stores`: `sending`, `sending_since`, `site_since`, `limits` (the last ones the store gave),
  `agent_discount_percent` (default 10), `agents_mark_received` (default false), `email_field` (key of a contact
  field, null: no e-mail is sent), `hold_until`, `hold_count`, `hold_code`.
- `deal_sales`, one row for each deal the store was told about, kept when the deal is deleted (its id and
  version must go on): company, store, `version`, `shape` (hash of what the store sees), `won`,
  `settled_version`, `accepted_version`, `message_id`, `attempts`, `next_at`, `failing_since`, `tried_at`, `code`,
  `field`, `started_at`; and the store's answer: `state`, `problem`, `pending`, `order_number`, `items_cents`,
  `link` (sealed), `link_hash`, `answered_at`.

## Surface

| Route                          | Who                   | Answers                                                                                                                                  |
| ------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `PATCH /stores/:id/sales`      | company admin, master | view; `agentDiscountPercent`, `agentsMarkReceived`, `emailField`; 400 `invalid_store` `{field}`                                          |
| `POST /stores/:id/sending`     | same                  | view; turning on: 409 `store_off`, `store_secret_required`, `store_check_failed` `{code}`, `store_changed`                               |
| `POST /stores/:id/retry`       | company admin, master | `{ id }`: every sale that waits is tried now, those of deleted deals too                                                                 |
| `PUT /deals/:id/terms`         | member                | `{ id }`; 409 `terms_changed`, `deal_closed`, `no_products`, `sale_ordered`; 422 `invalid_terms` `{reason, max?}`; 403 `received_locked` |
| `GET /deals/:id/sale`          | member                | `{ sale: view or null }`, the only answer with the link                                                                                  |
| `POST /deals/:id/sale/refresh` | member                | reads the sale in the store, then the same; 409 `store_off`; 503 `store_unavailable`; 429                                                |
| `POST /deals/:id/sale/renew`   | member                | `{ id }`; 409 `cannot_renew`                                                                                                             |
| `POST /deals/:id/sale/retry`   | member                | `{ id }`; 409 `cannot_retry`; 429                                                                                                        |
| `POST /deals/:id/sale/send`    | member                | 202 `{ conversationId, messageId }`; body `{clientMessageId}`; 409 `no_link`, `no_conversation`, `not_owner`                             |
| `PATCH /deals/:id`             | member                | new on winning: 409 `products_of_other_store` `{name}`                                                                                   |
| `PUT /deals/:id/items`         | member                | new: 403 `received_locked`; 422 `invalid_items` / `discount_too_high` `{max}`                                                            |
| `GET /deals/:id`               | member                | new in `products`: `terms`, `can` (`discountPercent`, `receive`), `sending`, `hasSale`                                                   |

## Doors

1. Migration `0056`, additive. The worker in production before this version ignores it.
2. The trigger is the only writer of `version`, except for a renewal. A new column the store sees must enter
   the trigger's `shape`.
3. `deal_sales` outlives its deal. Stage 4's reading of changes lists it; it holds no contact data.
4. A paid sale has one amount: deal value = products - discount + agreed shipping, amending AD-088 (5).
5. New queue `store-send`; `STORE_MODE` and `STORE_SIM_HOSTS` now also in the worker. Unset in the dev worker
   it reads as production, so a test store is refused, never crossed.
6. The version sent for a sale keeps its message id over every attempt.

## Criteria

### S1 - The company turns sending on and sets who may do what

1. The store page has a card "Sales" with the switch "Send won deals to the store", off by default. It turns
   on only with the store on, the signing secret of what we send filled in, and a good read of the store at
   that moment. The other two secrets are not needed yet.
2. Turning the store off, or changing its address, turns sending off. Turning it off asks first, with the
   number of sales still waiting; sales of which no request ever left are dropped. Turning it on again starts a
   new moment: deals won meanwhile are not sent, but a sale already sent once catches up.
3. When the store's origin changes, sales told to the old one are never sent to the new one. Such a deal won
   again with products of the new one starts over there. Stores that exist at the migration count from their
   creation.
4. The card also sets: the discount an agent may give (0 to 100%, 10 at first; an admin goes up to the
   store's own limit), whether agents may mark money as received (no at first), and which contact field of the
   type e-mail is sent (none at first). The history says who changed what. An agent gets 403, another
   company 404.

### S2 - Discount, agreed shipping and money received

5. A deal with products, open or won, has "Discount", "Agreed shipping" and "Money already received" with its
   amount. The discount is at most the person's percent of the products' sum: the store's limit for an admin (100% while
   unknown), the lower of the company's percent and that limit for an agent (80% and 50% -> 50%). Deal value = products - discount + agreed shipping, on the board too. An
   empty shipping means the customer chooses and pays it in the store; 0 means free, and they stay apart.
6. Only who may mark money as received sets it or takes it off, and while it is set only they change terms or
   products (`received_locked`). Its amount starts filled with the deal's value; a different one is saved with
   the warning, with the expected amount and the difference, that the store only accepts the exact one.
   Reopening a lost deal clears it, with a line in the history: the money may have been returned.
7. A save compares the terms the person saw (`terms_changed`). A deal that is lost, without products, or
   whose order is paid (`sale_ordered`) refuses it. Products changed later never leave the discount above the
   limit of who changes them unless its share did not grow. A deal left without products loses its terms.
   The deal's history has one line a save, with before and after.

7a. Products may also be changed on a won deal the store was told about, by the rules of an open one, unless
its order is paid (`sale_ordered`): one new version, never lost and won again.

### S3 - The sale leaves, once and for all

8. A version is written in the transaction of the change, whoever makes it (panel, bot, AI, a merge of
   contacts, a script): when the deal is won with products and tracked, on any change of contact, products,
   units, discount, shipping or received; when it is reopened, lost, deleted or left without products. A new
   title, stage, owner, value, name or e-mail makes none. Several changes in one transaction make one.
9. Tracking starts when the deal is won with products while sending is on. A deal won before never enters,
   also when its terms change later; the deal page says that reopening and winning it again sends it.
10. Winning a deal that holds products priced before the store's origin changed is refused
    (`products_of_other_store`), naming one. Only while sending is on.
11. The worker sends each sale's newest version only: `sale.won` with the whole sale, or `sale.lost` with id and
    version. A sale that never left and is lost is not sent. The message id is the same in every attempt of
    a version and new for a new version; the timestamp and the signature are of the attempt.
12. The contact goes with its id, `customerName`, the e-mail of the chosen field, and the phone with the
    ninth digit when it is a Brazilian mobile without it; each may be `null`.
13. Before sending to a store, each sweep reads `/info`: another environment, contract or currency, or no
    answer, sends nothing and is a failure of the store: it waits by the steps of 14, and its due sales show
    the reason and count their 3 days.
14. A failed attempt is repeated after 1, 2, 4, 8 up to 60 minutes. With `/info` good, a 5xx, silence for 15 s,
    a 404, a redirect or an answer that breaks the contract delays that sale; 401, 403, 429 or a second sale
    failing in the same sweep delays the whole store by the same steps. A good answer, saving the connection,
    turning sending on or "Try again" clears the store's wait. After 3 days of failures a sale stops, visible,
    until somebody presses "Try again". An unknown state or problem is accepted and shown in general words.

14a. Stores are served side by side (5 at once), one request at a time each and at most 30 s a sweep.
15. 400 and 413 settle that version: it is not repeated, the reason shows, the others go on.
16. Two workers at once, or a worker killed after the store answered, end in the same state: a repeated message
is the same message.
17. The simulated store checks the signature (valid, invalid, expired), the versions, the renewal and price
rules of the contract, and can be slow, down or refuse one sale.
18. An answer updates the sale's state, and the deal's value (the store's sum of products - discount +
shipping, with a line in the history when it changes) only while the deal is won, the answer is of its
newest version and nothing is `pending`. An answer whose version is above ours raises ours over it and
sends again. It makes no version and changes nothing else of the
deal. An answer read before a newer one is dropped; one for another sale is invalid.

### S4 - The link on the deal, and to the customer

19. The deal page has a "Store" section when the deal has a sale: waiting to be sent, or waiting for the store
    with the reason and the time of the next try; refused, with what to correct, naming the product when the
    store points at one; given up, with "Try again"; or the state in words (waiting for the customer, paying,
    paid with the order's number, canceled) and the problem in words with what to do. When the store's sum differs from the products', both show, saying
    that the store's is charged. With sending off and a change waiting, it says that sending is off and the
    store does not know it. It updates by itself.
20. Pressing "Won" (the deal page is the only screen that wins) on a deal with products while sending is on reads the store first. Nothing different: it is
    won at once. A price that changed (saying that the store charges its own), a product sold out, short or
    gone, a received amount that does not match, or a store that does not answer in 5 s: a dialog says so and offers
    to win anyway or go back.
21. Opening the page of a deal with a settled sale reads its state in the store once, so a paid, expired or
    sold-out sale shows. If it fails, the last known state stays with its time.
22. "Renew link" shows only for an expired link with no order; it says that prices are updated. The link's
    address stays the same, so what the customer has works again. With an order there, the page says to create
    another deal.
23. "Copy link" copies it and says so.
24. "Send on WhatsApp" is one click: it sends a short message in Portuguese with the link to the deal's
    conversation, or to the contact's latest individual one, by the same rules as answering there (somebody
    else's conversation is refused naming who has it). A second click while it runs, or a repeated request,
    sends one. Never to a group, nor to a conversation of another contact. The contact's name is beside the
    button and, after it, who sent it and when. Without a conversation the page says so and keeps "Copy link".
25. "Send" and "Copy" are offered only while the link can be used: the deal is won, its newest version is
    settled and not `pending`, the state is waiting or paying, and there is no problem.
26. The link opens only in `GET /deals/:id/sale`, for who may see the deal, never in a log, event, audit row or
    error.
27. What a model reads (conversation, answers kept by the flow) has `[link de compra]` where the link was,
    also when a person pasted it or the customer wrote it back; links the AI may open never include it.
28. The store page says when the store is being waited for and why, how many sales wait and how many were
    given up, with "Try again" for all of them, those of deleted deals too.
29. The contract document gains events, answers, signature, sales and retry rules, naming no real store.
30. Reopening, losing or deleting a deal whose sale the store has asks first: the customer's link stops
    working; if money was received, somebody must return it if the sale does not go on; if the order is paid,
    it stays in the store.

## Not in this stage

| What                                                                       | Why                                                   |
| -------------------------------------------------------------------------- | ----------------------------------------------------- |
| orders in the chat, "Being canceled", the filter of won deals not paid yet | stage 3 (`consequencias-da-resposta.md`)              |
| `contact.changed`, `contact.deleted`, the address the store reads          | stage 4                                               |
| the page of events of 30 days, the daily check                             | stage 5                                               |
| a message of the company's own for the link                                | not asked; the attendant can write before or after it |
| automatic messages when the order changes                                  | decision 6: not at first                              |

## Side effects

| Item             | Applies? | Where                                                                                                                       |
| ---------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | 4, 7, 18, 22, 24: `store.sending_on`, `store.sending_off`, `store.rules`, `deal.terms`, `deal.link_renew`, `deal.link_send` |
| Tenant isolation | yes      | `deal_sales`; `stores_to_send()` gives ids only                                                                             |
| Access           | yes      | Surface                                                                                                                     |
| Error texts      | yes      | both catalogs                                                                                                               |
| Queue or job     | yes      | `store-send`, in shared and architecture                                                                                    |
| Realtime         | yes      | kind `deal` after answers and failures                                                                                      |
| Env var          | yes      | door 5: compose, `.env.example`, self-hosting; the dev worker in Coolify gets `STORE_MODE=test`                             |
| Migration        | yes      | additive                                                                                                                    |
| Screen, copy     | yes      | both sizes, both languages, e2e                                                                                             |
| Dependency       | yes      | none new; the worker bundle now has `packages/store`                                                                        |
| WhatsApp         | no       | an ordinary text through the ordinary queue                                                                                 |
| Contact data     | yes      | leaves for the company's store: name, phone, e-mail; nothing new is stored                                                  |
| Logs             | yes      | store id, codes and counts                                                                                                  |
| Decisions, docs  | yes      | AD-089; store contract, user guide, self-hosting, architecture, AGENTS                                                      |

## Assumptions

None left open.

## Answers

Renato, comments of 2026-12-22 on the discovery document, "Approved" on each of its nine decisions. For
this stage: 3 (won = the deal's status, any funnel, with a product of the store; an expired link or canceled
order does not change the deal), 4 (agent up to 10%, admin up to the store's limit, only an admin marks
received, all adjustable for each company), 5 (old sales never, not even in the reading of changes), 6 (no
automatic message), 8 (mapping reduced to the e-mail; discount, shipping and received are the deal's own
fields).

By the product-owner proxy, 2026-12-22: Q1 terms change on an open or a won deal - yes; products only on an open
one - overruled by the round above (H4), because the owner's contract sends `sale.won` again on a change of items.
Q2 a received amount that differs is warned, not refused - yes, with the expected amount. Q3 a fixed text that
never says "pay" - yes. Q4 agents win, renew, retry and send - yes. Q5 the store off turns sending off - yes, and
the store on says that sending is still off. Q6 winning is never blocked by the store - yes.

## Differences from the source

None.

## Sources

- discovery https://claude.ai/artifact/FGqAWRwqcLFBsZeinJPuwz, stage 2 - binding
- `/mnt/project-files/store-integration/`: `prompt-romantize.md`, then `contrato-original.md`,
  `resposta-da-loja.md`, `consequencias-da-resposta.md` - binding, the first wins
- `.specs/STATE.md` AD-003, AD-006, AD-036, AD-066, AD-087, AD-088 - binding
