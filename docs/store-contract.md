# Store contract

What an online store answers so that a company can connect it to SuperBaileys, version `1`.

| Section                             | What                                        |
| ----------------------------------- | ------------------------------------------- |
| [How it works](#how-it-works)       | who calls whom, and the keys                |
| [GET /info](#get-info)              | the store, its limits, whether it is a test |
| [GET /products](#get-products)      | what can be sold now, and for how much      |
| [Errors](#errors)                   | what the panel says for each answer         |
| [Test stores](#test-stores)         | which install talks to which store          |
| [Simulated store](#simulated-store) | develop without a real store                |
| [Changing it](#changing-it)         | who decides                                 |

## How it works

Any store can be connected: a store with its own developers answers these routes, and a closed
platform needs a small translator in front of it that does. SuperBaileys has no code for any store
in particular. The store owns products, prices, stock, limits and orders; SuperBaileys owns contacts
and deals, reads the store's data and never writes it.

An admin types the store's base address in **Sales → Store**, for example
`https://store.example/api/integration`; the routes below come after it. SuperBaileys calls with
`GET`, `Accept: application/json` and `Authorization: Bearer <the store's read key>`, only over
`https`. It follows no redirect, waits 15 seconds and reads at most 2 MB.

This version only reads. Signed notices of won deals, orders and the reading of changes come in later
versions of SuperBaileys, and their three secrets can already be saved on the same page. The two signing
secrets are written `whsec_` and the base64 of 24 to 64 random bytes, as in
[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md);
the two read keys have 16 to 500 characters without spaces. All four are different.

Every amount is a whole number of cents. Unknown fields are ignored, so a store may add its own; a
missing or wrong field makes the whole answer invalid.

## GET /info

```json
{
  "contract": "1",
  "name": "Example Store",
  "test": true,
  "currency": "BRL",
  "limits": { "maxItems": 20, "maxQuantity": 10, "maxDiscountPercent": 50, "linkDays": 30 }
}
```

- `contract` is `1` and `currency` is `BRL`; anything else is refused.
- `test` is `true` where nothing is charged or sent.
- `limits` are the ones the store applies: different products and units of each in a sale, the largest
  discount and how long a purchase link lasts. SuperBaileys uses them to warn first; the store still
  checks everything.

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
      "available": 12
    }
  ]
}
```

- `variantId` identifies what is sold, never changes and is not repeated in the list.
- `variant` tells products of the same name apart; it may be empty.
- `status` is `open`, `sold_out` or `off` (not for sale now).
- `available` is the number of units, or `null` when the store does not count them.

The panel reads both routes when somebody picks products and again when they save, so a price is
never older than the save.

## Errors

| Answer                        | What the panel says                        |
| ----------------------------- | ------------------------------------------ |
| 401 or 403                    | the store refused the read key             |
| 404                           | nothing at this address                    |
| 429 or 5xx                    | the store is busy or down, try again later |
| a redirect                    | the address moved; type the new one        |
| no answer in 15 seconds       | the store took too long                    |
| JSON that breaks the contract | the answer is not the expected one         |

## Test stores

A SuperBaileys install with `STORE_MODE=test` talks only to stores with `"test": true`, and any other
only to stores with `"test": false`. It is checked on every read, so the two never mix.

## Simulated store

```sh
pnpm store:sim
```

It prints an address and a read key to type in **Sales → Store**. In `.env` the api needs
`STORE_MODE=test` and `STORE_SIM_HOSTS=127.0.0.1`. Tests start the same store
(`@superbaileys/store/sim`) and make it slow, silent, wrong or change its prices.

## Changing it

Other systems are built on this contract. A change is agreed with the repository owner and with the
stores that use it before it is written here (AD-088), and one that breaks them is a new `contract`
version.
