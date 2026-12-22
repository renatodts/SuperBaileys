# Review of 80-store-link-sent

Fresh reviewer sub-agent, 2026-12-22, at the first complete commit, by reading the code. No finding was critical or high.

| Severity | Finding                                                                                         | Fix                                                               |
| -------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| medium   | a worker of the version before, during the deploy, tells the version of a send without its time | accepted, and said right in the plan: the next version carries it |
| low      | the contract said that `saleId` of a message is only for the record                             | it says that it sets `linkSentAt`                                 |
| low      | a store put on hold took a message before the sales, the reverse of the new trigger             | the sales go first                                                |
| low      | STATE spoke of a review that was not written                                                    | this file                                                         |

Tests added: an expired link that was only sent stays expired in the simulated store, a `saleId` in capitals, a failed send after a good one, a store on hold,
an answer to the version before the send.

Checked without a finding: rights and isolation of the trigger, casts, one firing for one departure, other locks, `quiet_version` in every
reader, older answers, no loop, who is named on the page, logs.
