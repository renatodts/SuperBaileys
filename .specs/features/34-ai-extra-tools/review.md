# Review: 34-ai-extra-tools

Fresh reviewer sub-agent on `3c41c3f..176c3bf` (2026-12-21). Verdict: not ready. One fix pass
followed; what it did is on `plan.md` (`**Fix pass:**`).

## Findings

| #   | Severity | Finding                                                                                      | Outcome                                                                             |
| --- | -------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 1   | high     | S4 (new tags) shipped while Renato's decision (Q7) was still open                            | fixed: S4 taken out, kept on branch `claude/ai-new-tags-wip` for a follow-up        |
| 2   | medium   | a note was signed with the entry flow, not the flow the run is in after a bridge             | fixed: `AiCall.flowName` from `flowOfRun`; worker test with a bridged run           |
| 3   | medium   | the retry test passed with the dedupe deleted                                                | fixed: the job crashes after the note commits and is processed again; one note      |
| 4   | low      | with `newTags` the prompt still lists only the picked tags                                   | goes with S4 (`claude/ai-new-tags-wip`)                                             |
| 5   | low      | the agent "Testar" ignored `newTags`                                                         | goes with S4                                                                        |
| 6   | low      | no realtime event when the company switch changes: an open contact panel shows the old state | note: the panel reads it again when opened; a company-scoped realtime kind is later |
| 7   | low      | thin asserts for 3b                                                                          | fixed: owner, bot hold and bot off checked too                                      |
| 8   | low      | `STATE.md` named a `review.md` that did not exist                                            | fixed: this file                                                                    |
| 9   | low      | unticking `adicionar_etiqueta` hides but keeps `newTags`                                     | goes with S4                                                                        |

## Notes left open

- Finding 6 above.
- The contact PATCH publishes the `contact` realtime event for `aiAutofillOff` (same call as
  "Do not use bot"); no test asserts the publish.
