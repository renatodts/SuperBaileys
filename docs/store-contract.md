# Store contract

What an online store answers so that a workspace can connect it to SuperBaileys, version `1`.

| Section                                                     | What                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------- |
| [How it works](#how-it-works)                               | who calls whom, and the keys                            |
| [GET /info](#get-info)                                      | the store, its limits, whether it is a test             |
| [Currency](#currency)                                       | which ones, and what happens when it changes            |
| [GET /products](#get-products)                              | what can be sold now, and for how much                  |
| [POST /events](#post-events)                                | a sale is won, changes or is lost                       |
| [Contacts](#contacts)                                       | who bought, and each change of their data               |
| [The sale](#the-sale)                                       | its state, its link and its problems                    |
| [GET /sales/{id}](#get-salesid)                             | the same sale, asked at any moment                      |
| [Orders](#orders)                                           | what the store tells about its orders                   |
| [Messages the store asks for](#messages-the-store-asks-for) | a WhatsApp message sent by a click in the store's panel |
| [Sales the store asks for](#sales-the-store-asks-for)       | a sale made, changed or given up in the store's panel   |
| [GET /orders](#get-orders)                                  | the orders again, for the daily check                   |
| [GET /team](#get-team)                                      | who works in the store, to say whose a sale is          |
| [Reading what changed](#reading-what-changed)               | what the store asks to catch up                         |
| [Trying again](#trying-again)                               | what is repeated, when, and what is not                 |
| [Errors](#errors)                                           | what the panel says for each answer                     |
| [Test stores](#test-stores)                                 | which install talks to which store                      |
| [Simulated store](#simulated-store)                         | develop without a real store                            |
| [Changing it](#changing-it)                                 | who decides                                             |

## How it works

Any store can be connected: a store with its own developers answers these routes, and a closed
platform needs a small translator in front of it that does. SuperBaileys has no code for any store
in particular. The store owns products, prices, stock, limits and orders; SuperBaileys owns contacts
and deals, and tells the store which deals were won.

An admin types the store's base address in **Settings → Sales → Store**, for example
`https://store.example/api/integration`; the routes below come after it. SuperBaileys reads with
`GET`, `Accept: application/json` and `Authorization: Bearer <the store API key>`, and sends signed
messages with `POST`, only over `https`. It follows no redirect, waits 15 seconds and reads at most 2 MB.

Reading needs only the store API key, also the daily check of the [orders](#get-orders). Won deals and the contacts who bought are sent while the store is on,
which needs the outgoing webhook secret, unless an admin turned off **Send sales and contacts to the store**. [Orders](#orders) arrive while the store is on, which needs the
incoming webhook secret. The store [reads what changed](#reading-what-changed) with this platform's API key, saved on
the same page. The two signing
secrets are written `whsec_` and the base64 of 24 to 64 random bytes, as in
[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md);
the two API keys have 16 to 500 characters without spaces. All four are different.

Every amount is a whole number of hundredths of the store's [currency](#currency), named `...Cents`. Unknown fields are ignored, so a store may add its own; a
missing or wrong field makes the whole answer invalid.

## GET /info

```json
{
  "contract": "1",
  "name": "Example Store",
  "test": true,
  "currency": "BRL",
  "limits": {
    "maxItems": 20,
    "maxQuantity": 10,
    "maxDiscountPercent": 50,
    "linkDays": 30
  }
}
```

- `contract` is `1`; anything else is refused.
- `currency` is the ISO 4217 code of what the store sells in, the same as the platform's: see [Currency](#currency).
- `test` is `true` where nothing is charged or sent.
- `limits` are the ones the store applies: different products and units of each in a sale, the largest
  discount and how long a purchase link lasts. SuperBaileys uses them to warn first; the store still
  checks everything.

## Currency

A store sells in one currency, and says it in `GET /info`: `BRL`, `USD`, `EUR`, `GBP`, `CAD`, `AUD`, `CHF`, `MXN`, `ARS`, `COP`, `PEN` or `UYU`.
It has to be the one chosen for the platform in **Settings → Platform → Installation**, which cannot change while a store is on. Nobody converts.

- With another currency the store cannot be turned on. One that is on is neither read nor sent anything until both are the same, and the
  admin sees why.
- An amount is always in hundredths. A currency without cents or with three decimals, such as `JPY` or `KWD`, is not accepted: this
  rule has to be reviewed first.
- An [order](#orders) may say its own `currency`, the one it was bought in, which never changes. A store that ever changes its
  currency has to send it.
- To change the currency of both, turn the store off here, change the two and turn it on. The sales made before are not sent any more, not
  even that one was lost, so end in the store the links that nobody should pay. A deal with products needs the new prices before it is won, and
  its discount and shipping again.
  Contacts and people stay.

## GET /products

```json
{
  "products": [
    {
      "variantId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10",
      "name": "T-shirt",
      "variant": "M",
      "priceCents": 6500,
      "status": "open",
      "available": 12,
      "description": "100% cotton, straight cut.",
      "imageUrl": "https://store.example.com/photos/t-shirt-m.jpg",
      "productUrl": "https://store.example.com/p/t-shirt?size=m"
    }
  ]
}
```

- `variantId` identifies what is sold, never changes and is not repeated in the list.
- `variant` tells products of the same name apart; it may be empty.
- `status` is `open`, `sold_out` or `off` (not for sale now).
- `available` is the number of units, or `null` when the store does not count them.
- `description`, `imageUrl` and `productUrl` are public and optional: missing, `null` or wrong, the product is still sold. AI agents give them to customers.
  - `description` is plain text, 1,000 characters at most.
  - `imageUrl` is a photo of this variant, or of the product, that opens without signing in, also inside the pages of another address: the panel shows it beside the product's name, and AI agents send it to customers as an image. For that it has to be a JPEG, PNG or still WebP of at most 10 MB and 50 megapixels, at the address itself, not behind a redirect.
  - `productUrl` is the public page, open on this variant if the page can. It is used exactly as it comes.
  - An address that is not `https` is ignored.

The panel reads both routes when somebody picks products and again when they save, so a price is
never older than the save. For the photos of deals and orders it reads them again, while somebody looks, 10 minutes after a good answer or 1 minute after a failure. An AI agent reads both once in an answer that needs a product, at most 60 times a minute
for each workspace ([AI agents](user-guide.md#bots-and-ai-agents)).

## POST /events

One message for each version of a sale or of a [contact](#contacts), signed as
[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
with the outgoing webhook secret: `webhook-id`, `webhook-timestamp` (seconds) and
`webhook-signature: v1,<base64 of HMAC-SHA256 over "{id}.{timestamp}.{body}">`. The key is the base64 after
`whsec_`, decoded, and the store refuses with 401 a signature that is wrong or older than 5 minutes.

```json
{
  "type": "sale.won",
  "timestamp": "2026-12-22T12:00:00.000Z",
  "data": {
    "id": "5b8f3c52-6a1e-4a55-8f1b-0b6f2f3c9f11",
    "version": 3,
    "contact": {
      "id": "f2b1…",
      "name": "Ana Souza",
      "whatsapp": "5548999990000",
      "email": null,
      "conversationUrl": "https://panel.example/c/f2b1…"
    },
    "items": [{ "variantId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10", "quantity": 2 }],
    "discountCents": 1000,
    "shippingCents": 1500,
    "received": false,
    "renewedAt": null,
    "linkSentAt": null
  }
}
```

- `sale.won` is sent when a deal with products is won, and again at each change of its contact, products,
  discount, shipping or money received. `sale.lost` carries only `id` and `version`: the deal was reopened,
  lost, deleted or left without products. It may be won again later.
- `version` grows with each change and may skip numbers. A version equal to or below the one the store has
  changes nothing and answers 200 with `"applied": false`.
- `name`, `whatsapp` and `email` may be `null`; `contact.id` may be one the store never saw.
- `shippingCents` is left out when none was agreed: the customer chooses and pays it. `0` is free.
- With `received: true` comes `receivedCents`, which must be the products - discount + agreed shipping.
- The message never carries a price: the store charges its own.
- `renewedAt` is when somebody last asked for a new link, here or in the store's panel, or `null`. It stays in the versions after
  that. A contact that was corrected or joined to another does not change it.
- `linkSentAt` is when the link last left by WhatsApp from here, by "Send on WhatsApp" or by a [message of the store](#messages-the-store-asks-for)
  with `purpose: "sale_link"` and the `saleId`, or `null`. It is written when the message leaves, not at the click. A link that somebody copied and pasted
  is not counted. A version that changes only `linkSentAt` keeps link, prices and term, and is never `pending`.
- `requestId` is the last [request of the store](#sales-the-store-asks-for) applied to the sale. A sale that began here has none.

The **commercial fields** are `items` (in any order), `discountCents`, `shippingCents`, `received` and
`receivedCents`. What the store does with a new version depends on what changed since the last one it
accepted:

| What changed                                   | What the store does                                    |
| ---------------------------------------------- | ------------------------------------------------------ |
| only `contact`                                 | keeps prices, link and its term; checks no limit again |
| nothing, and the link still works              | answers with the same link                             |
| nothing, another `renewedAt`, the link expired | renews the link and the prices                         |
| nothing, same `renewedAt`, the link expired    | keeps everything: the link stays expired               |
| a commercial field, before it is paid          | renews the link and the prices                         |
| a commercial field, after it is paid           | keeps the order and reports `changed_after_order`      |

While `received` is `true`, each product that was in the last accepted version keeps the price it had there,
also when its quantity changes or the link expired.

The answer is 200 with `applied` and the sale:

```json
{
  "applied": true,
  "sale": {
    "id": "5b8f3c52-6a1e-4a55-8f1b-0b6f2f3c9f11",
    "version": 3,
    "state": "waiting",
    "pending": false,
    "link": "https://store.example/venda/…#…",
    "order": null,
    "received": false,
    "itemsCents": 13000,
    "discountCents": 1000,
    "problem": null
  }
}
```

A `sale.lost` of a sale the store never saw may answer without `sale`.

## Contacts

The store also hears of who bought from it: a contact with a won deal of its products, or with one of its orders. It
gets the contact once, and again whenever its name, phone or e-mail changes. Messages go to the same `POST /events`, signed the
same way:

```json
{
  "type": "contact.changed",
  "timestamp": "2026-12-22T12:00:00.000Z",
  "data": {
    "id": "f2b1…",
    "version": 2,
    "name": "Ana Souza",
    "whatsapp": "5548999990000",
    "email": "ana@example.com",
    "conversationUrl": "https://panel.example/c/f2b1…"
  }
}
```

- `conversationUrl` opens the contact's latest conversation in the panel, for whoever signs in and may see it. It starts with
  `https://` and has the domain at which the store calls us with [orders](#orders). It is `null` while the contact has no
  conversation, and until the first call of the store: from then on the contacts with one are told again. The first conversation
  makes a new `contact.changed`, and no version of a sale. The address stays the same with later conversations, and still opens
  after the contact is joined to another one.
- `name`, `whatsapp` and `email` may be `null`. The data here is the whole contact, and replaces what the store has.
- `contact.deleted` carries only `id` and `version`: the contact was deleted, or joined to another one. After joining, the one that
  stays is told with its own `contact.changed`, and its sales with it as contact; they may arrive in any order.
- `version` works as in a sale: equal or lower changes nothing.

The answer is 200 with `{ "applied": true }`, or `false` when nothing changed.

## The sale

| `state`    | Means                                   |
| ---------- | --------------------------------------- |
| `waiting`  | the customer has not bought yet         |
| `paying`   | there is an order waiting for a payment |
| `ordered`  | it is paid; `order` has the number      |
| `canceled` | the sale was lost                       |

| `problem`             | Means                                                           |
| --------------------- | --------------------------------------------------------------- |
| `sold_out`            | a product ran out                                               |
| `not_for_sale`        | a product is not sold any more, or the store is paused          |
| `link_expired`        | the days of the link passed                                     |
| `changed_after_order` | the sale changed or was lost after it was paid; the order stays |
| `refund_due`          | the sale was lost with the money received                       |

- `pending: true` says that the customer is paying the version before: the store applies the new one by
  itself if they do not finish. Nothing is sent again.
- A sale has one `link` for its whole life. A renewal, or winning it again, makes the same address work.
- A state or problem not listed here is accepted and shown in general words.

The link is a key: whoever has it opens the purchase. SuperBaileys keeps it encrypted, shows it only to who
may see the deal, hides it from the AI models and never writes it in a log.

## GET /sales/{id}

The same object of `sale` above, as it is now, or 404 if the store never had it. The panel asks when somebody
opens a deal that was sent.

## Orders

The store tells every order it has, of a won deal or bought by anybody on its site, each time one changes. It
sends to the address shown in **Settings → Sales → Store**, `https://<panel>/api/stores/{id}/events`, signed as in
[POST /events](#post-events) but with the incoming webhook secret. `webhook-signature` may have several
signatures separated by spaces, and one that matches is enough; the clock may differ by 5 minutes at most.

```json
{
  "type": "order.changed",
  "timestamp": "2026-12-22T12:00:00.000Z",
  "data": {
    "number": 1042,
    "version": 4,
    "test": false,
    "saleId": "5b8f3c52-6a1e-4a55-8f1b-0b6f2f3c9f11",
    "contactId": "f2b1…",
    "status": "paid",
    "stage": "sent",
    "createdAt": "2026-12-20T15:00:00.000Z",
    "paidAt": "2026-12-20T15:04:00.000Z",
    "customer": {
      "name": "Ana Souza",
      "whatsapp": "5548999990000",
      "email": "ana@example.com"
    },
    "items": [
      {
        "variantId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10",
        "name": "T-shirt",
        "variant": "M",
        "quantity": 2,
        "priceCents": 6500
      }
    ],
    "currency": "BRL",
    "itemsCents": 13000,
    "discountCents": 1000,
    "shippingCents": 1500,
    "totalCents": 13500,
    "payment": "pix",
    "delivery": "carrier",
    "tracking": {
      "carrier": "Example Post",
      "code": "AB123",
      "url": "https://carrier.example/AB123"
    },
    "withdrawalAskedAt": null,
    "refund": null,
    "panelUrl": "https://store.example/admin/orders/1042"
  }
}
```

- `number` identifies the order in its store. `version` grows with each change and may skip numbers: only a greater
  one is applied, so repeated and late messages are harmless.
- `saleId` is the `id` of the sale it came from, and `contactId` the contact of SuperBaileys, or `null`.
- `status` is `awaiting_payment`, `paid`, `expired` or `canceled`. `stage` counts only while it is paid: `paid`,
  `preparing`, `sent`, `undelivered` or `delivered`.
- `customer.whatsapp` has only digits, with the country code 55: 13 digits for a mobile, 12 for a landline. When it is
  missing or invalid, it is `null`, and the order waits without a contact unless something else tells whose it is.
- `saleId` and `contactId` may be ones SuperBaileys does not know: the order is stored all the same.
- `currency` is optional: the three capital letters of the [currency](#currency) of its amounts and refund. Without it, an order that is new here is in
  the store's, and a later version keeps the one it had.
- `payment` is `pix`, `card` or `outside` (received outside the store); `delivery` is `carrier` or `pickup`.
- `withdrawalAskedAt` says that somebody gave up on a paid order: it shows as being canceled.
- `refund` is `{ "state": "waiting" | "done", "cents": 4250 }`, and may be a part of the total.
- `panelUrl` is where the store's own team opens the order. It and `tracking.url` are shown only with `https`.
- Never send a document number, an address of the customer or a key of the order.

Without `number`, `version`, `test`, `status` or `createdAt` it is no order and gets a 400. Any other field that is
missing, wrong or too long is kept empty or cut, and a word not listed here is shown in general words. A `type`
not listed here answers 200 and changes nothing.

| Answer                                      | Means                                                  | The store          |
| ------------------------------------------- | ------------------------------------------------------ | ------------------ |
| 200 `{ "applied": true }`                   | stored                                                 | is done            |
| 200 `{ "applied": false }`                  | this version, or a newer one, is already here          | is done            |
| 400 `{ "error": "invalid_order", "field" }` | not an order; `field` says where (`data.version`)      | tries again        |
| 400 `{ "error": "wrong_environment" }`      | a test order in production, or the other way around    | tries again        |
| 401 `no_secret`, `bad_signature`            | no secret saved, or the signature or the time is wrong | tries again        |
| 404                                         | there is no store at this address                      | tries again        |
| 413                                         | more than 64 KB                                        | does not repeat it |
| 429 `rate_limited`                          | more than 300 messages in a minute                     | tries again        |
| 503 `store_off`, `store_changed`, `busy`    | off, changed meanwhile, or busy with the contacts      | tries again        |
| 5xx, silence                                | it failed here                                         | tries again        |

The store tries again for 3 days, with the same `webhook-id` and a new timestamp and signature, also after a 400: the
answer is the same until the order is corrected. Only the `version` says whether an order is new, so a `webhook-id`
that was refused before may still be accepted.

## Messages the store asks for

Somebody of the store's team clicks, in the store's own panel, and a WhatsApp message leaves from the workspace's number. It
is asked at the same address as the [orders](#orders), signed the same way:

```json
{
  "type": "message.requested",
  "timestamp": "2026-12-22T12:00:00.000Z",
  "data": {
    "requestId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10",
    "contact": { "id": "f2b1…", "name": "Ana Souza", "whatsapp": "5548999990000" },
    "text": "Hi, Ana! Your order is ready to be picked up.",
    "purpose": "pickup",
    "saleId": null,
    "orderNumber": 1042,
    "requestedBy": "Bia",
    "requestedById": "user_81"
  }
}
```

- One click is one `requestId`, a UUID, and one message: asking again, also at the same time, answers what happened to it.
- `timestamp` is the time of the click, the same in every attempt; the signature has the time of the attempt.
- `text` has 1 to 4096 characters and goes exactly as it came, without a signature. It may have a purchase link: it is in no
  log and no event, and the link is hidden from the AI models.
- `purpose` is `sale_link`, `payment_reminder`, `pickup`, `tracking`, `undelivered` or `other`.
- The contact is found by `id`, then by `whatsapp`, with or without the ninth digit; else it is created. When the two disagree, it
  goes to the number of our contact. Nothing we already know is replaced.
- `requestedBy` is shown only to our team, in the conversation. `requestedById`, up to 100 characters, is the `id` of
  [the person](#get-team). `saleId` and `orderNumber` are kept for the record. The three may be left out; with `sale_link`, `saleId` is what sets `linkSentAt` of the sale.
- It goes by the number of the contact's latest conversation. Without one, by the number an admin chose in **Settings → Sales → Store**.
  If that number is disconnected nothing is sent, and no other is used.

The answer comes within 15 seconds:

```json
{ "status": "sent", "conversationUrl": "https://panel.example/c/f2b1…" }
```

| `status` | Means                                                                 |
| -------- | --------------------------------------------------------------------- |
| `sent`   | WhatsApp took it                                                      |
| `queued` | it is on its way; it leaves within 10 minutes of the click, or never  |
| `failed` | it did not go, and `error` says why; it is never sent again by itself |

| `error`                 | Means                                                                  |
| ----------------------- | ---------------------------------------------------------------------- |
| `expired`               | the 10 minutes passed before it could leave                            |
| `whatsapp_disconnected` | the number was disconnected                                            |
| `send_error`, `unknown` | it probably did not go: look at the conversation before clicking again |
| `other`                 | another reason                                                         |

Only a 200 with `status` binds the `requestId`. When no 200 came yet, any other answer means that nothing was done, and the same
one may be asked again. After silence, or a 200 that was lost, a 503 says only to ask again: the message may exist. A 422
is for whoever clicked: `{ "error", "message", "field" }`, with `message` in Portuguese and `field` when one is wrong.

| Answer                                   | Means                                                                |
| ---------------------------------------- | -------------------------------------------------------------------- |
| 422 `invalid`                            | `field` is missing or wrong                                          |
| 422 `no_whatsapp`, `not_on_whatsapp`     | there is no number, or WhatsApp does not have it                     |
| 422 `lookup_limit`                       | 50 new numbers were already looked up today                          |
| 422 `test_number_only`                   | a [test install](#test-stores) sends only to the numbers of its list |
| 422 `expired`                            | the click was more than 10 minutes ago                               |
| 503 `whatsapp_disconnected`              | the number that would send is disconnected, or none was chosen       |
| 503 `lookup_failed`                      | WhatsApp did not say whether the number exists                       |
| 503 `store_off`, `store_changed`, `busy` | as for the orders                                                    |
| 401, 404, 413, 429                       | as for the orders                                                    |

What happens after the answer is told to the store's `POST /events`, signed and tried again as a sale, once an admin turns on
**Tell the store what happened to each message**. That is done when the store says that it takes it:

```json
{
  "type": "message.changed",
  "timestamp": "2026-12-22T12:03:00.000Z",
  "data": {
    "requestId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10",
    "status": "failed",
    "error": "expired"
  }
}
```

`status` is `sent` or `failed`. They may arrive in any order, and `sent` always wins: a message given as lost may have left. It
answers 200 with `{ "applied": true }`. It is not in [what the store reads again](#reading-what-changed): asking the same
`requestId` gives the state at any moment.

## Sales the store asks for

The store's team registers, changes or gives up a sale in the store's own panel, and it becomes a won deal here. It comes to the
same address, signed the same way, with the same rules of `requestId`, `timestamp`, `requestedBy` and `requestedById` as the
[messages](#messages-the-store-asks-for):

```json
{
  "type": "sale.requested",
  "timestamp": "2026-12-22T19:30:00.000Z",
  "data": {
    "requestId": "7f0c2b9e-6a51-4d0b-9a3e-2f4f5b1f9c11",
    "saleId": null,
    "saleVersion": null,
    "contact": {
      "id": null,
      "name": "Olga Nery",
      "whatsapp": "5548999990031",
      "email": "olga@example.com"
    },
    "items": [{ "variantId": "0b0f6c1e-2f5e-4a57-9d1c-3f1f0a9f2b10", "quantity": 2 }],
    "discountCents": 1000,
    "shippingCents": 3000,
    "received": false,
    "receivedCents": null,
    "requestedBy": "Bia",
    "requestedById": "op_17"
  }
}
```

**A new sale** has `saleId: null`.

- The contact is found by `id`, then by `whatsapp`, with or without the ninth digit, then by `email`; else it is created. Only what is
  empty in it is filled. `name`, `whatsapp` and `email` may be `null`, but `whatsapp` or `email` has to come: without both, and without an
  `id` known here, it is 422 `invalid`. An empty text counts as `null`.
- With an `email` and no `whatsapp`, the e-mail is kept in the field chosen there, in **Sales**. With none chosen, a contact field for it is
  made and chosen. A contact that already has another e-mail in that field keeps it, and the answer says that one.
- The deal is won and is in the first stage of the default pipeline. Its owner is the user that `requestedById` is linked to
  ([GET /team](#get-team)), and nobody when there is none. Only a new sale says so: who changes or gives one up later does not. No bot and no message comes from it.
- The products, their names and prices come from `/info` and `/products`, which the store must be able to answer while it waits. The largest
  discount is the one of `/info`; what an agent may do here does not count.
- `sold_out` and `not_for_sale` only refuse a new sale with `received: false`. `available: null` never ends.

**A change** has `saleId` and `saleVersion`, the newest version on the screen where somebody clicked.

- It replaces products, discount, shipping and money received, always makes a new version and sets `renewedAt`. The contact is filled, never
  changed.
- When products, discount, shipping, money received or the status changed after `saleVersion`, it is 422 `sale_changed`. A new contact, a
  new link or a send of it does not count.
- No stock refuses it, and a product that was already in the sale may be gone from the store.
- `receivedCents` is kept as it came.

It answers 200 with `{ "sale": … }`, the `data` that `sale.won` has. The `sale.won` goes by the queue too, and may arrive before the answer.
The same `requestId` again answers the sale as it is now, also with an old `saleVersion`.

**Giving up** is `sale.loss_requested`, with `requestId`, `saleId`, `requestedBy` and `requestedById`. It answers 200
`{ "applied": true }`, also when the sale was already lost, and one `sale.lost` goes by the queue. A deal that somebody reopened here
stays open. To undo it, reopen the deal here.

| Answer                         | Means                                                    |
| ------------------------------ | -------------------------------------------------------- |
| 422 `invalid`                  | `field` is missing or wrong, or above a limit of `/info` |
| 422 `sale_not_found`           | no sale of this store has this `saleId`                  |
| 422 `sale_not_won`             | the deal was reopened, lost or deleted                   |
| 422 `sale_changed`             | it changed after `saleVersion`: read it again            |
| 422 `sale_already_paid`        | its order is paid                                        |
| 422 `unknown_variant`          | the product is not in `/products`                        |
| 422 `sold_out`, `not_for_sale` | see above; `message` names the product                   |
| 422 `discount_too_high`        | above `maxDiscountPercent`                               |
| 422 `ambiguous_contact`        | two contacts have this e-mail, and no `whatsapp` came    |
| 503 `store_unavailable`        | `/info` or `/products` did not answer well in 5 seconds  |
| 503 `store_off`                | the store, or the sending of won deals, is off           |
| 503 `store_changed`, `busy`    | as for the orders                                        |
| 401, 404, 413, 429             | as for the orders                                        |

After any of these nothing was done, except after silence or a lost 200, when the same `requestId` tells.

## GET /orders

SuperBaileys checks the orders once a day, so one whose message was lost is still found. It asks what changed since
the last time, with the store API key:

```http
GET https://store.example/api/integration/orders?after=1042
Authorization: Bearer <the store API key>
```

```json
{ "orders": [{ "number": 1042, "version": 4, "test": false }], "next": "1043" }
```

- Each order has the same form as `data` of [`order.changed`](#orders), shortened above, as it is now. The oldest change
  comes first, and at most 100.
- `next` is a text of up to 500 characters that SuperBaileys keeps and gives back in `after`. Without `after` the reading
  starts from the beginning, with every order the store has. When nothing is new, `orders` is empty.
- SuperBaileys asks again until `orders` is empty. It reads the first time when the store is turned on, then once a day,
  when an admin presses **Check now**, and once a week from the beginning, which finds what a point cannot.
- An order is applied by the same rules as its message, so repeating one is harmless. One that is no order, or of the other
  environment, is skipped and shown to the admin.
- A 400 to a point that the store does not know makes the reading start from the beginning. Any other failure is
  tried again after 1, 2, 4 minutes up to one hour, from the same point, and never holds the sales or the contacts.

## GET /team

Optional: the people who work in the store's panel, so that a sale one of them makes there has the right owner here.

```http
GET https://store.example/api/integration/team
Authorization: Bearer <the store API key>
```

```json
{
  "people": [{ "id": "op_17", "name": "Bia Reis", "email": "bia@store.example", "active": true }]
}
```

- `id`, up to 100 characters, is the same as `requestedById` in what the store asks for. It stays when the name or the e-mail
  changes, and comes only once in the list. At most 500 people, never a customer.
- `email` finds the user here with the same one, whatever the case of the letters. It may be `null`. `active` is false for
  who left; keep them in the list while they have sales.
- A person is linked by `email` only while they have nobody, and only to a user that no other person of the store has. An admin
  may link by hand, also several people to one user. A link stays when the `email` changes later.
- The store does not give the e-mail of somebody of its team, of now or of before, to another person.
- It is read when the store is tested or turned on, every hour while it is on, when the store says that it [changed](#when-the-team-changes),
  and when an admin opens **People of the store** in **Settings → Sales → Store**.
- Any other answer (404 of a store without this route, 401, 429, 503, silence, a broken list) changes nothing: it is never an
  empty list. Who is no longer in the list keeps their link.

### When the team changes

Optional: without it, a change is known within an hour. When somebody joins or leaves the store's panel, or changes name or
e-mail, the store sends a message to the address of the [orders](#orders), signed and repeated in the same way:

```json
{ "type": "team.changed", "timestamp": "2026-12-24T12:00:00.000Z", "data": {} }
```

It says only that something changed: never put a name or an e-mail in it, what comes in `data` is not read. The answer is 200
`{ "applied": true }`, and `GET /team` is asked right after.

## Reading what changed

A message can be lost: the store was down for more than 3 days, or had a wrong secret. So the store also asks, every 10
minutes or so, what changed in contacts and sales since the last time, with this platform's API key:

```http
GET https://<panel>/api/stores/{id}/changes?after=1042
Authorization: Bearer <this platform's API key>
```

```json
{
  "changes": [
    {
      "type": "contact.changed",
      "timestamp": "2026-12-22T12:00:00.000Z",
      "data": {
        "id": "f2b1…",
        "version": 2,
        "name": "Ana Souza",
        "whatsapp": null,
        "email": null
      }
    }
  ],
  "next": "1043"
}
```

- Each entry is the message the store would get, `sale.won`, `sale.lost`, `contact.changed` or `contact.deleted`, and is
  applied by the same rules of version. `timestamp` is when it changed.
- There is one entry for each record, as it is now, the oldest change first, and at most 100. While `changes` is not empty, ask again.
- The store keeps `next`, whatever text it is, and gives it back in `after`. Without `after` the reading starts from the beginning.
- An entry may come more than once. Reading does not replace the message, which still goes: its answer is what brings the
  link of a sale.
- A deal won before the sending was turned on is never listed. With the sending off, `changes` is empty.

| Answer              | Means                                            |
| ------------------- | ------------------------------------------------ |
| 400 `invalid_after` | not a `next` given here                          |
| 401 `no_key`        | this platform's API key is not saved on the page |
| 401 `bad_key`       | the key is another one                           |
| 404                 | there is no store at this address                |
| 429 `rate_limited`  | more than 60 readings in a minute                |
| 503 `store_off`     | the store is off                                 |

## Trying again

What SuperBaileys does with the answers to the sales and contacts it sends:

| Answer                        | What SuperBaileys does                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| 200                           | done                                                                                     |
| 400 `{ "error", "field" }`    | never repeats this version; shows what to correct, by `field` (`data.items.0.variantId`) |
| 413 (more than 64 KB)         | never repeats this version                                                               |
| 401, 403 or 429               | waits and tries the whole store again                                                    |
| 404, 5xx, silence, a redirect | waits and tries this sale again; a second sale failing makes the whole store wait        |

The waits are 1, 2, 4, 8 minutes up to one hour, with the same `webhook-id` and a new timestamp and
signature. After 3 days the sale stops, visible, until somebody presses **Try again**. A sale that changes
meanwhile is sent only in its newest version, with a new `webhook-id`. Contacts follow the same rules and go after the sales,
at most 20 a round; when they fail twice in a row, or get a 429, only the contacts wait. Before sending, each round reads
`GET /info`, and nothing goes to a store of the other environment, contract or currency.

## Errors

What the panel says when it cannot read the store:

| Answer                        | What the panel says                        |
| ----------------------------- | ------------------------------------------ |
| 401 or 403                    | the store refused the API key              |
| 404                           | nothing at this address                    |
| 429 or 5xx                    | the store is busy or down, try again later |
| a redirect                    | the address moved; type the new one        |
| no answer in 15 seconds       | the store took too long                    |
| JSON that breaks the contract | the answer is not the expected one         |

## Test stores

A SuperBaileys install with `STORE_MODE=test` talks only to stores with `"test": true`, and any other
only to stores with `"test": false`. It is checked on every read, so the two never mix. A test install sends the
[messages the store asks for](#messages-the-store-asks-for) only to the numbers listed in **Settings → Sales → Store**.

## Simulated store

```sh
pnpm store:sim
```

It prints an address, a store API key, the two signing secrets and this platform's API key to type in **Settings → Sales → Store**. In `.env` the api and the worker need
`STORE_MODE=test` and `STORE_SIM_HOSTS=127.0.0.1`. Tests start the same store
(`@superbaileys/store/sim`) and make it slow, silent, wrong, change its
prices, refuse one sale, have a sale paid or its link expired, or keep an order that was never told.

To receive its orders, start it again with a port and the address that the panel shows:
`pnpm store:sim 3900 http://localhost:3000/api/stores/<id>/events`, and the currency after it when the platform is not in `BRL`. Then opening the purchase link pays the
sale, and `/buy` buys on its site; both tell the order. `/message?to=<number>&text=<text>` asks for a WhatsApp message.
`/sell?to=<number>&name=<name>` asks for a sale, with `sale=<id>&version=<n>` it changes one, and with `lost=<id>` it gives one
up. It also reads what changed here every 30 seconds.

## Changing it

Other systems are built on this contract. A change is agreed with the repository owner and with the
stores that use it before it is written here (AD-088), and one that breaks them is a new `contract`
version.
