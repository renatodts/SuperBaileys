# Review of 78-store-messages

Fresh reviewer sub-agent, 2026-12-22, at the first complete commit, by reading the code. No finding was critical or high.

| Severity | Finding                                                                      | Fix                                                                        |
| -------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| medium   | a number logged out was told as `other`, never `whatsapp_disconnected`       | mapped in the trigger, tested                                              |
| medium   | each lock had its own wait, so an answer could pass 15 seconds               | one deadline for all of them, checked before writing; screens told at once |
| low      | a link glued to another address was not hidden from the models               | every address inside an address is hashed too                              |
| low      | the plan promised to fill the number of a contact known only by an id        | the criterion says what is done                                            |
| low      | a 429 on a result made the sales wait                                        | only the results stop, tested                                              |
| low      | a repeat in a test install did not look at the list again                    | it does not leave when the number is no longer listed, tested              |
| low      | the contract said that nothing was done after any 503, also on a repeat      | the contract says when that holds                                          |
| low      | a row whose message is gone would answer `busy` and fill the batch of expiry | the state comes from the row; expiry takes only messages that wait         |

Checked without a finding: duplicates, the test list on a first request, 200 after the commit, settling by version, orders after
the refactor, the sweep's order, isolation, the migration beside the version before it, logs and events.
