# 80-store-link-sent

The store learns when the purchase link of a sale left by WhatsApp from here. Phase 4, the last, of the contract Renato closed on
2026-12-22 19:41 UTC; at 20:45 UTC Renato said the store already uses the `renewedAt` rule, which this waited for. It follows
79-store-sales (AD-099) and 70-store-sale-link (AD-089).

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, 2026-12-22, with all findings taken

**Break the plan:** 2026-12-22, the same agent, 8 findings, all taken.

- `saleId` of a store message is free text: only a UUID is written, and the trigger checks it before the cast (1); a quiet version the store
  refused is no longer quiet (2); status, "check now" and the store read use the same `answered` (3); the page names only a send that did not
  fail, and one of the store only when it left (4); a message written for the store of another address is ignored (7).
- Known (5): a link copied from the page and pasted, also in our own composer, is not counted; `link_hash` could recognize it later.
- Known (6): links sent before this version stay `null`. One sent while the deploy replaces the worker is recorded here, but the store hears its
  time only with the next version of the sale.

**Settled mid-build:** a minute of tolerance between the clocks of the message and of the sale.

**Side effects check:** walked: outbox, feed, merge (messages keep the sale), edits, deletions and reactions (keep the payload), deleted deals. No gap.

**Docs check:** `store-contract.md` (`linkSentAt`), `user-guide.md` (send of the link), `decisions.md`, STATE.

**Review:** `review.md`, four findings, none high, all settled.

## Problem

In the store's panel nobody can tell whether the customer already has the link, so it is sent twice or never. When this ships, every
`sale.won`, the reading of changes and the answer to a request carry `linkSentAt`: when the link last left by WhatsApp from here, by our
"Send on WhatsApp" or by a message of the store with `purpose: "sale_link"`; else `null`.

## Must never

| Must never                                             | Mechanism                                                                                         | Criterion |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | --------- |
| The store hears "sent" of a message that did not leave | written when the status of the message becomes sent, never at the click                           | 1         |
| A send renews an expired link or hides a renewal       | `renewed_at` is not touched, and goes in the same whole sale                                      | 2         |
| A send makes a click in the store `sale_changed`       | `changed_version` is not touched                                                                  | 2         |
| The link disappears from the deal page after a send    | `quiet_version`: a version that only recorded a send over an answered one keeps the answer usable | 3         |
| A message names the sale of another company            | the trigger looks for the sale by id and company of the message                                   | 1         |
| The link or the text reaches a log or the store's log  | only a time is added                                                                              | 4         |

## Shape

- Both kinds of message carry the sale in their payload: `payload.sale`, the deal's id. `sendSaleLink` writes it, and `requestMessage`
  when `purpose` is `sale_link` and there is a `saleId`.
- Migration 0065: `deal_sales.link_sent_at`, `deal_sales.quiet_version` (nullable, additive); trigger `messages_sale_link_sent` after update of `status` on
  `messages`, when the payload has `sale`: from pending or failed to sent, delivered or read. It updates the won sale of the same company:
  `link_sent_at = clock_timestamp()`, version + 1, new message id, due now. `track_deal_sale` clears both when a sale starts over in
  another store.
- `quiet_version` is the new version when the one before was answered without a refusal, or was itself quiet; any other
  change makes a greater version, so nobody has to clear it.
- `saleEvent` adds `linkSentAt`; `usable` and `expired` take a quiet version as answered; the page keeps saying what the store said
  while a quiet version is on its way.
- `packages/store`: `SaleWon.linkSentAt`; the simulated store keeps it.

## Criteria

1. When a message with the sale's link becomes sent, `linkSentAt` is that time, in one new version. Queued, failed or sent-then-delivered
   changes nothing; one that failed and is sent again counts. A later send moves the time. A sale that is lost, unknown or
   of another company changes nothing, and the message leaves anyway.
2. A send grows the version, and changes neither `renewedAt`, nor `changed_version`, nor the deal. Renew and send before the first notice
   leaves: the sale that goes has the new `renewedAt` and `linkSentAt`.
3. While the store has not answered the version of a send, the deal page keeps the link, "Send on WhatsApp", "Renew link" of an expired one, and the
   words it had. If the store fails, it says so as for any sale.
4. `linkSentAt` is in every `sale.won`, in the reading of changes and in the answer to `sale.requested`, `null` when it never left.
5. The deal page says who sent the link last, also when it was the store: "Sent by the store, by Bia".

## Slices

One: migration, rules, contract, simulated store, page, docs.

## Side effects

Outbox and feed (one more version), the store's panel (`saleVersion` of an open screen stays good), merge of contacts (messages move, the sale id
stays), deleted deals (nothing to update), statuses heard from the phone or from history (no payload `sale`).

## Out of scope

The link copied and pasted by hand, here or on the phone (see Known). The time the
customer read it.
