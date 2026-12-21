# A history request cut by a teardown is not "unanswered"

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Done criterion as the item states it: 3 consecutive green `verify` jobs on the final commit via `workflow_dispatch`, run ids recorded, no failed attempt and no re-run; the 40 local runs are extra evidence. 2. The hourly cap is never loosened: a slot spent by a cut request stays spent; say so in Side effects; no refund code. 3. The new tests must not leak (nothing queued, no pending key left that another test reads). 4. Docs: the 47 feature line in `.specs/STATE.md` with no new AD." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** sent at aa11c56 - fresh reviewer sub-agent on `72478ac..aa11c56`; verdict not ready: 2 high (an operator stop or logout asked the other form on the closed socket and could end as `failed`; a local `dump.rdb` committed), 2 medium (no cut check on the re-run path before its wait was registered; a failed hand-back was silent), 2 low (L7 wording broader than the code; a doc comment moved off `PendingAnswers`)
**Fix pass:** done - `askAlt` never asks when the socket is closed, whatever the hand-back mode (criterion 5 tests for stop and logout with a 60 s timeout assert one request and an immediate `timeout`); `dump.rdb` removed and ignored; cut checks after the pending-key read and once the wait is registered; a failed hand-back logs `history hand-back failed`; the hand-back delay is the option `handBackMs` (default 5 s) so tests run in 300 ms; L7 and its Must-never row narrowed; doc comment moved back
**Side effects check:** all rows of `docs/side-effects.md` walked against `72478ac..HEAD` - applied: queue or job (`wa-history-<numberId>` payload gains the gateway-only `asked`, no schema change), log line (`history request handed back after a cut`, job id and `asked` only), docs, deploy; no route, table, migration, realtime, env var, copy, screen, dependency or paid service touched; WhatsApp behaviour: asks only get fewer, README step 10 holds; decisions: none new (AD-045 holds)
**Docs check:** re-read `apps/wa-gateway/AGENTS.md`, `docs/architecture.md` (history paragraph, queues table), `docs/patterns/testing.md` - gateway AGENTS.md rule line added for 47; `.specs/STATE.md` feature line added; nothing else was false
**CI runs (criterion 4):** met at d667197, CI retry untouched - 40 local runs of `history.test.ts`, 20 of them with three CPU-bound processes on 4 cores: 0 failed; `workflow_dispatch` runs [50869426085](https://github.com/renatodts/SuperBaileys/actions/runs/50869426085), [50869439884](https://github.com/renatodts/SuperBaileys/actions/runs/50869439884), [50869453777](https://github.com/renatodts/SuperBaileys/actions/runs/50869453777): `verify` and `e2e` green on attempt 1 in all three. Later commits touch only this plan
**Break the plan:** round 1 - critical: 0 - high: 1 - medium: 3 - low: 3. H1 a cut request asked again (3rd ask) once its pending key expired before the next run: the forms already asked are now stored on the job (`asked`, criterion 2) and a run with both asked and the time out ends as `timeout` unasked; M2 a real answer that arrived with the cut was dropped: hand back only when no answer came, and `askAlt` returns a late first answer instead of null when the pacing refuses the second ask; M3 a re-run never asked the other form: a run with `asked: 1` asks only the other form (criterion 2); M4 a socket drop and reconnect inside one Session was not covered: a closed socket also counts as a cut (criterion 1, own test); L5 a slot of the hourly cap spent by a cut request stays spent (accepted, Side effects); L6 `teardown` now lets the in-flight history job settle, at most 1 s, before closing its worker, so the hand-back reaches Redis; L7 an operator stop or a logout keeps the old end (`timeout`), so a request waiting at that moment is not kept (criterion 5); a job handed back earlier by a drop waits for the number like any job queued while it is closed

## Problem

Backlog item `flaky-history-timeout`. The gateway test `apps/wa-gateway/test/history.test.ts`
"times out after both forms go unanswered, and never asks a third time" failed once in CI (run
50773696707, attempt 1, job `verify`): 46 ms after it started, `publisher.history` already held one
batch while the fake socket had received no request at all. The batch was not this test's.

Cause, reproduced with a throwaway test: when a session tears down (stop, lock lost, socket
closed) while an on-demand history job waits for its answer, `teardown` ends every wait through
`PendingAnswers.clear()`, which resolves it with `null`, the same value as a real timeout. The job
then goes on as if WhatsApp never answered: it skips the other form (the session is closed),
deletes the pending key and publishes `outcome: 'timeout'`. A job that had not yet registered its
wait when the teardown ran keeps going on the closed session and publishes `timeout` up to
`timeoutMs` later. In the tests the session of the previous test is stopped in `afterEach`, so that
late batch lands in the next test's `publisher.history` whenever it arrives after the reset. In CI
order: "a re-run within the timeout" passed in 38 ms on a leaked batch (its own wait is about
360 ms), and its own cut job published `timeout` about 400 ms after it began, just after the reset
of the 375 ms test that followed, so inside "times out after both forms".

The same path is a real product bug: every gateway restart, deploy, lock move or socket drop turns
each request in flight into "the phone did not answer" on the Numbers progress block and the
conversation, without the second ask under the other form, and frees the pending key, so the next
request asks WhatsApp again before the first ask's time is out. When this ships, a request cut by
a teardown or a socket drop publishes nothing and goes back to the queue with the forms it already
asked; whoever holds the number next finishes it: it waits out what is left of the first ask's
time, asks only the forms not yet asked, and never asks a form twice. An operator stop or a logout
ends the request as `timeout`, as before.

## Must never

| Must never                                                      | Mechanism                                                                                                                                                                                                                                               | Criterion |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A cut request is published as `timeout` or `failed`             | `historyCut(epoch)`: `historyEpoch` (bumped by `teardown`) changed or the socket is closed; checked after every await of `processHistory`; a cut hands back                                                                                             | 1         |
| A form of a cut request is asked twice, or a third ask happens  | `handBack` stores `asked` (forms sent) on the job; the next run asks only what is left, and with both asked and the time out publishes `timeout` without asking                                                                                         | 2         |
| A cut request never sent to WhatsApp is lost or never asked     | the cut is checked before the pending key is written and in the ask's `catch` (key deleted), so the job comes back with `asked: 0` and asks as a fresh request                                                                                          | 3         |
| A real answer that came with the cut is dropped                 | the hand-back happens only when the wait ended with no answer                                                                                                                                                                                           | 1         |
| The hand-back loses the job when Redis or the worker is gone    | `teardown` lets the in-flight job settle (at most 1 s) before closing the worker; `updateData`/`moveToDelayed` errors leave the job active for the stalled check                                                                                        | 1         |
| A request waiting at an operator stop or logout stays queued    | `stop('stopped')` and `logout()` turn the hand-back off and the other form is not asked on the closed socket: the request ends as `timeout`, as before (a job handed back earlier by a drop waits for the number, as the closed-socket path does today) | 5         |
| Pacing or the hourly cap change                                 | nothing in `HistoryPacer`, its options or the defaults changes (AD-045); a slot spent by a cut request stays spent                                                                                                                                      | 2         |
| The test becomes green by a retry, a longer sleep or a CI retry | the fix is in the gateway; the test that failed is unchanged; no CI retry setting is touched                                                                                                                                                            | 4         |

## External behavior

| Behavior relied on                                                                                                     | Verified by | Evidence                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `job.moveToDelayed(ts, token)` then throwing `DelayedError` leaves the job delayed, not failed or completed            | code        | already used by `processHistory` for a closed socket and for pacing waits (26-history-sync)                            |
| A worker built on a shared `connection` does not close that connection on `close(true)`, so `moveToDelayed` still runs | test        | criterion 1's test (the job comes back on the next session after the 5 s delay); break-the-plan script on BullMQ 6.9.0 |
| An active job whose worker is gone returns to wait through the stalled check                                           | doc         | BullMQ docs "Stalled Jobs"; only the fallback when `moveToDelayed` throws                                              |

## Shape

Changes `apps/wa-gateway/src/session.ts` (`processHistory`, `askAlt`, `historyCut`, `handBack`,
`teardown`, `stop`, `logout`) and adds `askedOf` to `apps/wa-gateway/src/history.ts`. The job
payload gains an optional `asked` (0, 1 or 2) written only by the gateway through `job.updateData`;
the shared schema does not change (zod drops the field when parsing). No queue, table, route, env
var or text changes.

1. `teardown()` - `historyEpoch += 1`, `pendingHistory.clear()`, waits up to 1 s for the in-flight history job, then closes the workers
2. `processHistory` - `asked = askedOf(job.data)`; with both forms asked and no live pending key: `timeout`, no ask; with `asked: 0` and no key: pacing, ask the main form (as today); with a live key: wait the rest; then the other form only when one form was sent
3. `askAlt` - returns `{chat, sent}`; a late first answer is returned when the pacing refuses the ask or a cut comes
4. `handBack(job, token, asked)` - logs `history request handed back after a cut` (job id, `asked`), `updateData`, `moveToDelayed(now + handBackMs)` (option, default 5 s; a failure logs `history hand-back failed`), throws `DelayedError`

## Surface

None - nothing consumed outside changes. Fewer `wa.history.batch` events with `outcome: 'timeout'`
reach the worker; the ones that remain are real timeouts.

## Landing

- Nothing in this change is hard to reverse

## Side effects

| Item               | Applies? | Where                                                                                                                                                                        |
| ------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue or job       | yes      | `wa-history-<numberId>`: same queue; payload gains the gateway-only `asked`; a cut job is delayed instead of completed (criteria 1-3); a cap slot spent by a cut stays spent |
| WhatsApp behaviour | no       | asks only get fewer (no ask from a closed session, no re-ask after a cut); README step 10 still holds                                                                        |
| Log line           | yes      | new info line `history request handed back after a cut` with the job id and `asked` (no phone, no content)                                                                   |
| Docs               | yes      | `.specs/STATE.md` feature line for 47; AD-045 holds unchanged (no new AD); doc map re-read for the gateway                                                                   |
| Deploy             | yes      | the `main` run after the merge: `verify`, `e2e`, `deploy`                                                                                                                    |

## Criteria

### S1: a cut never reports a request, and finishing it never asks a form twice (P1)

1. WHEN a session tears down (shutdown, lock lost, dead socket) or its socket drops while an on-demand history job waits with no answer THEN the system SHALL publish no `wa.history.batch` for it and SHALL put the job back on the number's queue
   - ask sent, `stop('shutdown')` → no batch within 300 ms, the pending key is still set; socket closed during the wait → no batch after the timeout
2. WHEN the job runs again THEN the system SHALL ask only the forms not asked before the cut, after the rest of the first ask's time, and SHALL publish `timeout` without asking when both forms were asked and the time is out
   - next session after a shutdown → one request, under the other form, then `timeout`; reconnect after a drop → the other form is asked and its answer is `received`; `asked: 2` with no pending key → `timeout`, zero requests
3. WHEN the cut happens before the ask was sent THEN no pending key SHALL be left, so the next run asks as a fresh request
4. The test "times out after both forms go unanswered, and never asks a third time" SHALL pass in every run: 40 local runs of `history.test.ts` (half with the CPU loaded) and 3 consecutive `workflow_dispatch` runs of CI with `verify` green on the final commit, with no CI retry change
5. WHEN an operator stops a number or logs it out while a request waits THEN the system SHALL end the request as `timeout`, as before this feature
   - `stop('stopped')` during the wait → one `timeout` batch
