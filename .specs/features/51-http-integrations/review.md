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

## Part 2: webhook triggers (S3)

**Verdict:** 1 high, 7 low. Fresh reviewer sub-agent (2026-12-21). 1 fix pass: all fixed, but the two
exceptions under "Known limits".

| #   | Finding                                                                                            | Outcome                                                                                                                        |
| --- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| H1  | A contact with only a phone never got the first message: the lookup's ids were stored but not used | fixed: `findOrCreateContact` returns the person as stored; test with a phone-only contact and the form without the ninth digit |
| L2  | A long name cut inside an emoji answered 500 to every repeat                                       | fixed; test                                                                                                                    |
| L3  | A missed message kept the conversation waiting after a later one was answered                      | fixed: the later turn settles it; test                                                                                         |
| L4  | A flow switched off during a start could still start                                               | fixed: the start waits for the flow's row (`key share`)                                                                        |
| L5  | A malformed `Content-Type` got 415, unlisted                                                       | fixed: the receiver ignores the declared type; test                                                                            |
| L6  | The chat panel said there was no bot while a webhook's flow served a number with no flow           | fixed: `conversationBot` knows the webhook run; test                                                                           |
| L7  | A foreign phone without `+` is read as Brazilian                                                   | documented in the form and the user guide (the CRM's own rule)                                                                 |
| L8  | Event sentence, README, and `origin`/`referer` accepted as signature headers that the proxy drops  | fixed; test of the sentence                                                                                                    |

Proof added for the weak spots the reviewer named: the Baileys lookup calls, an attendant's recent
message, an invalid flow, planned replies on a number with another flow.

Known limits: a body over 1 MB gets 413 without a line in the list of calls; the browser test stops at
the accepted call, because no worker runs in the e2e stack.

After the delivery (2026-12-21): production's proxy wrote request paths, so webhook secrets, to its
access log. Dropping the path from the whole log also stopped Coolify's traffic analytics, which
ignores lines without it. Renato chose to leave only the webhook addresses out: the image target
`web-coolify` carries those Traefik routes. Checked in a lab with Traefik 3.8.3 and Coolify's labels.
