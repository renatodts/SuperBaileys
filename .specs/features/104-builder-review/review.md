verified_sha: d1dd9a1

# Review: The builder checks its own work

**Verdict of the first pass: not ready - 2 high, 7 medium, 9 low, no critical.** By a fresh agent that read the
diff, ran the tests and ran the turn with a fake model. Not checked by it: a real model, the browser, real
elapsed time, a provider that refuses parallel requests.

## Findings and what was done

| #   | Finding                                                                                           | Done                                                                                          |
| --- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| H1  | a reader that opened 4 items lost its `verdict` tool, so the check was thrown away                | `closes` in `runToolLoop`: the tools that end the work stay until the last model call; tested |
| H2  | writers done and the flow refused: the reply said that the proposal is ready                      | reply `agents_only` and an open point; tested                                                 |
| M1  | a writer was refused because the others held room, not because tokens were spent                  | it waits for them; tested with a large catalog                                                |
| M2  | the room of a call left out its tools and the results it reads next                               | both counted                                                                                  |
| M3  | an exception in one writer lost the others and left calls running                                 | it costs only its own part; what was written stays beside an error; tested                    |
| M4  | writers after an unfinished `propose` lost their agents on an error                               | the agents join what is kept too; tested                                                      |
| M5  | a correction was told points that the reader had cleared                                          | the draft goes without them; tested                                                           |
| M6  | the order of the agents followed who finished first; a weak test of parallel work                 | the order asked for; measured in its own test                                                 |
| M7  | the computed faults and what a check leaves had no test                                           | tested; the time limits stay checked by reading only                                          |
| L1  | the join could pass the 20 items that "Apply" accepts                                             | refused; tested                                                                               |
| L2  | points past 8 disappeared                                                                         | the last one says how many more; tested                                                       |
| L3  | "see the warnings" with no warning                                                                | said only when there are points                                                               |
| L4  | an error after a proposal did not say it was not checked                                          | `skipped` beside the error                                                                    |
| L5  | a second broken `verdict` replaced a good one                                                     | the good one stays                                                                            |
| L6  | the builder's own calls reserved nothing; the monthly share is read before each of parallel calls | reserved; the monthly share may still be passed by the calls under way together, at most four |
| L7  | a draft already refused made every writer refused                                                 | joined without that trial                                                                     |
| L8  | equal requests gave equal keys                                                                    | index in the key                                                                              |
| L9  | the AD-130 row had a cell missing                                                                 | written                                                                                       |

## Pictures

Two fresh agents looked at the panel at both sizes, light and dark. First: the working steps passed; open points
failed (green like a success, no next step, below the changes). Fixed: an amber box first in the preview with what
to do, icons, wrapped lines under the text. Second: passed but for the next step of what the account lacks, now in
its own hint, and a request not done now says so.

Left, both older than this feature: internal step ids in the preview, and "Apply" one scroll down on a phone.

## Found on the way

The flow editor's page could go down (`NaN` viewport, React error 185): an animated fit that started while the
builder's proposal hid the board read a width of 0. Seen once in the e2e run and repeated with a slow CPU; fixed in
`board.tsx`, then 24 rounds with no error.
