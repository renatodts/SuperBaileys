# A history request cut by a teardown is not "unanswered"

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Side effects check:** pending
**Docs check:** pending
**Break the plan:** pending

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
conversation, and frees the pending key, so the next request asks WhatsApp again before the first
ask's time is out. When this ships, a request cut by a teardown publishes nothing and goes back to
the queue; whoever holds the number next runs it again, as a re-run when WhatsApp was already
asked (it waits out the rest, never asks again) and as a fresh request when it was not.

## Must never

| Must never                                                                    | Mechanism                                                                                                                                 | Criterion |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A request cut by a teardown is published as `timeout` or `failed`             | `historyEpoch` (bumped by `teardown`) is compared after every await of `processHistory`; a changed epoch hands the job back (`handBack`) | 1         |
| A cut request asks WhatsApp more than the two asks AD-045 allows              | the pending key of an ask already sent is kept, so the next run is a re-run (no ask); the other form is never asked after a teardown      | 2         |
| A cut request that was never sent to WhatsApp is lost or never asked          | the epoch is checked before the pending key is written, so an unsent request leaves no key and its next run asks as a fresh request      | 3         |
| The hand-back loses the job when Redis or the worker is gone                  | `moveToDelayed` errors are ignored and the job stays active; BullMQ's stalled check moves it back to wait                                 | 1         |
| Pacing or the hourly cap change                                               | nothing in `HistoryPacer`, its options or the defaults changes (AD-045)                                                                    | 2         |
| The test becomes green by retrying, a longer sleep or a CI retry              | the fix is in the gateway; the test that failed is unchanged; no CI retry setting is touched                                              | 4         |

## External behavior

| Behavior relied on                                                                                                     | Verified by | Evidence                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `job.moveToDelayed(ts, token)` then throwing `DelayedError` leaves the job delayed, not failed or completed            | code        | already used by `processHistory` for a closed socket and for pacing waits (26-history-sync)                                |
| A worker built on a shared `connection` does not close that connection on `close(true)`, so `moveToDelayed` still runs | test        | criterion 1's test: the job comes back on the next session after the 5 s delay                                             |
| An active job whose worker is gone returns to wait through the stalled check                                           | doc         | BullMQ docs "Stalled Jobs"; only the fallback when `moveToDelayed` throws                                                  |

## Shape

Only `apps/wa-gateway/src/session.ts` changes: `historyEpoch`, checks in `processHistory` and
`askAlt`, and `handBack(job, token)` (delay 5 s, the same as a closed socket). No queue, payload,
table, route, env var or text changes.

1. `teardown()` - `historyEpoch += 1`, then `pendingHistory.clear()` (as today)
2. `processHistory` - reads the epoch at start; checks it after the pacing read, after `pacer.record` (before the pending key), in the ask's `catch`, after the answer and after `askAlt`
3. `askAlt` - checks it after the pacing read and after `pacer.record`; returns `null` and the caller hands back
4. `handBack` - logs `history request handed back after teardown`, `moveToDelayed(now + 5 s)`, throws `DelayedError`

## Surface

None - nothing consumed outside changes. Fewer `wa.history.batch` events with `outcome: 'timeout'`
reach the worker; the ones that remain are real timeouts.

## Landing

- Nothing in this change is hard to reverse

## Side effects

| Item               | Applies? | Where                                                                                                   |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------- |
| Queue or job       | yes      | `wa-history-<numberId>`: same queue and payload; a cut job is delayed instead of completed (criteria 1-3) |
| WhatsApp behaviour | no       | asks only get fewer (no ask from a closed session, no re-ask after a cut); README step 10 still holds    |
| Log line           | yes      | new info line `history request handed back after teardown` with the job id only (no phone, no content)  |
| Docs               | yes      | `.specs/STATE.md` feature line for 47; AD-045 holds unchanged (no new AD); doc map re-read for the gateway |
| Deploy             | yes      | the `main` run after the merge: `verify`, `e2e`, `deploy`                                               |

## Criteria

### S1: a teardown never reports a request (P1)

1. WHEN a session tears down while an on-demand history job waits for its answer THEN the system SHALL publish no `wa.history.batch` for it and SHALL put the job back on the number's queue
   - ask sent, `stop('shutdown')` → no batch within 300 ms, the pending key is still set
2. WHEN the next session of that number runs a cut job whose ask was already sent THEN it SHALL run it as a re-run: no new ask to WhatsApp, `timeout` once the first ask's time is out, or the answer if it comes
   - new session on the same number → after the 5 s delay one `timeout` batch for that conversation, zero requests on the new socket
3. WHEN the teardown happens before the ask was sent THEN no pending key SHALL be left, so the next run asks as a fresh request
4. The test "times out after both forms go unanswered, and never asks a third time" SHALL pass in every run: 40 local runs of `history.test.ts` (half with the CPU loaded) and 3 `workflow_dispatch` runs of CI, with no CI retry change
