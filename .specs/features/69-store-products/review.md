# Review - 69-store-products

Fresh reviewer sub-agent, 2026-12-22, on the diff against `origin/main`. Verdict: approve after a fix
pass; no critical or high finding. It walked every write to `deals` and found no path where the value
disagrees with the products, and no way out for a secret.

| #   | Severity | Finding                                                                                     | Fix                                                                                          |
| --- | -------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | medium   | the deal page compared a colleague's newer prices with an older read of the store           | a product priced after the read is not marked; the latest read wins; none with the store off |
| 2   | medium   | store page: old status after a refused turn-on, lost answer of a test overtaken by a change | reload on a refusal; the test's own answer is shown                                          |
| 3   | medium   | no subtotal per product in the dialog (14)                                                  | units × price = subtotal on picked rows                                                      |
| 4   | medium   | keyboard focus lost when a button went away or was disabled by its own click                | focus moves to another button of the row                                                     |
| 5   | low      | a newer contract with another shape read as an invalid answer (9)                           | the version is read before the rest                                                          |
| 6   | low      | a NUL in a store's text ended in a 500                                                      | refused as an invalid answer                                                                 |
| 7   | low      | an old store page brought back an old address                                               | the address is sent only when edited                                                         |
| 8   | low      | the history did not say which secrets a new address cleared (7)                             | said in both languages                                                                       |
| 9   | low      | a test title claimed more than it tests                                                     | renamed                                                                                      |

Tests added with the fixes: what was picked stays after `items_changed` (16), the store is read once
per page (20), focus and subtotal in the browser, and a unit test for 1, 2, 5, 6, 7 and 8.
