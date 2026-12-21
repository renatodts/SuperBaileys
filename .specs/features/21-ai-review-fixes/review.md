verified_sha: c4baec4
fix_pass_sha: see the commit "fix: 21-ai-review-fixes review fix pass"

# Review: 21-ai-review-fixes (pendências do review de IA)

**Verdict: ready after the fix pass.** A fresh reviewer sub-agent read `a2c447e..c4baec4` against
the plan. No critical or high finding. Checked and holding: the Lua script is atomic (6 concurrent
takes admit exactly 3); `TIME` before writes is fine on Redis 7 (effects replication); scores keep
ms precision; new key names avoid WRONGTYPE; the models limit runs after `useConnection` and its
`InboxError` reaches the client as a real 429; copy in Portuguese, no new log line.

## Findings and the fix pass

| #   | Severity | Finding                                                                                     | Outcome                                                                                    |
| --- | -------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | medium   | Worker slot lifetime 240 s is fixed while `AI_TIMEOUT_MS` can be 300 s                      | not a bug: `createBotAiClient` caps bot calls at `AI_BOT_TIMEOUT_MS` (30 s); comment added |
| 2   | low      | The models test did not prove refused calls skip the agency counter                         | fixed: asserts the agency counter is 30 after 40 calls                                     |
| 3   | low      | The models test did not prove access is checked before the limit                            | fixed: a limited user gets 404 for an unknown connection id                                |
| 4   | low      | The redaction test swapped three of the plan's strings for longer ones                      | fixed: both the plan's strings and the longer ones are listed                              |
| 5   | low      | A fine-tuned model id `ft:...::A1b2C3d4` is replaced whole                                  | accepted, plan Assumptions                                                                 |
| 6   | note     | `.` and `:` in the run pull nearby punctuation into a replacement                           | accepted, plan Assumptions                                                                 |
| 7   | note     | During the deploy old and new instances count different keys (3+3 tests, 2+2 turns briefly) | accepted, plan Assumptions                                                                 |
| 8   | note     | The script needs Redis 5 or later                                                           | noted in `packages/shared/AGENTS.md`                                                       |
