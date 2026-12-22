# Review of 84-new-deal-form

Fresh reviewer sub-agent, 2026-12-22, at 04f8983, by reading the code. No finding was in the database or the api.

| Severity | Finding                                                                           | Fix                                                                                       |
| -------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| high     | Esc in the inbox's contact panel closed the panel and the form, also while saving | the panel leaves Esc to an open dialog, tested in the browser                             |
| medium   | a save while the store was read again left out what was picked, without a word    | the save waits for the read (`picksWait`), tested                                         |
| medium   | the browser closes a dialog that refuses Esc a few times                          | `Modal` takes Esc itself and opens again if closed otherwise, tested with several presses |
| medium   | "Open the deal" left the chat and its draft                                       | it opens in a new tab                                                                     |
| low      | money marked as received stayed when the right to mark it was taken away          | the switch stays while it is on                                                           |
| low      | the discount's hint showed the limit of the store before the last read            | the products come with the limits as that read left them                                  |
| low      | picking only another funnel was thrown away without asking                        | it counts as filled in                                                                    |
| low      | a refused save lost the focus                                                     | the buttons are `aria-disabled` while saving                                              |
| low      | no browser test of the store coming back, of the chat, nor of Esc while saving    | added                                                                                     |

The test of the first fix found one more: Chromium closes, in one press of Esc, a dialog and the one it had just opened to ask. The
same change of `Modal` settles it.
