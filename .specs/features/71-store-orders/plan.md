# The store's orders arrive and show in the conversation

Stage 3 of five of the store integration. **Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with
conditions" - 1 carried by External behavior and 7, 2 by 7, 3 by 11, 4 by 16 and 19, 5 by 24, 6 by 25, 7 by Not in this
stage and the user guide, 8 by 20 - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 0, high: 5, medium: 8, all fixed - H1 one odd field
made the store give up on an order: only what identifies it can refuse it (7); H2 ids that are not ours and broken
characters would fail on every repeat (7, 10); H3 one lock order with merges: store, contacts, order (Shape); H4 the
connection is checked again in the transaction (3); H5 a second number of a merged contact is found (10); then
country code (10), orders of the old address (21, 24), another company's deal (8 in Must never), "had been paid" (25), a
person's choice (13), a long import (8), an order and a first message at once (11), 413 (2, 6)

**Settled mid-build:** the order's name lines are joined with "·", not sentences; a panel of `packages/ui` no longer
closes with the Esc of a dialog opened over it; the board's filter is one selector shown with "Won"

**Side effects check:** audit, tenant isolation, access, error texts, realtime, migration, merge, screen, copy, contact
data, logs, decisions, docs - gaps found and fixed: the list of tables in the migration test, the store page's answer in
its api test, the store page listens to `order`

**Docs check:** store contract, user guide, architecture, decisions, STATE, and the `AGENTS.md` of db, store, api, web and
e2e - the order event, its answers and retries, the table, the routes, the screens and the simulated store added

**Review:** sent at bd99337; fresh sub-agent, 2026-12-22 - critical: 0, high: 0, medium: 2, low: 5 (`review.md`)

**Fix pass:** done - all seven: a failed background read keeps the store page's form; a store that moves to another
address keeps its orders; a merged contact is no longer "created by this order"; the count follows the company; times
and links a database or a panel cannot use; one sentence for the wrong environment; a failed first read is said on the
contact and the deal and tried again in the conversation. For the owner: whether the contract should say that
`customer.whatsapp` carries the country code

## Problem

Since stage 2 a won deal gives a purchase link, but what happens after it stays in the store: an
attendant asked "where is my order?" opens the store's panel, searches the customer and comes back. A
customer who bought on the site and then writes is a stranger here. And nobody can list the deals that
were won and never paid.

When this ships, the store tells SuperBaileys each change of an order. The order shows in the
customer's conversation, on the contact and on its deal, with state, products, tracking and a link to
the store's panel. A buyer nobody knew becomes a contact. The board separates won deals not paid yet
from those paid and later canceled.

## Must never

| Must never                                                             | Mechanism                                                                                  | Criterion |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------- |
| Somebody else writes an order here                                     | HMAC of the store's own secret, 5 min window, constant time, before the body is parsed     | 1, 2      |
| An order of a test store enters a live install, or the other way       | `data.test` against `STORE_MODE`, after the signature                                      | 4         |
| An old message replaces a newer one, or a repeat changes anything      | one row per order, written under a lock only by a greater `version`                        | 5         |
| An order changes the deal, or sends the customer something             | the receiver writes only the order and, for a new buyer, the contact                       | 9, 14     |
| An order of one company reaches another                                | the tenant comes from the address of the store; ids in the message are looked up inside it | 3, 8      |
| A deleted contact comes back                                           | an order that named or had a contact never creates one                                     | 12        |
| A message, a customer's data or a secret goes to a log, event or audit | logs carry the store id and a code; realtime carries ids; audit carries the order's number | 6         |
| An address the store typed runs code in the panel                      | `https` only, checked on arrival; anything else is dropped                                 | 7         |
| A real store's name or rule is in the code                             | neutral words; a search before the pull request                                            | 28        |

## External behavior

The contract is the owner's (`/mnt/project-files/store-integration/prompt-romantize.md` over
`contrato-original.md`), accepted in writing by the store's team (`resposta-da-loja.md`); what it means
here is in `consequencias-da-resposta.md`. All of it is verified against the simulated store.

| Behaviour                                                                                          | Known by                                           |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `order.changed` to `POST {install}/api/stores/{id}/events`, signed as Standard Webhooks 1.0.0      | the owner's contract                               |
| any answer but 2xx is repeated for 3 days, except 400 and 413; no answer in 15 s is repeated too   | the owner's contract                               |
| `status`: `awaiting_payment`, `paid`, `expired`, `canceled`; `stage` only when paid                | the owner's contract                               |
| a paid order with `withdrawalAskedAt` is being canceled; back to `null` it goes on                 | the store's written answer                         |
| a refund may be partial: only `refund.cents` says how much                                         | the store's written answer                         |
| a sale may have an expired order and a new one; a paid order canceled later never reopens the sale | the store's written answer                         |
| `contactId` is null when the order was born on the site, and may name a contact merged since       | the owner's contract                               |
| `number` is not reused by one store                                                                | assumed from "number" as the order's id; key below |

## Shape

It reuses the connection and secrets of stage 1, the signature of stage 2, the public receiver pattern
of the bot webhooks, and the contact rules of the CRM.

- Migration `0057`: table `store_orders`, `contacts.source`, `stores.refused_at`,
  `refused_code`, function `store_for_call(id)`.
- `packages/store`: `verifyMessage` in `sale.ts`, `orderEventSchema` in `contract.ts`; the simulated store makes, signs,
  sends, repeats and reorders orders.
- Locks, always in this order: the store (shared), the contacts of the company (the advisory lock of merges and
  deletions), the order, its contact.
- `packages/db/src/store-orders.ts`: receive, link to a contact, list, link by hand, filter of the board.
- `apps/api/src/order-routes.ts`: the public receiver in its own scope, and the panel's routes.
- `apps/web`: proxy headers; `app/sales/orders.tsx` (list), used by the conversation, the contact, the deal and
  the page `/sales/orders`; texts in `lib/orders.ts`.

```mermaid
sequenceDiagram
  participant S as Store
  participant W as Panel proxy
  participant A as api
  participant D as Postgres
  S->>W: POST /api/stores/{id}/events (signed)
  W->>A: the exact body, and the three signature headers
  A->>D: whose store is it, its secret
  A->>A: signature, clock, environment, form
  A->>D: one transaction: lock, greater version?, contact, order
  A-->>S: 200 { applied }
  A-->>W: realtime `order` (ids)
```

## Entities

- `store_orders`: `id`, company, store, `origin` (of the store's address when it arrived), `number`, `version`,
  `sale_id` (text, as sent: the deal may be deleted or never ours), `contact_id` (`ON DELETE SET NULL ("contact_id")`),
  `contact_via` (`contact`, `sale`, `phone`, `email`, `created`, `person`; null: never linked), `status`,
  `withdrawal_asked_at`, `was_paid`, `ordered_at`, `data` (what the screen shows: buyer, items, amounts, stage,
  payment, delivery, tracking, refund, panel address), `received_at`. Unique by store, origin and number.
- `contacts.source`: `store` for one made by an order, else null; a merge keeps the one of the contact that stays.

## Surface

| Route                           | Who                   | Answers                                                                                                                                       |
| ------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /stores/:id/events`       | the store, signed     | 200 `{ applied }`; 400 `invalid_order` `{field}`, `wrong_environment`; 401; 404; 413; 429; 503 `store_off`                                    |
| `GET /store-orders`             | member                | one of `contactId`, `dealId`, `companyId` (with `unlinked=1`), `page`; `{ store, items, total, active, unlinked, page, pageSize }`, 20 a page |
| `PUT /store-orders/:id/contact` | member                | `{ id }`; body `{ contactId }`; 404 for a contact of another company                                                                          |
| `GET /board`, `GET /deals`      | member                | new filter `payment=unpaid`, `payment=canceled` (won deals only); `store` in the board                                                        |
| `GET /stores`                   | company admin, master | new in the view: `orders` `{ receivedAt, refusedAt, refusedCode }`                                                                            |

## Doors

1. Migration `0057`, additive. The version before it ignores all of it.
2. `POST /api/stores/{id}/events` is public and promised to the stores: its path and answers are contract.
3. The web proxy passes `webhook-id`, `webhook-timestamp` and `webhook-signature` on that path only.
4. Realtime gains the kind `order` (ids only); a browser of the version before ignores it.
5. An order's number counts within the store's origin, so another store at the same connection does not
   collide with the old one's orders. A store that moves to another address keeps its own: same number, made at the
   same instant.

## Criteria

### S1 - The store's message is received, once

1. `POST /stores/:id/events` takes the exact body with a good signature made with "secret of what the store
   sends": any of several signatures separated by spaces, a timestamp within 5 minutes both ways, compared in
   constant time. The owner's published example signature is a test. A wrong, missing or late one: 401 and
   nothing is stored but the refusal of criterion 6.
2. Nothing of the body is read before the signature is good. The body is at most 64 KB (413, read a little
   past it so the refusal is known), whatever its content type says; 300 requests a minute for each store (429).
3. An unknown address, and one of a suspended company or agency, answers 404. A store without that secret: 401.
   A store that is off: 503, only after a good signature, so the store keeps trying while the admin fixes it. The
   connection is checked again inside the transaction: another address or secret meanwhile answers 503.
4. An order whose `test` is not the environment of this install: 400 `wrong_environment`.
5. An order is stored when it is new or its `version` is greater; an equal or older one answers 200
   `{ applied: false }` and changes nothing. The same message twice, two at once, 5 after 4 and 4 after 5 end with
   version 5. An event of a type not known answers 200 `{ applied: false }`.
6. The store page says whether orders are being received and what is missing if not, when the last order arrived, and the last refusal with its reason in words when it is
   newer than the last order. It shows the address to give the store, with "Copy". Logs carry the store id and a
   code.
7. Only a wrong `number`, `version`, `test`, `status` or `createdAt` answers 400 with its `field` (`data.version`): the
   store never repeats it. Any other missing, wrong or too long field is stored empty or cut, and the order is
   accepted. A status, stage, payment, delivery or refund state this version does not know is stored and shown in
   general words. Control characters and broken surrogates are removed. `panelUrl` and `tracking.url` stay only when `https` (or `http` of a simulated store).
8. The answer comes after the order is stored; a failure answers 500 and the store repeats. It waits at most 5 s for
   the contacts (a long import holds them), then answers 503.
9. Receiving an order never changes a deal, its value, its stage or its sale, and makes no version of a sale.

### S2 - Whose order it is

10. The first match wins: the contact `contactId` names, also when it was merged into another; the contact of the
    deal `saleId` names; the contact with the buyer's WhatsApp, with or without the ninth digit, also as a second
    number of a merged contact (one already on WhatsApp first, then the oldest), the digits read with the country
    code they carry; the contact with the buyer's e-mail in the field chosen on the store
    page, in any case, when only one has it. An id that is not one of ours is no match, never an error.
11. No match and no `contactId`: a contact is created with the buyer's name and phone, marked "came from the
    store", with the e-mail in the chosen field. A phone that is not valid creates none: the order goes to the
    list of criterion 20. A contact that exists is never changed: not its name, phone, e-mail or source. Two orders of the same buyer at once make one contact. When the buyer writes on
    WhatsApp, the message lands on that contact; a first message in the same instant as the first order may make two,
    which "Duplicates" joins.
12. An order that had a contact keeps it on later versions; only a merge moves it, to the contact that stays. If
    the contact was deleted, or `contactId` names one that no longer exists, the order stays without contact
    unless 10 finds another, and creates nobody. An order never linked is tried again at each new version.
13. A member may choose another contact of the company for an order ("Change contact"), and the history of the
    company says who did. No later version changes that choice, even if that
    contact was deleted.
14. No message goes to the customer, no conversation is opened and no bot or flow runs.

### S3 - Where it shows

15. The conversation of a contact with orders has the button "Orders", with how many are in progress (waiting for
    payment, or paid and not delivered nor canceled); on a phone it is in "More options". A contact without
    orders shows nothing new.
16. It opens a side panel with the store's name and the contact's orders, newest first, 20 at a time: number, state in words, date, products with
    quantity, total, how it is paid and delivered, tracking (carrier, code, "Track") and "Open in the store".
    Links open in another tab, so the draft stays.
17. The state in words: "Waiting for payment", "Paid", "Preparing", "Sent", "Undelivered", "Delivered", "Expired",
    "Canceled"; a paid one with a withdrawal asked is "Being canceled", whatever its stage. A refund says its own
    amount and whether it is waiting or done, never the total. An order of a test store says "Test".
18. Each order says how it was linked when it was by phone or e-mail, or when the contact was created by it, and
    the buyer's name when it is not the contact's, so a wrong phone is noticed.
19. The contact's page has the same list in a card with the store's name, and says "Came from the store" for a contact made by an order.
20. The page "Store orders", in Sales for every member of a company with a store, lists the company's orders, with the
    filter "Without contact" and its count, and "Choose contact". It and all the lists stay when the store is off.
21. The deal's "Store" section shows the order of its sale: a paid one first, then one waiting for payment, then
    a canceled one that had been paid, then the newest, among those that arrived since the sale began in its
    store. When an order of the deal arrives while it is open, the
    sale's state is read from the store again.
22. Everything updates by itself when an order arrives, is linked or its contact is merged.

### S4 - Won and not paid

23. The board's "Won" filter has "Not paid yet" and "Paid and canceled later". The counts and sums follow it.
24. Not paid yet: a won deal with a sale for the store (waiting to be sent, refused and given up too), without a paid order, without money marked as received,
    whose sale the store does not say is paid, and that is not of 25. An expired or canceled order that was
    never paid counts here.
25. Paid and canceled later: a won deal whose order of 21 is canceled and had been paid: it has
    `paidAt`, a refund or the payment `outside`, or arrived as paid before. "Being canceled" is
    still paid.
26. The filters show only in a company with a store. They change no deal.

### S5 - Contract and simulated store

27. The simulated store sends `order.changed` when a sale is paid, for an order born on the site, and again on
    demand: repeated, out of order, with a wrong or late signature. `pnpm store:sim` prints the secret and takes
    the address to send to.
28. The contract document gains the event, its fields, the answers and the retries, naming no real store.

## Not in this stage

| What                                                              | Why                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `contact.changed`, `contact.deleted`, the address the store reads | stage 4; a contact made here is found there by its `source` and order        |
| orders that did not change since the connection                   | they arrive at their next change; the daily check of stage 5 brings the rest |
| the daily check of orders and the page of 30 days of events       | stage 5; until then an order lost after 3 days off does not come back        |
| automatic messages when the order changes                         | decision 6: not at first                                                     |
| orders in what the AI reads                                       | not asked; the order has personal data                                       |
| exclusion from campaigns                                          | there are none in the product; `contacts.source` is the mark for them        |

## Side effects

| Item             | Applies? | Where                                                                                                    |
| ---------------- | -------- | -------------------------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | `contact.create` by the store, `store_order.link`                                                        |
| Tenant isolation | yes      | `store_orders`; `store_for_call()` gives ids only                                                        |
| Access           | yes      | Surface                                                                                                  |
| Error texts      | yes      | both catalogs                                                                                            |
| Queue or job     | no       | an order is small and stored in one transaction                                                          |
| Realtime         | yes      | `order`; `contact` for a new contact                                                                     |
| Env var          | no       | `STORE_MODE` and `STORE_SIM_HOSTS` exist                                                                 |
| Migration        | yes      | additive                                                                                                 |
| Merge            | yes      | orders follow the contact that stays                                                                     |
| Screen, copy     | yes      | both sizes, both languages, e2e                                                                          |
| Dependency       | no       |                                                                                                          |
| WhatsApp         | no       |                                                                                                          |
| Contact data     | yes      | arrives: buyer's name, phone, e-mail, what they bought. Never CPF nor address. Noted for contact erasure |
| Logs             | yes      | store id and code                                                                                        |
| Decisions, docs  | yes      | AD-090; store contract, user guide, architecture, STATE, AGENTS                                          |

## Assumptions

None left open.

## Answers

Renato, comments of 2026-12-22 on the discovery document, "Approved" on each of its nine decisions. For
this stage: 2 (create the contact, with origin "store"; without a valid phone the order goes to a list
apart), 3 (an expired or canceled order does not change the deal; a filter shows the won ones not paid),
6 (no automatic message). From the same document: the screen says how an order was linked and lets a
person change it; a deleted contact is not created again.
