verified_sha: dcfff82

# Review: several sales funnels, delivery 1

**Verdict: changes needed, no critical finding.** Fresh sub-agent, 2026-12-22. Findings marked "executed" were reproduced against a real Postgres.

## Findings and fix pass

| #   | Severity | Finding                                                                                              | Fix                                                                                                    |
| --- | -------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | high     | an AI move kept until the reply leaves undid a move a person made meanwhile (executed)               | the deferred write keeps the deal's id and the stage it was seen in; refused when either changed; test |
| 2   | medium   | that move was lost when the AI had named the deal by its label and the funnel was renamed (executed) | resolved by id; test                                                                                   |
| 3   | medium   | two open deals with one title in one stage could never be told apart by the AI (executed)            | the label carries a number, accepted back; test                                                        |
| 4   | medium   | a refetch waiting while the person changed funnel could show the old one (read)                      | what runs later reads the funnel on screen by then                                                     |
| 5   | medium   | dropping a card on a deleted stage gave a general error and kept the column (read)                   | says the stage is gone and reads the board again; e2e                                                  |
| 6   | medium   | the deal fields page could open on another company (read)                                            | its links carry the company; e2e                                                                       |
| 7   | low      | deleting a deal field and reordering stages could deadlock (executed)                                | the deletion locks the funnels first; test                                                             |
| 8   | low      | deleting a deal field and merging contacts could deadlock (read)                                     | the merge takes the deal field lock before any row                                                     |
| 9   | low      | a new deal went to the default funnel when the list of funnels failed (read)                         | sends the funnel the form was opened from                                                              |
| 10  | low      | a deferred creation with no funnel followed a default changed meanwhile (executed)                   | keeps the funnel the AI was told; test                                                                 |

## Checked and found right

Races of create and move with stage and funnel deletion, change of the default, tenant isolation and
access, both migrations with the release still serving, the old panel's requests, `pickPlace` in the
run, the test chat and the AI fill, late dates by time zone, contact fields unchanged.

## Not covered by tests

- the board's delayed refetch across a change of funnel (4), and the new deal form without the list of funnels (9)
- a deal field deletion against a contact merge (8)
- a dead funnel link while another funnel is remembered

# Review: delivery 2 (flow editor and bot builder)

**Verdict: approve after one fix, no critical finding.** Fresh sub-agent, 2026-12-22.

| #   | Severity | Finding                                                                                           | Fix                                                  |
| --- | -------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1   | medium   | with one funnel left, picking a stage kept the deleted funnel and the step was refused (executed) | a picked stage never keeps another funnel; unit test |
| 2   | low      | the only funnel left was still named on the block, in the preview and to the model (executed)     | blank for the only one; test                         |
| 3   | low      | picking and clearing a stage of the default funnel fixed the step to that funnel (executed)       | it goes on following the default; unit test          |
| 4   | low      | before the funnels were read, a valid one looked gone and a change could lose it (executed)       | the fields wait for the list                         |

Not covered by tests: the panel while the funnels are being read (4), and a builder draft with a
funnel applied against the database.
