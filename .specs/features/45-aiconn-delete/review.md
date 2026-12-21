# Review - 45-aiconn-delete

Fresh reviewer sub-agent on `origin/main..9fb4a5a`; verdict: needs fixes (no high).

| #   | Severity | Finding                                                                            | Outcome                                                                  |
| --- | -------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | medium   | "and N more" followed by a second "and" when both holders are listed               | fixed: a semicolon separates the holders after an overflow; test updated |
| 2   | medium   | the archived-company text used a different verb from the panel's unarchive action  | fixed: same verb as the team screen                                      |
| 3   | medium   | ticking the box with none did nothing when no connection transcribes (criterion 8) | fixed: falls back to the first connection, whose existing note shows     |
| 4   | medium   | criterion 11 tested in one direction only                                          | fixed: delete first, a save answers 404 and a clear writes nothing       |
| 5   | low      | criterion 1 audit count was a lower bound                                          | fixed: exactly one row per company since the test start                  |
| 6   | low      | api test checked only the length of `agentNames`                                   | fixed: shape and empty `companies` asserted; transcription case in db    |
| 7   | low      | no component test for the transcription tab states                                 | accepted: rules are in db tests; the screen was checked by reading       |
| 8   | low      | STATE says `review.md` records the gates, file missing                             | fixed: this file                                                         |
| 9   | low      | README said switched-off choices never block, archived companies do                | fixed: README names the archived case                                    |
| 10  | low      | an existing doc comment ended up above the new helper                              | fixed: moved back above `aiErrorText`                                    |
