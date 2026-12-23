# Review of 87-chat-sales-panel

**Review:** a fresh reviewer agent, 2026-12-23, over the whole diff. No high finding, 2 medium, 5 low. One fix pass.

| Finding                                                                                             | Outcome                                                              |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| M1 A sale closed in the panel and reopened there said that it had never been closed                 | Fixed: only a deal found by a second save may say it                 |
| M2 An open order that left the list, or was on a page not read again, showed old data               | Fixed: it goes back to the list                                      |
| L1 A save refused while its conversation is joined into one with another draft loses what was typed | Accepted: three rare things at once, and the draft in sight must win |
| L2 "Send again" after a lost answer could do nothing once                                           | Fixed: a newer send told by the sale ends the old id                 |
| L3 The AD-108 row had no rationale                                                                  | Fixed                                                                |
| L4 STATE named a review that was not written yet                                                    | Fixed: this file                                                     |
| L5 An example of the development guide matched no test                                              | Fixed                                                                |

Gates: lint, typecheck, every test of db and web, the store, order, sales and contact tests of the api, build, docs check; e2e of
the panel, chat, pipelines, orders, controls, new deal, keys and AI switches at 1280x800 and 390x844, the panel also at 1100, 1200
and 1920 px, with the screenshots looked at.
