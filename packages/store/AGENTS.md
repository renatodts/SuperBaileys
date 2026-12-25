# packages/store

Reads a workspace's online store and tells it the won deals and who bought, reads its orders again and reads what its panel asks, by the neutral store contract, and simulates one. No store's name,
rule or limit belongs here (AD-088).

## Entry files

- `src/contract.ts` - entry `@superbaileys/store/contract`: zod schemas and types of the store's answers, no network client
- `src/client.ts` - `readStore`: data and products of this moment through `sendHttp` of `packages/ai`, or a failure code; refuses the other environment or contract, or a currency that is not the platform's, on every read (AD-149); `readTeam`: the store's people, whose failure says nothing (AD-143)
- `src/look.ts` - `storeLook`: the products as one AI answer reads them, once, 5 s, with a count of its own (AD-140)
- `src/photo.ts` - `readStorePhoto`: the file of a product's photo, up to 10 MB, never with the store's key (AD-150)
- `src/sale.ts` - `sendSaleEvent` and `sendContactEvent` (signed) and `readSale`: the store's answer, a refusal that is never repeated, or a failure code; `signMessage` and `verifyMessage` for both directions
- `src/sim.ts` - entry `@superbaileys/store/sim`: the simulated store of the tests and of `pnpm store:sim` (`src/sim-cli.ts`); `src/sim-sales.ts` - what it does with a sale; `src/sim-orders.ts` - its orders, signed and sent; `src/sim-contacts.ts` - its contacts and its reading of what changed; it also lists its orders for the daily check (AD-093)

The connection, the products and the sale of a deal are rules of `packages/db` (`stores.ts`, `deal-items.ts`, `deal-sales.ts`),
which takes only types from here.

## Rules that bind it

- AD-088 - the contract, who may change it, `STORE_MODE`
- AD-089 - what is sent, when it is repeated, and the link
- AD-034, AD-066 - every call goes through the guard of `packages/ai`, without redirects
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/store test` (the simulated store on a local port, no services)

## Do not

- Do not change the contract without the repository owner: [store contract](../../docs/store-contract.md#changing-it)
- Do not log or show what a store answered; give a code
- Do not import the root entry in `packages/db` (it loads the HTTP client)
