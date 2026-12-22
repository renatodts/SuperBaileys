# The store's orders are checked every day, and every exchange with the store can be seen

Stage 5 of five, the last, of the store integration. **Approved**: by proxy under Renato's
standing authorization of 2026-12-20 (fresh product-owner sub-agent, 2026-12-22), with four changes, all in: how a deleted
buyer is recognised (2a), what a failed incoming row says (14), the guide in Portuguese for Renato and the old lines of the
guide corrected (19), and what Renato is told at delivery (after the criteria).

**Break the plan:** round 1 - critical: 1 - an old order of somebody whose contact was deleted made that person again and told
the store: a check makes no contact for such a buyer (Must never, criterion 2a). High: 4, all taken - a sale that waits because
the whole store fails had no row of its own (9); after a change of address the buyers no longer counted as such (4); a restored
store, or an order saved late in it, was never seen by a point that only goes forward (3a, once a week from the start); a deal
page open during a large check did not update (8). "Try again" also ends the wait of the store (15).

**Settled mid-build:** none

**Side effects check:** every row of the table below checked against the code: tenant isolation, access, error texts, queue, realtime,
migration, merge, screen, copy, logs (ids, codes and counts); contact data noted for the erasure item

**Docs check:** store contract, user guide (with how to turn the store on and off), architecture, decisions, STATE, AGENTS of db, shared, store, api, worker, web, e2e

**Review:** sent at c42a161

**Fix pass:** done - a contact that finds the store refusing everything is due again with the others, so its failure is in the page

## Problem

An order the store could not tell for 3 days (we were down, the secret was wrong) never shows here, and neither do the
orders from before the connection. And when a sale, a contact or an order does not get across, an admin sees only a count
and the last reason: not which one, when, or how often, so they call whoever wrote the code.

When this ships, SuperBaileys reads once a day what changed in the orders of the store and corrects what is missing or old,
and an admin sees the last 30 days of what went and came, why something failed, and can try it again.

## Must never

| Must never                                                       | Mechanism                                                                                                                       | Criterion |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The check puts an older order over a newer one, or doubles one   | it stores orders by the same `receiveOrder` as the messages: only a greater version, under the same locks                       | 2         |
| The check brings back somebody whose contact was deleted here    | it makes no contact for a buyer who has another order whose contact is gone                                                     | 2a        |
| The check changes a deal, or sends a customer something          | the same function; nothing else is written but the point and the events                                                         | 2         |
| The point moves past an order that was not stored                | the point is saved after every order of its page, only if store, address and point are still those of the reading               | 3, 4      |
| An order is lost for good because one of its page cannot be read | an order that is no order is skipped and shown as refused; the others are stored                                                | 5         |
| Orders of a test store enter a live install                      | `GET /info` before each turn, and `test` of each order                                                                          | 1, 5      |
| A name, phone, e-mail, amount, link or key is in an event or log | the table has only ids, order numbers, words of our own code and the name of a field, matched against a list of allowed letters | 10, 16    |
| Somebody without the secret fills the database with events       | a message whose signature is not good is counted in one row for each reason and hour                                            | 11        |
| Writing an event breaks or delays what it tells about            | no key to `stores`, so no lock of it; an event of the send is written with its result; one of a received message after it       | 12        |
| A refused version is sent again                                  | "Try again" acts only on a message that still waits or was given up                                                             | 15        |
| One company sees another's events                                | forced RLS, admin of the company only                                                                                           | 14        |

## External behavior

The contract is the owner's (`/mnt/project-files/store-integration/prompt-romantize.md` over `contrato-original.md`),
accepted in writing by the store's team, who say that `GET /orders?after=` is written and tested on their side
(`resposta-da-loja.md`). Nothing in it changes; `docs/store-contract.md` gains the route, which it did not have. All is
verified against the simulated store, never against a real one.

| Behaviour                                                                                             | Known by                                                        |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `GET {base}/orders?after=X`, `Authorization: Bearer <the store's read key>`                           | the owner's contract                                            |
| `{ "orders": [...], "next": "..." }`, at most 100, oldest change first, each as `data` of the message | the owner's contract                                            |
| `next` is given back in `after`; without `after` it starts from the beginning                         | the owner's contract, for our own reading; the same words here  |
| with nothing new, `orders` is empty                                                                   | assumed; a `next` that does not advance ends the reading too    |
| what the store does with a point it does not know, or with orders saved at the same time, is not said | so a 400 to a point, and once a week, starts from the beginning |

## Shape

It reuses the client, the order rules and the waits of the stages before. Rules are in `packages/db`, under tests.

- Migration `0059`: table `store_events`; columns `orders_*` on `stores` (point, last reading from the start,
  due, attempts, the check under way, found, last good check, code) and `heard_at`; functions `stores_to_check()`, `purge_store_events()`.
- `packages/store`: `readOrders`, one page; the simulated store answers `/orders`.
- `packages/db/src/store-check.ts`: claim, save a page, end, fail, ask for one now. `store-events.ts`: write, list, retry.
- `apps/worker/src/store-check.ts`: queue `store-check`, a sweep a minute that serves the stores due.
- `apps/api/src/store-event-routes.ts`; the receiver and the feed write their events.
- `apps/web`: page `/sales/store/events`, the card "Latest events" and the check on the card "Orders".

```mermaid
sequenceDiagram
  participant K as worker, every minute
  participant D as Postgres
  participant S as Store
  K->>D: stores due? claim one (due again in 5 min)
  K->>S: GET /info
  loop until nothing new, or 30 s
    K->>S: GET /orders?after=point
    K->>D: each order: receiveOrder, by version
    K->>D: save the point and the events
  end
  K->>D: done: due in 24 h, or failed: due in 1 to 60 min
```

Changes underneath: `receiveOrder` gains "this is a check" and refreshes the address of an order the store took with it;
`holdStore` and `holdContacts` write an event for each message they make wait; `ordersStatus` reads `heard_at`; the deal's order
and sale sections listen to an `order` that names no deal nor contact.

Locks: `receiveOrder` keeps its order (store shared, contacts, order). Saving a page takes the store alone, after them.

## Entities

`store_events`, one row for each message, not for each attempt: `id`, agency, company, `store_id` (no key), `key` (the message
id; for counted ones, kind and hour), `direction` (`out`, `in`), `type`, `record_id` (deal or contact), `number` (order),
`version`, `result` (`done`, `known`, `refused`, `failed`), `code`, `field`, `by_check`, `count` (attempts, or orders of a
check), `first_at`, `at` (last attempt). Unique by store, direction and key. A `done` row never goes back.

| `type`                                                        | Direction | Told when                                                            |
| ------------------------------------------------------------- | --------- | -------------------------------------------------------------------- |
| `sale.won`, `sale.lost`, `contact.changed`, `contact.deleted` | out       | each attempt, and each time it was due and the store failed          |
| `order.changed`                                               | in        | each message with a good signature, and each order a check corrected |
| `message.refused`                                             | in        | no good signature, no secret or too large; counted                   |
| `changes.refused`                                             | in        | a reading of changes with a wrong or missing key; counted            |
| `orders.check`                                                | out       | one for each check, with how many orders it corrected                |

## Surface

| Route                          | Who                   | Answers                                                                                                                         |
| ------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /store-events`            | company admin, master | `companyId`, `failed=1`, `cursor`, `limit` (1 to 50, 50); `{ store, items, nextCursor }`                                        |
| `POST /store-events/:id/retry` | same                  | `{ id }`; 404; 409 `cannot_retry`, `store_off`; 429                                                                             |
| `POST /stores/:id/check`       | same                  | `{ id }`; 409 `store_off`; 429                                                                                                  |
| `GET /stores`                  | same                  | new `check` `{ at, found, code, nextAt, running }`; `orders.receivedAt` is now of the last message, not of what a check brought |

## Doors

1. Migration `0059`, additive. The version before it ignores it, and writes no events meanwhile.
2. `GET /orders` enters the contract document as the owner agreed it.
3. A store that is on is checked as soon as this arrives: its past orders come in, and with them the contacts who bought
   (stage 3, criterion 11), who are then told to the store if sending is on.
4. Queue `store-check`.

## Criteria

### S1 - The check corrects what is missing

1. A store that is on is checked when it is turned on, when its read key changes, and every 24 h after a good check. It needs
   only the read key. One that is off, of a suspended company, of another environment, contract or currency is not read
   further than `/info`.
2. An order missing here, or older than the store's, ends as the store has it, by the rules of its message (whose it is, a new
   contact, no deal touched, nothing sent). One already here in that version or a newer one changes nothing.
   2a. A buyer who has another order here without a contact (its contact was deleted, or it names one that was) gets none from a
   check: the order shows under "Without contact". It is the same buyer by phone, with or without the ninth digit, or by e-mail.
3. The next check begins where the last one ended. The point is saved after each page, so a check cut in the middle goes on
   from there, and repeats at most one page. Two at once do no harm.
   3a. Once a week it reads from the start, so what a point cannot see (the store restored a backup, or saved an order late) is
   found within 7 days.
4. If the address, the key or the store's switch changes during a check, nothing of it is saved from then on. An edited address
   begins from the start, also of the same store, and the orders found there count as of the new address: their buyers go on
   being told to the store.
5. An order that is no order, or of the other environment, is skipped, shown as refused, and the check goes on. If an order
   cannot be stored now (contacts busy, an error), the check stops before it and tries again.
6. A failure of the store (keys, no answer, invalid answer, no such route) is tried again after 1, 2, 4... up to 60 minutes,
   without end; the page shows why. It never makes sales or contacts wait. A 400 to a point begins from the start; one
   without a point is a failure.
7. A turn takes at most 30 s of a store; a longer reading goes on in the next sweep, and one that lasts more than 6 h of
   turns ends as a failure. Five stores at a time.
8. The card "Orders" says when the last check was and how many orders it corrected, that one is running, or why it failed and
   when it is tried again, and has "Check now". It says apart when the last order was received by message, so a broken secret
   is not hidden by the check. Screens that show orders update, an open deal too.

### S2 - Everything that went and came is written down

9. Each message to the store has one row with its last result: accepted, already known there, refused with code and field, or
   failed with the reason and how many times it was tried, also when it waits because the whole store does. The next version is
   another row.
10. A row holds no name, phone, e-mail, amount, link, key, nor any text of the store but the name of a field, kept only if it has
    the form `data.items.0.variantId`.
11. A message of the store with a good signature has one row by its id, however often it repeats; after `done`, a repeat
    changes nothing. One without is counted by reason and hour, and so is a reading of changes with a wrong key.
12. An event of what we send is written in the transaction of its result. One that cannot be written for a received message
    makes the store repeat it, which changes nothing else.
13. Events last 30 days from their last attempt, then are deleted; the page never shows an older one.

### S3 - An admin sees it and acts

14. "Events", from the store page, lists the company's events, newest first, 50 at a time with "Show more": time, sent, received or check,
    what it is in words, its record, the result and the reason in words, and the number of attempts. A deal or contact that
    still exists is a link, named by its kind and the first 8 characters of its id; an order by its number. "Only failures"
    shows refused and failed ones. Empty, loading and error states. Only admins and masters; others get 403, another company 404.
15. "Try again" shows on a message that still waits or stopped after 3 days, and on the last
    check while it is failed. It tries that one now, and the store or its contacts stop being waited for. A failure whose record has since changed says that a newer version
    replaced it. One that came says that the store repeats it, and that "Check now" brings the order. One that waits says when the next try is. A refused one has no button: its record is to be corrected.
16. The store page has a card "Latest events" with the last 5 and the link to all. New events show by themselves.

### S4 - Contract, simulated store, guide

17. The simulated store answers `/orders` by its last changes, 100 at a time, and `pnpm store:sim` too.
18. The contract document gains `GET /orders`, naming no real store.
19. The user guide has the steps to turn the integration on and off: what to fill in, where each value goes on each side, what
    each switch starts and stops, and no longer says that old or missed orders do not appear. Renato gets it short, in Portuguese,
    with the names of his store's variables.

Renato is told at delivery: the first check may make many contacts at once, who go to the store if sending is on; somebody
deleted before any order of theirs was here cannot be recognised, and may come back.

## Not in this stage

| What                                          | Why                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------- |
| asking the store again for each sale's state  | the deal page asks when opened; its order comes by the check                            |
| "Try again" for a message the store sent      | the store repeats it, and "Check now" brings the order                                  |
| a notice outside the panel when a check fails | the product has none yet                                                                |
| the good readings of changes in the list      | one each 10 minutes would hide the rest; the card "Contacts" says when the last one was |

## Side effects

| Item             | Applies? | Where                                                                                                               |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| Audit sentence   | no       | nothing is configured; retries have none since stage 2                                                              |
| Tenant isolation | yes      | `store_events`; the two functions give or delete by id and date only                                                |
| Access           | yes      | Surface, two companies                                                                                              |
| Error texts      | yes      | both catalogs                                                                                                       |
| Queue or job     | yes      | `store-check`: shared schema, idempotent, architecture                                                              |
| Realtime         | yes      | `order` with ids for each order when a page changed up to 10, else one of the company; `deal` without id for events |
| Env var          | no       |                                                                                                                     |
| Migration        | yes      | additive                                                                                                            |
| Merge            | yes      | an event keeps the id it was sent with; the contact that went is no link                                            |
| Screen, copy     | yes      | both sizes, both languages, e2e                                                                                     |
| Dependency       | no       |                                                                                                                     |
| WhatsApp         | no       |                                                                                                                     |
| Contact data     | yes      | ids only, for 30 days. For erasure: a check from the start brings a deleted order back                              |
| Logs             | yes      | store ids, codes and counts                                                                                         |
| Decisions, docs  | yes      | AD-093; store contract, user guide, architecture, STATE, AGENTS                                                     |

## Assumptions

None left open.

## Answers

Renato, comments of 2026-12-22 on the discovery document, "Aprovado" on each of its nine decisions. For this stage: the
document's stage 5, "daily check, complete page of events and the guide to turn on and off"; "30 days of what comes in and goes
out, without personal data or the link"; 2 (a buyer nobody knew becomes a contact), 5 (old contacts yes, old sales no).
