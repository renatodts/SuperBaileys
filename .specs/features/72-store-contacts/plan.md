# The store keeps the contacts who bought, and can read again what changed

Stage 4 of five of the store integration. **Approved**: 2026-12-22 - product-owner proxy sub-agent:
"APPROVE with conditions" - 1 carried by 1, 3 and 13, 2 by 13, 3 by 18, 4 by 15, 5 by 12 and Side effects, 6 by 12 and the user
guide, 7 by 21, 8 by 3 - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 1, high: 5, all taken - C1 a sale already gave the
store the contact's data: sending a sale marks its contact as known (10a); H1 a store lock in the new triggers deadlocked with
the store's own actions: they take none, and rows start whether sending is on or not, so there is no first batch to build and no
race with the switch (3, Shape); H2 contacts that fail wait alone and are paced (11); H3 versions jump after a restored backup
(15); H4 what Q1 leaves out is said there; H5 a merge while sending is off keeps the person (9)

**Settled mid-build:** none

**Side effects check:** audit wording, tenant isolation, access, queue, realtime, migration, merge, screen, copy, contact data, logs,
decisions - gaps found and fixed: the api tests read the log through a stub of the logger, since the real one writes past
`process.stdout`; contact data noted for the erasure item (ids and versions only)

**Docs check:** store contract, user guide, architecture, decisions, STATE, AGENTS of db, store, api, worker, web, e2e

**Review:** sent at 4f1ca40

**Fix pass:** done - all five findings: a contact's row is locked before the store is read, so a new e-mail field and a change
of a contact always see each other; `accepted_version` says what the store has; settling and releasing are apart; a restored
backup makes new message ids; a 429 counts for the 3 days. Also: a refusal between two failures is an answer

## Problem

The store hears of a contact only inside a won deal. A phone or e-mail corrected here stays wrong there, two
contacts joined here stay two there, and somebody who bought on the site is never tied to their contact. A message
that was lost after 3 days, or sent while a secret was wrong, is lost for ever: the store has no way to ask what it
missed.

When this ships, the store has a current copy of each contact who bought, deletions and merges included, and reads
from us, whenever it wants, everything that changed in contacts and sales since the last time it asked.

## Must never

| Must never                                                                | Mechanism                                                                                                                            | Criterion |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| A contact who never bought reaches the store                              | only `track_store_contact` starts a row: a won deal with a product of this store, an order of it, or a merge with a contact it knows | 1, 2, 9   |
| Contact data leaves before an admin turned sending on, or after it is off | a row holds ids only; the sweep and the reading of changes give nothing while the store or sending is off                            | 3, 17     |
| Contact data reaches another store than the one the person bought from    | purchases older than `stores.site_since` do not count; rows older than it are never sent nor listed                                  | 4         |
| A name saved as a private note reaches the store                          | one SQL function, `store_contact_view`, builds what is sent, for contacts and sales                                                  | 6         |
| A change is lost between saving and sending                               | deferred triggers write the version in the transaction of the change; the row is the outbox                                          | 5, 8      |
| The reading of changes skips one that was still being saved               | positions are given by the reader, under the store's lock, only to rows already committed                                            | 14        |
| Somebody without the key reads contacts                                   | bearer key of 16+ characters, compared in constant time, before anything is read; the tenant comes from the address                  | 16        |
| An old sale enters by the reading of changes                              | it lists only rows of `deal_sales`, which stage 2 never makes for a deal won before sending                                          | 13        |
| Receiving an order makes messages go back and forth                       | an order only starts the contact's row, once; a repeated or newer order writes no version                                            | 7         |
| A CRM change fails or waits long because of the store                     | triggers run at the commit, make no request and lock only rows of the outbox (Shape)                                                 | 8         |
| A name, phone, e-mail or key goes to a log, event or audit row            | logs carry the store id, codes and counts                                                                                            | 18        |

## External behavior

The contract is the owner's (`/mnt/project-files/store-integration/prompt-romantize.md` over `contrato-original.md`),
accepted in writing by the store's team (`resposta-da-loja.md`). Nothing in it changes. All of it is verified against
the simulated store; never against a real one.

| Behaviour                                                                                                               | Known by                       |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `contact.changed` `{id, version, name, whatsapp, email}` and `contact.deleted` `{id, version}` to `{base}/events`       | the owner's contract           |
| the answer is 200 `{ "applied": boolean }`; an equal or lower version changes nothing                                   | the owner's contract           |
| `name`, `whatsapp`, `email` may be `null`; a phone from outside Brazil is kept empty there, without error               | the store's written answers    |
| after a merge the messages may arrive in any order, and a sale may name a contact not known yet                         | the owner's contract, accepted |
| the store reads `GET {install}/api/stores/{id}/changes?after=X` every 10 minutes with `Authorization: Bearer <key>`     | the owner's contract           |
| it keeps `next` and gives it back in `after`; without `after` the reading starts from the beginning                     | the owner's contract           |
| at most 100 entries, one for each record, in its present state, oldest change first; `next` advances when there are any | the owner's contract           |

## Shape

It reuses the outbox, waits and sweep of stage 2, the public scope of stage 3 and the page of the store. Rules are in
the migration's functions and in `packages/db`, both under tests.

- Migration `0058`: table `store_contacts`; `deal_sales` and `store_contacts` gain `changed_at` and `feed_position`;
  `stores` gains `feed_position` (the last given) and `feed_read_at`; a wait of its own for contacts
  (`contacts_hold_*`); functions `store_contact_view`, `track_store_contact`; rows for the contacts who already bought; triggers on `contacts`, `deals`, `deal_items`,
  `store_orders`; one `BEFORE` trigger on both outbox tables that clears the position and dates the change whenever
  `version` changes; `stores_to_send()` also sees contacts due.
- `packages/db/src/store-contacts.ts`: claim, settle, counts; `store-feed.ts`: key check, positions, the page of changes.
  What fails and waits is shared with `deal-sales.ts`.
- `packages/store`: `sendContactEvent`; the simulated store keeps contacts and reads the changes.
- `apps/worker/src/store-send.ts`: after the sales of a store, its contacts.
- `apps/api/src/feed-routes.ts`; `apps/web`: the proxy passes `Authorization` on that path only; a card on the store page.

Locks. A trigger locks only its rows of `deal_sales` and `store_contacts`, never the store: `store_contacts` has no key to
`stores`. The sweep and the reader wait for no row: they skip what is locked, and give a contact's data only if nobody is
changing it at that moment (`FOR SHARE SKIP LOCKED`), so a change that did not see the row yet is always in what is sent.
Changing the e-mail field takes the store, then the contacts lock of the company, as orders do.

```mermaid
sequenceDiagram
  participant P as Panel, WhatsApp, bot, order
  participant D as Postgres
  participant K as worker
  participant S as Store
  P->>D: change a contact who bought
  D->>D: at the commit: version + 1, position cleared
  K->>D: claim (after the sales)
  K->>S: contact.changed (signed)
  S-->>K: 200 applied
  S->>D: GET /changes?after=X (through the panel and the api)
  D->>D: give positions to committed rows, then read a page
  D-->>S: changes, next
```

## Entities

`store_contacts`, one row for each contact the store was told about, kept when the contact is gone: `contact_id` (key, no
FK), agency, company, store, `version`, `shape` (hash of what the store sees), `deleted`, and the queue columns of
`deal_sales` (`settled_version`, `message_id`, `attempts`, `next_at`, `failing_since`, `tried_at`, `code`, `field`,
`started_at`), `changed_at`, `feed_position`. It holds no name, phone or e-mail.

## Surface

| Route                     | Who                   | Answers                                                                                                         |
| ------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /stores/:id/changes` | the store, bearer key | 200 `{ changes, next }`; 400 `invalid_after`; 401 `no_key`, `bad_key`; 404; 429 `rate_limited`; 503 `store_off` |
| `GET /stores`             | company admin, master | new: `contacts` `{ told, waiting, givenUp, refused, refusedContacts }`, `feed` `{ readAt }`                     |
| `POST /stores/:id/retry`  | same                  | contacts that wait or were given up are tried too                                                               |

## Doors

1. Migration `0058`, additive. The worker of the version before ignores the new table.
2. `GET /api/stores/{id}/changes`, its answers and the meaning of `after` are contract. `next` is a number written as
   text; the store must not read it.
3. The web proxy passes `Authorization` on that path only.
4. `store_contacts` outlives its contact: a deletion is told as id and version.
5. The switch "send won deals" now also sends who bought. A store already sending when this arrives tells them at once.

## Criteria

### S1 - Who bought is told, and kept current

1. A contact is told to the store when it has a won deal with a product of the company's store, or an order of the
   store linked to it (by the store, by matching, or by a person). A won deal without products does not count.
   Whether it fits is looked at again when its data first leaves: a deal won and lost, or an order moved to another contact,
   while nothing had left, tells nobody.
2. No other contact is ever told: not one with open or lost deals, only conversations, or imported.
3. Nothing leaves while the store or sending is off. Turning sending on tells every contact that fits by then, once (the
   first batch), also who bought while it was off; old sales are not sent with it. Changes made while it was off catch up.
4. Only purchases in the store of the present origin count: products priced, and orders received, since
   `site_since`. Rows of the store before are neither sent nor listed.
5. Once told, a contact stays current: each change of its name, phone or e-mail, whoever makes it (panel, import,
   WhatsApp, bot, AI, a merge, a script), makes one new version in the same transaction, also after its deal is lost.
   A tag, photo, owner, note or another field makes none. Choosing another e-mail field on the store page makes a
   version of each contact whose e-mail changes with it.
6. What goes is the id, the version, the name a customer may see (`customerName`), the phone with the ninth digit of a
   Brazilian mobile, and the e-mail of the chosen field; each of the three may be `null`. A sale's `contact` is built by
   the same function.
7. An order makes at most one message about its contact: when that contact was not told yet. A newer version of the
   order, or a repeat, makes none.
8. Two changes at once, also a deal being won while the contact is renamed, end with the newest data told. A change that
   is rolled back makes nothing.

### S2 - Merged and deleted

9. A merge, also while sending is off, tells `contact.changed` of the contact that stays when either was known to the store or
   has a purchase, `contact.deleted` of the one that went if the store may know it, and the sales that moved, by the rules of stage 2.
10. Deleting a contact the store may know tells `contact.deleted` with a greater version. One never sent is not told.

10a. A contact whose data left inside a `sale.won`, by message or by the reading of changes, is one the store may know,
also when its own message never left.

### S3 - It arrives

11. The sweep sends contacts of a store after its sales, one at a time, at most 20 and for at most 10 s a sweep, and looks for
    a new sale before each one, so a first batch never holds a purchase link. Same signature, message id, waits, 3 days, "Try
    again", 400 and 413 of stage 2. A 429, or two failures in a row, of contacts makes only the contacts wait; a 401, a 403 or a
    bad `/info` is the whole store's. One bad contact holds nobody.
12. The store page has a card "Contacts" with how many contacts the store has, how many wait (or will go when
    sending is turned on), stopped or were refused, with links to up to 5 of the refused ones; the texts of the switch, of turning
    it off and of the history say that it is about sales and contacts.

### S4 - The store reads what changed

13. `GET /stores/:id/changes` gives contacts and sales together, in their present state and in the very form of their
    messages: `contact.changed`, `contact.deleted`, `sale.won`, `sale.lost`, with `timestamp` of the change. One entry for each record, oldest
    change first, 100 at most. A sale lost or a contact deleted before anything of it left is not listed, nor is a contact that no longer fits and never
    left. A deal won before sending is on never enters, though its contact does.
14. `next` advances whenever there are changes, and only up to where everything is saved: with one transaction open and a
    later one committed, the reading gives the later and, once the first commits, the first. Nobody waits for the open one.
15. Nothing new: `changes: []` and the same point, which is always a text that can be given back, also on a first reading
    with nothing to give or with sending off. Without `after`: from the beginning. A point a little ahead of ours is a
    database restored from a backup: every record is listed again above it, contacts with a version raised by 100000, so the
    store takes them (a sale heals by its answer, as in stage 2). A point that is not ours: 400. A record changed while the store pages comes again,
    later, never lost. Two readings at once give each a right page.
16. It wants `Authorization: Bearer <our read key>`, compared in constant time: without a saved key, or with another, 401 and
    nothing is read. An unknown address or a suspended company: 404. 60 readings a minute for each store.
17. A store that is off answers 503. With sending off: 200, `changes: []` and the same point, so nothing leaves and nothing is
    skipped later.
18. What is listed counts as known by the store: a later loss or deletion is told. It does not settle the message, which still
    goes, so a sale gets its link. The page keeps when it was last read.
    Logs carry the store id and a code. The answer is never cached.
19. The card shows the address to give the store, with "Copy", when it was last read, and that our read key is missing if it is.

### S5 - Contract and simulated store

20. The simulated store keeps contacts by version, refuses a wrong one, reads the changes by itself from its last point, and
    recovers a message that never arrived. `pnpm store:sim` prints our read key and reads the changes every 30 s.
21. The contract document gains both messages and the reading of changes, naming no real store.

## Not in this stage

| What                                                         | Why                                         |
| ------------------------------------------------------------ | ------------------------------------------- |
| the page of 30 days of events, the daily check of the orders | stage 5                                     |
| a button to send one contact again                           | a correction makes a new version            |
| telling the store to forget somebody whose deal was lost     | the contract has only deletion; asked below |
| the country code of the buyer's WhatsApp in the contract     | open with the owner                         |

## Side effects

| Item             | Applies? | Where                                                                                 |
| ---------------- | -------- | ------------------------------------------------------------------------------------- |
| Audit sentence   | yes      | wording only: `store.sending_on`, `store.sending_off`                                 |
| Tenant isolation | yes      | `store_contacts`                                                                      |
| Access           | yes      | Surface, two companies                                                                |
| Error texts      | no       | the new codes are for the store, not the panel                                        |
| Queue or job     | yes      | `store-send` also sends contacts: architecture                                        |
| Realtime         | yes      | kind `deal` without id after a turn with contacts; the store page listens to it       |
| Env var          | no       |                                                                                       |
| Migration        | yes      | additive                                                                              |
| Merge            | yes      | 9: by triggers; `contact-merge.ts` unchanged                                          |
| Screen, copy     | yes      | both sizes, both languages, e2e                                                       |
| Dependency       | no       |                                                                                       |
| WhatsApp         | no       |                                                                                       |
| Contact data     | yes      | leaves for the company's store. Stored here: ids and versions only. Noted for erasure |
| Logs             | yes      | 18                                                                                    |
| Decisions, docs  | yes      | AD-092; store contract, user guide, architecture, STATE, AGENTS                       |

## Assumptions

None left open.

## Answers

Renato, comments of 2026-12-22 on the discovery document, "Approved" on each of its nine decisions. For this stage: 1
(only who has a won deal or an order in the store), 2 (a buyer nobody knew becomes a contact, which is then told), 5 (old
contacts of decision 1 yes; old sales never, not even in the reading of changes), 8 (the e-mail is a chosen field).

By the product-owner proxy, 2026-12-22: Q1 a won deal counts only with a product of the store - yes, as decision 3 defines it;
its price, told to Renato at delivery: deals won before stage 1 have no products, so their contacts are not in the first batch
without an order. Q2 one switch for sales and contacts - yes. Q3 a contact whose deal is later lost stays current - yes, if
its data already left. Q4 the text of the switch, no dialog - yes. Q5 a store already sending tells who bought at once - yes.
For Renato, not blocking: the contract has no way to ask the store to forget somebody other than deleting the contact here.
