# Review: 51-http-integrations

## Part 1: vault and HTTP step (S1, S2)

**Verdict:** no critical finding; 1 high, 4 medium, 4 low. Fresh reviewer sub-agent on commit
44695e1 (2026-12-21). 1 fix pass: all fixed.

| #   | Finding                                                                                                           | Outcome                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | A JSON escape (`\/`, `\u00e3`) carried an echoed credential past the mask; under 4 characters it was never masked | fixed: JSON answers are masked decoded and written again, other text in every usual escape; keys and passwords need 4 characters; tests |
| M1  | A crash after a `bot.timeout` or a lost call job left the run waiting with nothing queued                         | fixed: the retried timeout recovers its turn, a message during a call queues the call and timer again; tests                            |
| M2  | The last text of a run that ended was lost when its job died                                                      | fixed: `resumeRun` also reads the ended run, and drops the texts once a person has the chat; test                                       |
| M3  | A call whose result was discarded left no history event (criterion 18)                                            | fixed: written once per recorded call, whatever stopped the run; test                                                                   |
| M4  | A question that shows a value of a call put it in the bot's summary (criterion 14)                                | fixed: `httpVars` marks them and the summary leaves them out; test                                                                      |
| L1  | A `\` in the path or query was accepted and rewritten by the URL parser                                           | fixed: refused; test                                                                                                                    |
| L2  | "Test" could send the 21st call of a run                                                                          | fixed: refused before it leaves; test                                                                                                   |
| L3  | Two renames to one name answered 500                                                                              | fixed: renames take the company's lock; test                                                                                            |
| L4  | `{"n": -{{v}}}` passed the check and broke with a text                                                            | fixed: the check also tries a text; test                                                                                                |

Checked after the review: a text queued again after its first job finished is not sent twice, the
gateway claims `wa:sent:<clientMessageId>` before it sends.

Known limits: a username under 4 characters is not masked, since it would hide half of an answer; a
`bot-http` job that fails all its attempts leaves the run to the 30 minute inactivity handoff.
