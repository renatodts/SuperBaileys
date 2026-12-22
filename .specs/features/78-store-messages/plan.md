# The store's team sends a WhatsApp message from the store's panel

Phase 2 of four of what the store's panel asks. The contract was closed by the owner and the store on 2026-12-22 (the owner's
message of 19:41 UTC) and is built as agreed.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, 2026-12-22, with
findings 1 to 6 of the break the plan taken

**Break the plan:** 2026-12-22, a fresh agent, 14 findings.

- Taken: the test list checks the number that really receives, and a contact known only by its hidden id is refused (1); one
  deadline from arrival for locks, lookup and wait (3); nothing after the commit can turn the 200 into an error (4); the contact
  that holds the id WhatsApp gave is the one used, and a unique violation is `busy` (6); our own message id (7); results go also
  with the sending of sales off, and the switch asks for the secret (8); results only of messages asked after the switch, and the
  version told in the answer is settled by its number (9); expiry changes only `messages`, with 2 minutes of grace (10); a store's
  message does not make a waiting conversation be given to somebody (11); the trigger fires only on a change of status of these
  messages (13); a 422 is `refused` in the events, with its own type (14).
- In part (2): the contract keeps the _link_ from the models, not the text, which the agent needs to know what was already said.
  Every address with something after its host is hidden, also `shop.com?c=x`, in the message and wherever it is quoted.
- To the contract page (5, 12): a 200 without `status` is not an acceptance; `send_error` and `unknown` ask the person to look at
  the conversation before clicking again.

**Settled mid-build:** a contact that WhatsApp already knows by an id does not get the number of the request; a `logged_out` is told as `whatsapp_disconnected`; all the locks of a request share one deadline.

**Side effects check:** walked. Gaps fixed: the queues took a store's message for an answer on the phone; the AI could read its links; the lists of tables and of store fields in the tests.

**Docs check:** `store-contract.md` (new section, test stores, simulated store), `user-guide.md` (new section), `decisions.md`, STATE, the AGENTS of db, store, worker and e2e.

**Review:** `review.md`, eight findings, none critical or high, all settled.

## Problem

The store's team has to leave its panel to send a customer a purchase link, a reminder or a tracking code, and what they send
from their own phone is nowhere in the conversation. When this ships, a click in the store's panel sends the message from the
company's number, it shows in the conversation as sent by the store, and the store learns whether it went.

## Must never

| Must never                                               | Mechanism                                                                                                       | Criterion |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| One click sends two messages                             | `store_messages` is unique by store and `requestId`, written with the message; the queue drops the same id      | 2         |
| A message goes long after the click, or by itself        | deadline of 10 minutes from the body's `timestamp`, kept by the send job; nothing is queued while disconnected  | 4, 5      |
| A test store writes to a real customer                   | with `STORE_MODE=test` only numbers of the list on the store page, checked again in the transaction that writes | 6         |
| The text or a link of it is in a log, an event or the AI | logs and events have ids and codes; links of these messages are hidden from the models by hash                  | 9         |
| The conversation changes owner, status or bot            | the message is written without the inbox's `setOwner`; a new conversation begins resolved                       | 3         |
| Something is done and the store is told that it was not  | every 4xx and 503 comes before the transaction that writes; after it the answer is 200                          | 1         |
| The store gets results it does not accept yet            | switch on the store page, off by default                                                                        | 8         |
| A stranger makes us write to somebody                    | the same signature as the orders, checked before anything is read                                               | 1         |
| One company sees or uses another's number or contact     | forced RLS; the default number is of the company by a foreign key                                               | 7         |

## Shape

- Migration: table `store_messages` (forced RLS); `stores.default_number_id`, `test_numbers`, `tell_messages_since`; a trigger on
  `messages.status` that writes the result and its version; `stores_to_send` and `expire_store_messages()`.
- `packages/store`: `readRequest` (the envelope and each request, soft where the contract is), `sendMessageEvent`; the
  simulated store asks for messages and takes `message.changed`.
- `packages/db/src/store-people.ts`: finding, making and completing the contact of a request, taken out of `store-orders.ts`.
  `store-messages.ts`: plan, write, state, outbox. The page's rules in `stores.ts`.
- `apps/api/src/store-requests.ts`: the three requests of the receiver, only messages in this phase.
- `apps/worker/src/store-send.ts`: results after the sales, before the contacts.
- `apps/web`: card "Messages from the store" on Sales > Store; the mark in the conversation; events.

```mermaid
sequenceDiagram
  participant L as Store
  participant A as api
  participant D as Postgres
  participant G as gateway
  L->>A: message.requested, signed
  A->>D: known requestId? else contact, number, test list
  opt contact without a WhatsApp id
    A->>G: is this phone on WhatsApp? (7 s at most)
  end
  A->>D: contact, conversation, message, store_messages
  A->>G: send, valid until the click + 10 min
  A->>D: result? every 250 ms, up to 10 s from the start
  A->>L: 200 sent, failed or queued, conversationUrl
  G-->>D: later: sent or failed, a new version
  D-->>L: message.changed, by the sweep (when the switch is on)
```

`store_messages`: id, tenant, `store_id`, `request_id`, `chat_message_id` (no key: the row outlives the message), `purpose`,
`sale_id`, `order_number`, `requested_by`, `requested_by_id`, `link_hashes`, `status`, `error`, `expires_at`, and the columns
of an outbox. The inbox message has author `system` and `payload.store = { by }`, so the version before this one shows it
without the mark.

Locks: store (shared), contacts of the company, conversation, as the orders do. The wait for the gateway holds nothing.

## Answers

200 `{ status: sent | queued | failed, error?, conversationUrl }`. 422 `{ error, message, field? }`: `invalid`, `no_whatsapp`,
`not_on_whatsapp`, `lookup_limit`, `test_number_only`, `expired`. 503: `store_off`, `store_changed`, `busy`,
`whatsapp_disconnected` (also with no default number chosen), `lookup_failed`. 401, 404, 413, 429 as today. `message` is in
Portuguese, the language of who reads it in the store.

| Reason kept by the gateway                         | `error`                 |
| -------------------------------------------------- | ----------------------- |
| `expired`                                          | `expired`               |
| `logged_out`                                       | `whatsapp_disconnected` |
| `send_error`, `invalid_recipient`, `unsupported_…` | `send_error`            |
| `send_interrupted`, `unknown`                      | `unknown`               |
| anything else                                      | `other`                 |

## Criteria

### S1 - The message goes

1. A signed `message.requested` writes the text exactly as it came, 1 to 4096 characters, without a signature, and answers within
   15 s. A wrong field is 422 `invalid` with its place. An unknown field is ignored. After any other answer than 200 nothing of it
   is stored, and the same `requestId` may be asked again.
2. The same `requestId` twice, or two at once, is one message; the repeat answers its state now, also after the deadline. A repeat
   of one still waiting inside the deadline puts it in the queue again, which drops it if it is there.
3. The contact is the one of `contact.id`, also joined to another, else the one with that WhatsApp with or without the ninth digit,
   else a new one, source `store`. When the id and the number disagree, our contact's number wins. An empty name is filled, and the number
   of a contact that has neither one nor an id of WhatsApp; nothing is replaced. It goes by the number of the contact's latest conversation; without one, by the default number
   of the store page, in a new conversation that begins resolved. Owner, status, unread count and bot stay.
4. That number not connected is 503 `whatsapp_disconnected`; nothing is stored, and no other number is used. One that disconnects
   after it was accepted keeps the message until the deadline, then it fails with `expired`.
5. More than 10 minutes after the `timestamp` of the body a new `requestId` is 422 `expired`. A time ahead of ours counts as now.
6. In an install with `STORE_MODE=test` the number must be in the list of the store page, with or without the ninth digit, else 422
   `test_number_only`, before WhatsApp is asked. An empty list refuses everybody. The number checked is the
   one that receives, so a contact known only by its hidden id is refused too. In production there is no list.
7. An admin chooses the default number among the company's, and writes the list, on the store page. Both are audited without the
   numbers of the list.
8. A result that comes after the answer, or changes, is sent as `message.changed`, signed and tried again like the sales, when the
   switch **Tell the store what happened to each message** is on; it begins off, needs the secret of what we send, and says nothing of messages asked before it. `sent` after `failed` is told; `failed` never
   replaces `sent`. It is not in the reading of changes.
9. The conversation shows the message with "Sent by the store, by Bia". Links in it reach no model. The events page lists the
   request and its result with ids and codes. Who asked, by name and id, the sale, the order and the purpose stay with it.

## Slices

S1 contract and rules (1-7, 9). S2 results to the store (8). S3 page, mark and events (7-9).

## Out of scope

Sales (phase 3), `linkSentAt` (phase 4), media, retrying a failed message by itself, a count of messages for each store besides
the 300 calls a minute.
