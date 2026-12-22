verified_sha: 609ecae

# Review: special messages, release 1

**Verdict: changes needed, no critical finding.** Fresh sub-agent, 2026-12-22. Findings marked "executed" were reproduced with the repo's own functions against a real Postgres.

## Findings and fix pass

| #   | Severity | Finding                                                                                            | Fix                                                           |
| --- | -------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 1   | high     | in a group, a "phone only" message still answered a waiting flow (executed)                        | `groupOnInbound` ignores it; group test                       |
| 2   | medium   | a NUL in a file name, name, plain text or quoted id still lost the whole message (executed)        | `storableAll` cleans every string of the event and of an edit |
| 3   | medium   | options cut at 1200 characters even with a short body (executed)                                   | options get everything but 300 characters of the body         |
| 4   | low      | an edit applied after a deletion brought content back to the row and the chat list (executed)      | ignored                                                       |
| 5   | low      | a vote for an unknown option used up the "first vote" and erased the earlier one (executed)        | ignored; only an empty vote removes                           |
| 6   | low      | poll options were trimmed, so votes for them never matched                                         | kept exactly as written                                       |
| 7   | low      | polls of synced history always said zero votes (read)                                              | no count until a vote arrives                                 |
| 8   | low      | a broken link button showed an empty option (executed)                                             | dropped                                                       |
| 9   | low      | impossible coordinates and an empty container still lost the message (first executed, second read) | stored as text or unsupported                                 |

## Checked and found right

Vote decryption and poll lookup in Baileys, row lock and order of votes, unread and reopen rules of
ordinary messages, restricted stubs, poll sending, rolling deploy, tenant isolation, logs, links in
the bubble, AI context of deleted messages.

## Not covered by tests

- the "copy failed" state of a button; live update of a vote count in the browser (the realtime event is the ordinary `message` one)
- real WhatsApp payloads of menus and sign-in codes: self-hosting real-phone step
