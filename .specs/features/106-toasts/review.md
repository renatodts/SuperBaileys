# Review: 106-toasts (S1 and S2)

**Verdict: approved with fixes** (2026-12-23, fresh reviewer). One high, two medium and five lower findings, all taken in the fix pass.

## Code

| Finding                                                                                            | Outcome                                                                                        |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The box is a popover that stays open, so the flow editor thought a menu was open and lost its keys | fixed: its check leaves `.toasts` out; the browser tests of the editor failed before, pass now |
| The error of a form being edited (a tag, a field) went to a toast, away from the form              | fixed: it is beside the form again                                                             |
| An error that arrived after its screen was left was shown over the next one                        | fixed: it is ignored                                                                           |
| The clock could stay stopped when the box left from under the pointer or the focus                 | fixed: one reason for each hold; not proven apart in a browser                                 |
| Closing a toast could leave the focus nowhere                                                      | fixed: it goes to what is in front; not proven apart in a browser                              |
| An old error stayed on the sales board, on a copy button and on suggested tags                     | fixed: it leaves when the action is tried again or the company changes                         |

## Screenshots (desktop and phone, light and dark)

| Finding                                                                     | Outcome                                                        |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| An old error over a dialog just opened read as being about the dialog       | fixed: errors and warnings leave when a dialog opens           |
| "Couldn't finish" did not say what failed                                   | fixed for the switches of a contact, tags and fields           |
| Beside an open contact panel the toast covered part of the list and panel   | fixed: centred over the messages                               |
| On a phone the form of a tag was 100 px wide and its error was out of sight | fixed: full width, the error before the buttons                |
| An error not closed covers the top of the messages, or the contact's name   | accepted: it is closed with one press and must not leave alone |

## S3, first part: AI agents, MCP servers, installation AI, currency (2026-12-23, fresh reviewer)

No high finding.

| Finding                                                                                         | Outcome                                                                                 |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The warning that a header was dropped named no server and gave nothing to do                    | fixed: it names the server and carries "Edit"                                           |
| Copying or deleting an agent, global skills and hiding a global server still answered in a line | fixed: toasts                                                                           |
| Tests could read the "Saved." of another action                                                 | fixed: `toastSaying` compares the whole text, and one test waits for its own answer     |
| The warning leaves when another dialog opens                                                    | accepted: the rule of criterion 5; the server itself then answers that the key is wrong |
