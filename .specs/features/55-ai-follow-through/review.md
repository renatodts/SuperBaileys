# Review: 55-ai-follow-through

**Verdict:** fix before merge: 0 critical, 4 high, 6 medium, 2 low. Fresh reviewer sub-agent on
commit 0f100b6 (2026-12-21). One fix pass: all fixed except L1, left open. The reviewer did not see
the fix pass.

| #   | Finding                                                                        | Outcome                                                                                         |
| --- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| H1  | A keep marker after a tool ran sent the older announcement                     | fixed: after any but a silent tool the turn has no answer and ends through the attendant; tests |
| H2  | An answer made only of figures counted as the keep marker                      | fixed; test                                                                                     |
| H3  | The builder dropped parts sent after a plain first answer                      | fixed: they are tried first; test                                                               |
| H4  | The builder preferred a false claim or a missed announcement to the correction | fixed: such a text gives way, or becomes the "no valid proposal" text; tests                    |
| M1  | Some texts about the notice passed                                             | fixed: more forms; the marker counts only alone or before punctuation; tests                    |
| M2  | Announcements missed and false alarms                                          | fixed for the listed cases; tests                                                               |
| M3  | Test chats showed the older answer after a tool and an empty text              | fixed with H1                                                                                   |
| M4  | A write could run with no call left to report it                               | fixed: two calls and 10 s left are required                                                     |
| M5  | The builder told agents to promise a confirmation the new rule forbids         | fixed: they pass the conversation to a person                                                   |
| M6  | Missing tests                                                                  | added                                                                                           |
| L1  | The 15 s limit of the follow-up ignores a shorter `AI_TIMEOUT_MS`              | open: the default is 60 s                                                                       |
| L2  | An old announcement could stand beside a finished preview                      | fixed: the summary is the reply                                                                 |

## Not covered

- Only fake providers were used: how often a real model announces, and how well it follows the
  notice, is unknown
- The phrase reading is Portuguese only and will miss some wordings; the prompt rule still applies
