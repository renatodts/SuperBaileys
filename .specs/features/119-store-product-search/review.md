verified_sha: 8c220b888e10381138c097df0a974177cfef4714
fix_pass_sha: 0bf56da103ab923df667724a5f54aedabc2764c4

# Review: AI agents search the store's products

**Verdict: changes needed.** The public data, the price in reais, the yes/no stock, the link used as it comes, the single read and the check's use of the store do what the request and the replies ask. No path gives the number of units to a model, a trace or a log, and nothing of the customer goes to the store. Three behaviors of the search and stock text are wrong; 1 and 2 should be fixed before the merge, 3 is small.

Method: the whole diff read against the request, `## Answers`, the criteria and `## Must never`. The functions of `packages/bot-engine/src/products.ts` were run from a throwaway script outside the repository, with made-up products. No suite, API, worker, e2e stack or real store was run, and no model was called.

## Findings

1. **An order of two products with different quantities loses the stock answer of the second.** `products.ts`, `productsText` with `stockGate`: every product in a result uses up its one quantity, also those that only share a common word with the search. The size alone ("100 g") is enough. The customer never asked 3 units of Aconchego, yet the agent cannot tell whether there are 5. Criterion 4's letter allows it, but the request makes the quantity a parameter and wants the yes or no for it.
   - Probe: six products, Calma, Aconchego and Brisa in 100 g and 200 g, 10 units each. One turn: `{query: "Calma 100 g", quantity: 3}`, then `{query: "Aconchego 100 g", quantity: 5}`.
   - Returned: the first call also lists Aconchego (100 g) and Brisa (100 g), "sim (para 3 unidades)". The second says for Aconchego (100 g) "Em estoque: já respondido para 3 unidades; não consulte outra quantidade"; expected "sim (para 5 unidades)". With the names alone ("Calma", "Aconchego") it answers right.

2. **Common Portuguese plurals find nothing, and the agent is told that no product matches.** `products.ts`, `stem`: words in -l (plural -is) and in -m (plural -ns) are not brought to one form. Criterion 4: the search SHALL ignore a plural.
   - Probe: a store with the product and "Caneca", searched by the plural: "aneis" / "Anel de prata", "cristais" / "Cristal", "papéis" / "Papel", "florais" / "Vela Floral", "lençóis" / "Lençol", "jardins" / "Jardim", "bombons" / "Bombom", "tons" / "Tom".
   - Returned for each: "Nenhum produto da loja corresponde a essa busca. À venda: ...". The names that follow soften it, but only the first 20 are given, with no price or stock.

3. **A sold-out product is listed as for sale when nothing matches.** `products.ts`, `productsText`: the "À venda:" names come from `forSale`, which leaves out only `off`, and the text does not say that a name is sold out.
   - Probe: only product "Boné", `sold_out`, `available: 0`; `{query: "sabonete"}`.
   - Returned: "Nenhum produto da loja corresponde a essa busca. À venda: Boné."

## Notes

- `rank` runs without a pause: a probe of `shopList` with 1,900 products of 150-word descriptions and a text of 1,500 different words held the process for 4.9 s (130 ms with a short text). Extreme, and no matter for today's 9 items, but it stops every other turn of the worker.
- A `quantity` that is `true`, a list or an object is dropped by `toolArgs` and answered for 1 unit, not refused as criterion 4 says; the text does say "para 1 unidade".
- `storeLook` turns only the store's own failures into a code: by reading, an error of the database or Redis in `open`, `incr` or `expire` throws, so the tool call fails the turn, and in the check the whole reading is skipped. Not probed.
- "In stock first among equals" uses 1 unit, not the asked quantity.
- `name` and `variant` may hold a line break, which the tool's text prints as it is; the check's list quotes them.
- The builder's rules always mention `search_products`, also without a store; its catalog then marks the tool unavailable and a proposal that adds it is refused.
- Whether the reader model follows the list-price rule (discounts, conditions and agreed prices stand) was judged from its instructions only.
- Real data of the store (fields, photo and link opening) is still to be read with the real key, as the plan says.
