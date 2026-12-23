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

## Visual check

Asked by Renato on 2026-12-23, after the merge: a fresh sub-agent that did not build it judged 20 screenshots (desktop and phone) on
being clear, easy to use and well organized. A second look at the fixed screens passed all three.

| #   | Severity | Finding                                                                                                              | Outcome                                                        |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | medium   | An amount over the limit was "invalid", with an example of how to write it                                           | fixed: it says the value is too high, and groups its thousands |
| 2   | low      | The field of a refused amount looked like any other                                                                  | fixed: red border and `aria-invalid`                           |
| 3   | low      | The picker on `/setup` was shorter than the box beside it, and its label in Settings lighter than the title above it | fixed                                                          |
| 4   | low      | The locked currency does not say which company's store is on                                                         | accepted: the super-admin may have no access to that company   |
