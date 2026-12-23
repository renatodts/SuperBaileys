# Review

A fresh agent read the diff against the plan, the UI guideline and the side effects. Nothing blocking.

| Finding                                                                          | Severity | Fix                                                       |
| -------------------------------------------------------------------------------- | -------- | --------------------------------------------------------- |
| My profile was marked in the menu only for who has no other part of Settings (1) | medium   | `TopBar` gets `onProfile`; the rail keeps Settings marked |
| No test of another tab, the login page, End and Esc (3, 5, 7)                    | low      | added to `e2e/tests/theme.spec.ts`                        |
| `.who` also styles the participants of a group                                   | low      | the menu has its own class, `.account-button`             |
| The plan said `choice`, the code `chosen`                                        | trivial  | plan fixed                                                |

**Visual review:** a second fresh agent looked at the menu, the page after a change and the profile, on desktop and phone: clear, easy to
use and organized all passed. Left as they are: rows of 40 px on a phone, which every menu of the panel has, and 2 px of the menu over the
edge of the list.
