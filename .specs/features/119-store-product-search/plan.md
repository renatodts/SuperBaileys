# AI agents search the store's products

**Review:** sent at 8c220b8
**Approved**: 2026-12-24 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES" (the five changes are in 3, 8, 10, Out of scope and Assumptions)
**Fix pass:** done - the asked quantity counts only for the products the search is about; irregular plurals; names given when nothing matches are the catalog's, not said to be for sale; a line break in a name
**Break the plan:** round 1 - critical: 1, high: 3 - the check would have undone a price agreed with the customer or a condition of a document: the store now rules the list price only (8);
a stale list price in the instructions passed: it no longer does (8); the reader's stock line said no quantity: it now says "at least 1 unit" (8); one turn could find the exact number by asking many quantities: one quantity per product a turn (4)

## Problem

A workspace may have its online store connected, with products and prices of this moment, yet its AI agents never see them. An agent knows a price only if somebody copied it into the instructions,
into a document or behind an MCP server, and that copy grows old. A customer who asks "how much is it, do you have three?" gets a guess, a stale price or a person.

When this ships, an agent of a workspace whose store is on looks the products up in the store during the answer and says name, description, price, whether the wanted quantity is in stock, the page and the photo's address.
The check before the answer reads the same data, so a wrong price is stopped.

## Must never

| Must never                                                           | Mechanism                                                                                                                                                         | Criterion |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The number of units in stock reaches a model, a trace or a log       | the only writers of a product as text are two functions in `packages/bot-engine/src/products.ts`, which turn `available` into yes or no                           | 3, 8      |
| The agent finds the number by asking one quantity after another      | in a turn, each product answers for one quantity above 1; another gets no stock answer. Over several messages it stays possible: it comes with the asked quantity | 4         |
| The check takes back a price or condition the business gave          | the store rules the list price only; a discount, a condition or a price given to this customer stands                                                             | 8         |
| Something of the customer goes to the store                          | the whole list is read and searched here: the store gets no word, quantity or id                                                                                  | 5         |
| A slow or broken store holds or kills an answer                      | one read a turn, at most 5 s, its failure kept for the turn; the tool then answers an error text that forbids guessing                                            | 6         |
| Agents exhaust the store's limit that people and saves use           | a count of its own, 60 reads a minute for each workspace, apart from the panel's                                                                                  | 6         |
| An optional field of a store breaks deals, which read the same route | the three new fields are optional: absent, `null` or of a wrong type becomes `null` and the answer stays valid                                                    | 1         |
| An agent sends an unsafe address                                     | `imageUrl` and `productUrl` pass `isLink` (https, no user, no spaces), else `null`                                                                                | 1         |
| A test installation reads a real store, or the other way around      | `readStore`, which already refuses it on every read (AD-088)                                                                                                      | 6         |

## External behavior

| Behavior relied on                                                       | Verified by    | Evidence                                                                                                                                       |
| ------------------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /products` carries `description`, `imageUrl`, `productUrl`          | vendor support | the store's two answers of 2026-12-24, passed on by Renato; the build does not depend on it (1). Read with the real key in dev after the merge |
| `productUrl` opens the chosen size and is to be used exactly as it comes | vendor support | the same answer                                                                                                                                |
| A read sends nothing and changes nothing in the store                    | doc            | `docs/store-contract.md`                                                                                                                       |

## Shape

Reuses `readStore`, `activeStore`, the tool catalog, `runBotTurn` and the settings of default tools (AD-120). The rules (search, stock answer, text) run in `packages/bot-engine`, pure.

1. `packages/store/src/contract.ts` (exists): three optional fields on a product; `client.ts` drops unsafe addresses
2. `packages/bot-engine/src/products.ts` (new, pure): search by words, the tool's text, the reader's text
3. `packages/bot-engine/src/tools.ts` (exists): tool `search_products` (door 1) in the default group, executor dependency `products`
4. `packages/store/src/look.ts` (new): one memoized, counted read of the store for a turn, used by the worker and by both "Test" chats
5. `packages/db/src/ai-tools.ts` (exists): offered only while the workspace's store is on; the catalog says `no_store` otherwise
6. `packages/ai/src/bot-turn.ts`, `reply-check.ts` (exist): the reader gets the store's products
7. `apps/worker/src/bot-ai.ts`, `apps/api/src/ai-routes.ts` (exist): wire 4 into 3 and 6

**Changes underneath**

| Front       | What changes                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| stored data | nothing to migrate; an agent that says nothing of the tool follows the installation, where it is on                                                                      |
| readers     | the panel's product picker receives three more fields and shows nothing new                                                                                              |
| shared code | `unavailableReason`, `toolCatalog`, `offeredTools` take whether the store is on: `toolSetup`, `getHiddenTools`, `builder.ts` (2), `privacy-requests.ts`, `GET /ai-tools` |

```mermaid
sequenceDiagram
    participant M as Model
    participant T as bot-turn.ts and tools.ts
    participant P as products.ts
    participant S as look.ts, client.ts, contract.ts
    participant D as ai-tools.ts
    D->>M: 5. offers the tool while the store is on
    M->>T: 3. search_products(query, quantity)
    T->>S: 4. GET /info, GET /products (once a turn)
    S-->>T: 1. products
    T->>P: 2. products, query, quantity
    P-->>M: text with yes or no for stock
    M-->>T: answer with a price
    T->>P: 6. the same products for the reader
```

Data: none - nothing stored is added; `stores` is read only. States: none - the store is on or off, and an answer or a failure is of this moment.

## Surface

None - nothing new consumed outside. `GET /ai-tools`, `GET /workspaces/:id/ai-hidden/tools` and `PATCH /admin/ai` know one more id; the first two one more `reasonCode`, `no_store`.

## Landing

| One-way door | Literal shape                                                                                                          | Alternative rejected                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1. Tool      | `search_products` with `query` (optional text) and `quantity` (optional whole number, 1 when absent), default tool, on | a CRM tool, off by default: nobody would find it; it reads only what the store shows to everybody |
| 2. Contract  | product fields `description`, `imageUrl`, `productUrl`, each text or `null`, optional                                  | required fields: a store of before would stop working. Agreed by Renato and the store, 2026-12-24 |
| 3. AD-140    | what an agent may know of a store's product, and that the stock is only yes or no for a quantity                       | the number of units, or bands of it: Renato asked for a boolean                                   |

## Criteria

### S1: the tool (P1)

1. A product of the store SHALL be read with `description` (one line, cut at 1,000 characters), `imageUrl` and `productUrl`; absent, `null`, of another type or, for an address, not a safe https one, each SHALL be `null` and the rest of the answer SHALL stay valid.
2. `search_products` SHALL be offered WHEN the agent has it on, the workspace did not hide it and its store is on; in group conversations too. Otherwise it is not in the turn.
3. For each product found it SHALL give: name and variant, price in reais, whether the asked quantity is in stock (yes or no), description, page and photo addresses when there are. Never `available`, `status` or `variantId`. Its description SHALL tell the agent to send the page as it came when it shows a product, the photo's address only when a photo is asked for, and never to say that it sent or attached a photo.
   - in stock: `open` and (`available` null or at least the quantity). 5 units: quantity 5 → yes, 6 → no; `sold_out` → no
   - a product `off` is not given at all: the store does not sell it now
4. The search SHALL ignore case, accents and a plural, look at name, variant and description, weigh a rare word above a common one and the name above the description, and give the best 10 at most, those in stock first among equals. The text SHALL fit the limit of a tool result by cutting descriptions, never a price or an address.
   - "velas de lavanda" with nine candles, one of lavender → that one first; "camiseta g" → size G before M
   - without `query`: the products for sale, in the store's order; more than fit → says how many are missing
   - nothing found → says so and lists the names of the catalog (20 at most)
   - the quantity is answered for the products the search is about; one that only shares a size or a common word is answered for 1 unit
   - a second quantity above 1 for the same product in the turn → that product's stock says that it was already answered for the first
   - `quantity` not a whole number from 1 to 1,000,000 → `erro: argumentos inválidos`
5. The store SHALL receive only `GET /info` and `GET /products`, as for the panel.
6. A turn SHALL read the store once at most, in 5 s at most, and a workspace 60 times a minute for its agents. IF the read fails, is over the count or the key cannot be opened THEN the tool SHALL answer an error that says not to state a price or stock, and the turn goes on. The worker logs the store's id and the code.
7. Both "Test" chats SHALL read the real store as the worker does, and the flow's trace shows the tool's text like that of the other searches.

### S2: the check uses the store (P1)

8. WHEN an answer is checked and the turn offers `search_products` (2) THEN the reader SHALL get the store's products, one line each: name, variant, price, in stock yes or no; those named in the answer or by the customer first, 6,000 characters at most, saying when the list is partial. The read of the turn is reused.
   - the store rules the list price: an answer that gives another one as the product's plain price → corrected before it leaves, even if the instructions or a document say it, and whether or not the agent called the tool
   - a discount, a promotion, a condition (wholesale, a form of payment, a quantity) that the instructions or a document give, and a price the company already gave this customer in the conversation, stand
   - a total of several units, a sum of products or shipping is no list price; when it is unclear which product or size is meant, nothing is corrected
   - the stock line means at least 1 unit; for a larger quantity only the tool's answer counts
9. IF the store does not answer THEN the check SHALL go on without that part.

### S3: screens and words (P2)

10. The tool SHALL appear with the other default tools in the agent, in "Default tools" of the workspace and in the platform's AI settings, named "Search store products" and its Portuguese equal, "Finds products, prices and availability in the online store." WHILE the workspace has no store on, its own screens SHALL say "Turn on the online store to use this tool"; the platform's AI settings never do.
11. The bot builder SHALL know the tool as any other, and only offer it where a store is on.

## Out of scope

| Excluded                                             | Why                                                                                                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The bot sending the photo as a WhatsApp image        | no bot answer carries media today: download, conversion of WebP, storage, erasure, planned replies. The agent gives the photo's address. A follow-up, WebP to JPG included, as Renato told the store |
| The product photo beside names and in the pickers    | the next thread, asked by Renato as separate                                                                                                                                                         |
| The AI choosing products for a deal or making a sale | not asked                                                                                                                                                                                            |
| The store's limit of units in a sale                 | not in the data Renato listed; the store refuses at the purchase                                                                                                                                     |

## Side effects

| Item              | Applies? | Where                                                                           |
| ----------------- | -------- | ------------------------------------------------------------------------------- |
| Copy              | yes      | 10: both catalogs; model text in Portuguese                                     |
| Screen or control | yes      | 10: an existing list with one more row; visual review                           |
| Logs              | yes      | 6: store id and code                                                            |
| WhatsApp behavior | yes      | answers may carry current prices and links; told to Renato                      |
| Contact data      | no       | nothing stored, nothing sent (5)                                                |
| Migration         | no       | ids of tools have no constraint; an older version ignores an id it doesn't know |
| Docs, decisions   | yes      | store contract, architecture, user guide, AGENTS.md files, AD-140               |

**Side effects check:** copy, screen, logs, WhatsApp behavior, docs, decisions - none missing; the panel's own list of default tools (`platform-ai.tsx`) was the one place outside the catalog.
**Docs check:** `docs/store-contract.md`, `docs/user-guide.md`, `docs/architecture.md`, `docs/decisions.md`, `packages/bot-engine/AGENTS.md`, `packages/store/AGENTS.md` - all changed; README and the web's `AGENTS.md` still true.

## Assumptions

| Assumption                       | Chosen default                   | Rationale                                                             | Confirmed? |
| -------------------------------- | -------------------------------- | --------------------------------------------------------------------- | ---------- |
| On for every agent with a store  | yes, a default tool              | Renato: what suits everybody is on by default; public data, read only | y - proxy  |
| Products sold out are given      | yes, with "no" in stock          | the customer asks for them by name                                    | y - proxy  |
| The bot sends the photo as image | no, its address, in this feature | see Out of scope                                                      | y - proxy  |

**Open questions:** none - the proxy decided the three above.

## Answers

- the three assumptions: "yes", "yes, as not in stock", "follow-up" - criteria 2, 3, Out of scope

## Sources

- Renato, 2026-12-23 (translated): "yes I want it! but little data, only public: name, description, photo, and whether it is in stock (the quantity is a parameter of the tool, and the answer is boolean to avoid leaking stock data)"
- Price added by Renato and `productUrl` agreed with the store on 2026-12-24
