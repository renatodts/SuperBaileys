# Review of 96-global-tool-defaults

A fresh reviewer read the diff (2026-12-23): 0 critical, 0 high, 4 medium, 4 low.

| Finding                                                                                | Severity | Outcome                                                                                                                                    |
| -------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| The builder showed the model tools the agency hid                                      | medium   | fixed: `view_item` leaves them out, the stored choice stays                                                                                |
| A default changed between a proposal and its apply was pinned on the agent             | medium   | fixed: the draft keeps the defaults it was made with; tested                                                                               |
| A page opened before the deploy can save a tick the migration removed                  | medium   | recorded: minutes of a window, on a tool that was ticked while off for everybody; a request with only `tools` must keep meaning "force on" |
| A save by the version before could leave a tool in both lists, and the agent unsavable | medium   | fixed: `forcedOff` reads it as forced on                                                                                                   |
| A ticked global skill the agency hid could no longer be taken out                      | low      | fixed: masters see it under "Unavailable"                                                                                                  |
| "Tools in use" counted tools that are gone                                             | low      | fixed                                                                                                                                      |
| Focus was lost after "Use default" on a tool that can't be used                        | low      | fixed: the row takes it                                                                                                                    |
| Two reasons still said only "server"                                                   | low      | fixed                                                                                                                                      |

The migration's data change was run by hand on sample rows: only the ticks of tools that were off went away.

## Renato's review of the look (2026-12-23)

"Everything is glued together, you can't tell which is which; use light dividers" (translated). The rows of
tools, skills and MCP tools are now parted by a light line (`.tool-list`), with the text at the start and the
state, or the switch, always at the end. A tool of an agent has three columns: what it is, its state with
where it comes from, and the action. The knob of a switch is light in the dark theme too.

## Visual review (2026-12-23)

Asked by Renato for every UI change: a fresh reviewer who did not build the screens judged screenshots (desktop,
phone, dark) for clarity, ease of use and order. Round 1: six must-fix, all fixed (why nobody fills with the
switch off, "Unavailable" for web search, which tools the warning is about, buttons that looked like captions, room
over "Save", what the agency's switch does). Round 2: two, both fixed; one was a real gap, an agent shown as filling
contacts with no field picked. Left: another name for the group "Default tools", and "Save" always in sight.
