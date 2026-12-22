# Review of 79-store-sales

Fresh reviewer sub-agent, 2026-12-22, at the first complete commit, by reading the code. No finding was critical or high.

| Severity | Finding                                                                      | Fix                                                                          |
| -------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| medium   | a change with another person's phone and no id wrote their e-mail on a buyer | nothing is filled when the phone is not the buyer's, tested                  |
| medium   | several locks shared one wait, so an answer could pass 15 seconds            | what is left of the deadline is set before each lock, also when only looking |
| low      | an e-mail that the field does not take made an empty contact                 | it is `invalid`, `data.contact.email`, tested                                |
| low      | the page named the store for a loss that somebody made here                  | only the request that ended the deal is named, tested                        |
| low      | "Try again" beside a change of products could end in a deadlock              | the store is released in a transaction of its own, before the deal           |
| low      | after a restored backup, a loss before the notice was never told             | the lifted sale counts as told                                               |
| low      | an edit during the migration may leave one `sale_changed` out                | accepted: it takes an edit in the same instant as the deploy                 |

Checked without a finding: one sale for one click, the order of the checks, the version and `renewedAt`, paid orders, isolation,
logs and events, the migration beside the version before it, messages and orders after the refactor. The route is also tested
with a store that is silent, fails or answers garbage.
