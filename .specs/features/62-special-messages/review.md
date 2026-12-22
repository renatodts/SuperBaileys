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

# Review: special messages, release 2 (sending polls)

**Verdict: changes needed in the dialog; no defect in the database, api or queue.** Fresh sub-agent, 2026-12-22, on c335031 (before the pull request). The dialog was driven in a browser with a stubbed api.

## Findings and fix pass

| #   | Severity | Finding                                                                           | Fix                                                                                        |
| --- | -------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | high     | Enter in the empty answers box sent the poll while it was still being written     | Enter only walks the fields; only the button sends; browser test                           |
| 2   | medium   | an answer of 70 characters made the dialog scroll sideways                        | one field per answer instead of chips; browser test with 100 characters                    |
| 3   | medium   | closing during a send lost a new poll, or could send the same one twice           | the dialog stays while it sends, Esc included; the id of the same poll outlives it         |
| 4   | medium   | chips dropped answers that differ only by accent or case                          | one field per answer; the comparison is exact                                              |
| 5   | low      | a 13th answer was left out without a word                                         | no field beyond 12                                                                         |
| 6   | low      | focus after a send went to the poll button                                        | the message box                                                                            |
| 7   | low      | no tests for a refusal by the api, another owner, or an id already used by a text | added; the group rules are the ones every reply shares (`packages/db/test/groups.test.ts`) |

Seen while testing, not part of this feature: `components.spec.ts` "reorders contact fields" failed twice in
local full runs and passed 12 of 12 alone, on this branch and on `main`. It presses Space while the
previous move is still being saved, and the list takes one move at a time.
