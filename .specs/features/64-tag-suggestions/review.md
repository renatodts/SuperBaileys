verified_sha: a0e6649

# Review: suggested tags and similar tags

**Verdict: fix 1 to 4 before merging; no critical or high finding.** Fresh sub-agent, 2026-12-22. Findings marked "executed" were reproduced against a real Postgres.

## Findings and fix pass

| #   | Severity | Finding                                                                                        | Fix                                                                                                                                                          |
| --- | -------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | medium   | a join deadlocked with a planned turn that adds a tag and then suggests one (executed)         | several writes in one transaction with a suggestion take its lock before the first write, after the contact (`lockForWrites`); test for each of the two tags |
| 2   | medium   | a flow save that raced with a join kept the deleted tag (executed)                             | `assertFlowTags` holds the flow before it reads the tags; test                                                                                               |
| 3   | medium   | a tag write the AI already did in memory was lost when its tag was joined meanwhile (executed) | the old name leads to the tag that stayed, only while the agent picks it (`joinedTag`); test                                                                 |
| 4   | medium   | a join deadlocked with deleting one of the two tags (executed)                                 | `deleteTag` holds the agents before the tag; `setContactBotDisabled` holds the conversations before the contact; test                                        |
| 5   | medium   | the name joined away stayed suggested when it had an open suggestion (executed)                | the row is closed and its contacts dropped: nobody approved the tag for them; test                                                                           |
| 6   | low      | links without `http` or `www` were accepted as names (executed)                                | `linksIn`; test                                                                                                                                              |
| 7   | low      | a slow answer could show another company's suggestions (read)                                  | only the newest request is shown                                                                                                                             |
| 8   | low      | the plan's lines did not say this                                                              | plan and AD-083 corrected                                                                                                                                    |

The full browser run also found a test that opened the tags tab by a name the new tab shares (`controls.spec.ts`): it now asks for the exact name.

## Checked and found right

Tenant and role access of every route, the filter and the export; every place that stores a tag id is
repointed; the builder's undo after a join; apply against import and contact merge; the migration
with the release still serving; no contact with the funnel locks.

## Not covered by tests

- the export dialog naming the suggestion, the text shown at 100 open names, a slow answer of another company (7)
