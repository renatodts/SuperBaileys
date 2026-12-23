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
