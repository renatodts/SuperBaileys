# packages/store

Reads a company's online store by the neutral store contract, and simulates one. No store's name,
rule or limit belongs here (AD-088).

## Entry files

- `src/contract.ts` - entry `@superbaileys/store/contract`: zod schemas and types of the store's answers, no network client
- `src/client.ts` - `readStore`: data and products of this moment through `sendHttp` of `packages/ai`, or a failure code; refuses the other environment, contract or currency on every read
- `src/sim.ts` - entry `@superbaileys/store/sim`: the simulated store of the tests and of `pnpm store:sim` (`src/sim-cli.ts`)

The connection and the products of a deal are rules of `packages/db` (`stores.ts`, `deal-items.ts`),
which takes only types from here.

## Rules that bind it

- AD-088 - the contract, who may change it, `STORE_MODE`
- AD-034, AD-066 - every call goes through the guard of `packages/ai`, without redirects
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/store test` (the simulated store on a local port, no services)

## Do not

- Do not change the contract without the repository owner: [store contract](../../docs/store-contract.md#changing-it)
- Do not log or show what a store answered; give a code
- Do not import the root entry in `packages/db` (it loads the HTTP client)
