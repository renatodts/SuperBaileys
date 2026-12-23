# Review: 103-platform-currency

**Verdict: approved with fixes** (2026-12-23, fresh reviewer).

| #   | Severity | Finding                                                                                       | Outcome                                                                              |
| --- | -------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | high     | An amount pasted over a longer one was read as typing, so its decimals could become thousands | fixed: the kind of change comes from the input event; tested                         |
| 2   | high     | Typing over selected digits could read a mark already in the box as decimals                  | fixed: only the mark just typed, or one already waiting, may become decimals; tested |
| 3   | medium   | A keyboard that composes text did not count as typing                                         | fixed: it counts as a key; tested                                                    |
| 4   | medium   | The line of a simulated deal showed the amount as the model wrote it                          | fixed: `toldAmount`; tested                                                          |
| 5   | low      | Two figures that exist only for the store followed the platform's currency                    | fixed: `storeMoneyLabel`, always reais                                               |
| 6   | low      | The plan still had pending lines                                                              | fixed                                                                                |
