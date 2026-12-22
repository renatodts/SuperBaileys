# Review: automatic replies of WhatsApp Business

**Verdict: no high finding; fix 1 to 6 and 8 before merging.** Fresh sub-agent, 2026-12-22, by reading.

| #   | Severity | Finding                                                            | Fix                                             |
| --- | -------- | ------------------------------------------------------------------ | ----------------------------------------------- |
| 1   | medium   | the group call rule had no test                                    | test in `group-bots.test.ts`                    |
| 2   | medium   | the AD-086 row lacked columns                                      | completed                                       |
| 3   | low      | groups untested in the gateway                                     | tests in `stanza.test.ts` and `session.test.ts` |
| 4   | low      | an unknown `auto_response` value reached the log                   | logged as `other`; test                         |
| 5   | low      | the label differed from the plan                                   | plan aligned                                    |
| 6   | low      | a comment was separated from its method                            | moved back                                      |
| 7   | low      | the `CB:message` wiring in `socket.ts` has no test (fake in tests) | left to the real-phone check                    |
| 8   | process  | the plan lacked its check lines                                    | added                                           |

## Not covered

- whether WhatsApp puts the mark on the copy of a linked device: Renato's test of step 7
- the choice of label in `inbox.tsx`; the `automatic` field it reads is tested
