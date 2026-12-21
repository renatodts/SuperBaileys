# Review: 43-mention-preview

Fresh reviewer sub-agent on `origin/main..913660c`. Verdict: ready, no high or medium findings.
Both changed test files passed locally.

Checked and correct: the token rule is the timeline's (`@(\d+)` against `jidUser`, later JID wins
a shared user part); `nameBook` with `onlyExtra` matches a participant by `jid` or `altJid` and
reads contacts of the group's company only, so `nameOf` answers as the full book the timeline
builds; names go in before the 120-character cut on every write path; one-to-one edits keep the
old preview; history sync goes through the same `ingestInboundTx`.

| #   | Level | Finding                                                                                        | Outcome                                                                              |
| --- | ----- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| L1  | low   | a LID mention resolved before the group's participants are synced is stored as "Participante"  | accepted: the group's next message rewrites the preview; the timeline names it later |
| L2  | low   | an edit that adds a mention keeps its digits (the stored `payload.mentions` is used)           | accepted: the timeline does the same, so both stay consistent                        |
| L3  | low   | the edit's sender name order (participant name first) differs from arrival's (push name first) | plan break note M4 reworded; differs only if the push name changed                   |
| L4  | low   | an edit of an older message still reads names before the guarded update writes nothing         | accepted: one cheap read per edit                                                    |
| L5  | low   | no test of criterion 5                                                                         | fixed: group line without mentions and a one-to-one edit                             |
| L6  | low   | 24-wa-groups criterion 16 note and this file missing                                           | fixed                                                                                |
