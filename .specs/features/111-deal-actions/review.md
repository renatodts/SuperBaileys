# Review of 111-deal-actions

## Code (fresh reviewer, 2026-12-23)

| #   | Severity | Finding                                                                                     | Outcome                                                                                                 |
| --- | -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | medium   | An order paid outside the store and canceled with no word of a refund counted as given back | fixed, tested                                                                                           |
| 2   | medium   | The plan's table still had "Back to closed sale" for canceled orders                        | the plan was old: the product-owner agent had removed it                                                |
| 3   | medium   | Money marked as received was not mentioned once there was an order                          | fixed, tested                                                                                           |
| 4   | medium   | Docs missing                                                                                | written                                                                                                 |
| 5   | low      | An old page could lose a sale somebody had just closed                                      | fixed: `from` in the patch, tested                                                                      |
| 6   | low      | After won to lost the old link stayed until the next read                                   | fixed                                                                                                   |
| 7   | low      | A canceled order could speak for a newer sale if a store dropped its number                 | accepted: only a store that forgets the number of its own order                                         |
| 8   | low      | The notes of the menu could be wrong before the reads end                                   | fixed: both items wait                                                                                  |
| 9   | low      | A failed read of the orders shows the order as paid                                         | accepted: it is what the sale says                                                                      |
| 10  | low      | A canceled order still has the note of money received                                       | right as it is; plan corrected                                                                          |
| 11  | low      | Counts, events and privacy texts still say "won deal"                                       | accepted: the criterion is limited to the status itself                                                 |
| 12  | low      | Dead status words                                                                           | removed                                                                                                 |
| 13  | low      | Test gaps                                                                                   | the lines and `from` are tested; the waiting state and the menu of a won deal have no test of their own |

## Screens (fresh reviewer, 14 states, both languages, sizes and themes)

First round: did not pass on clarity. Changed after it:

- The button of a reopened link says that it closes the sale, and the link is "paused", not "stopped".
- An order being canceled says that the cancellation is not finished and where it is completed.
- A canceled order says to mark the deal as lost first; the lost deal says why it cannot be sold again.
- A reopened deal with a paid order says that the order is still paid.
- The total of a new deal is on the left, so the menu covers less of it.
- The steps already done stand out in the dark theme.
- "Reopen deal", not "Reopen".

Second round, by another fresh reviewer: passed on the three questions. Its cut line under the fixed foot of the form is half a pixel of the screenshots' 1.5 scale, not of the page.

Left as they are: no button to create another deal from a canceled one, and the stage stays editable there.

## The name "won" (Renato, 2026-12-23 19:37 UTC)

"Close sale" also reads as cancel, so the button, the status and the tab say won. A third fresh reviewer looked at 18 screenshots: no old name left and nothing cut. Taken in: the step "paid" agrees with the new
name in Portuguese, "Mark as won again" in place of "Back to won", and the text of a paused link names the deal. Left: the board keeps its own switch for lost deals, and the open menu may cover the total for a moment.

## One switch in Sales (second pull request)

Code (fresh reviewer): no high or medium finding. Taken in: the funnel stays on screen between the tabs, the height of a column on a phone, old CSS and the map of `apps/web/AGENTS.md`. Screens (fresh reviewer,
9 screenshots): passed on the three questions. Taken in: "Only mine" has one name in the three tabs, and the filters of Won agree with the tab in Portuguese.
