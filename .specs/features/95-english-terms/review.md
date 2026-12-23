# Review: English everywhere in the repository

## Pull request 1: the agents' tools (criteria 1 to 10)

Fresh reviewer, 2026-12-23, on the whole diff: criteria 1 to 10 met, no critical or high finding, 1 medium, 6 low.

| #   | Severity | Finding                                                                                                                          | Outcome                                                                                        |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1   | medium   | a call by the new name with the old arguments, which an agent's instructions may cite, lost them                                 | fixed: `currentCall` maps the arguments of every tool of ours; routes and MCP tools stay apart |
| 2   | low      | joining a tag while a write planned by the version before waits had no test                                                      | tested with both names                                                                         |
| 3   | low      | the old name of a tool was tested in the worker only                                                                             | tested in the agent tester too, and `load_skill` and `register_deal` in the unit test          |
| 4   | low      | the agent tester had no test with old ids                                                                                        | the same test sends them                                                                       |
| 5   | low      | nothing asserted the stored route name of the handover                                                                           | asserted in the history event                                                                  |
| 6   | low      | the note of an action not applied now names the tool by its label                                                                | kept, better than an id; recorded in the plan                                                  |
| 7   | low      | a tools page open since before the deploy shows wrong ticks after it saves, until it is loaded again; what is stored stays right | accepted: loading the page again shows them right                                              |

Known limit: going back to the version before while a planned write or an undo snapshot has the new names would lose that write or refuse that undo.

## Pull request 2: comments, test names, docs and the guard (criteria 11 to 13)

Fresh reviewer, 2026-12-23, on the whole diff outside `.specs/`: no critical or high finding, 5 medium, 4 low. No product string, assertion or behavior changed.

| #   | Severity | Finding                                                                                                                        | Outcome                                           |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| 1   | medium   | the guard did not read test names in template literals or joined with `+`                                                      | fixed, with samples                               |
| 2   | medium   | the guard's list had English words and names (`tempo`, `nova`, `novo`, `valor`, `agora`), and refused café and naïve           | off the list                                      |
| 3   | medium   | a comment of `apps/web/lib/orders.ts` was corrupted by the script that translated quotes                                       | restored                                          |
| 4   | medium   | English examples explained patterns that match Portuguese                                                                      | the real text between backticks, with its meaning |
| 5   | medium   | a false example in `tag-similar.ts`                                                                                            | the same                                          |
| 6   | low      | comments gave an English form for a value that is Portuguese in the code                                                       | the real text between backticks, or no quote      |
| 7   | low      | six quotes differed from the English catalog                                                                                   | corrected                                         |
| 8   | low      | Portuguese variable names in five tests                                                                                        | renamed                                           |
| 9   | low      | the guard took `//` in the text of a page for a comment, missed a code span over two lines, and would skip a path with accents | fixed                                             |

## Pull request 3: `.specs/` (criteria 12 and 13)

Fresh reviewer, 2026-12-23, on the whole diff: no decision, number, link, code span or table row lost; 24 findings, all fixed.

- Eleven examples lost their point in English, because the text is data of the product: the handover words, the contact field `nome`, searches with accents. The real text is back, between backticks.
- Names of seed companies and tags were translated: back to the real names.
- Glosses inside quotes, two pieces of Portuguese that the guard can't tell from English, six labels that differed from the English catalog, and quotes of Renato without the "(translated)" mark.
