verified_sha: b953e050fb96aaa5ca74936ca77586e7ff67f338
fix_pass_sha: 26a7cff443b9e73a9f7271d2dd2bd0ba3ed34862

# Review: 28-history-progress

**Verdict: changes needed.** Two problems confirmed by probes. In each, the block misstates the sync state for a sync that is still waiting, which is the thing Renato asked to see ("waiting for the hourly cap", "paused"). Everything else matches the request, the ingest refinement, the Answers (Q1-Q4 and the copy review) and the criteria. The queue, the limits and the pacing are unchanged: `waitMs` returns `wait().ms`, and the formula is the same as before.

Scope: `bf9368d..b953e05`. The only uncommitted change is the plan's `Review:` line.

How it was checked:

- Read the request, the ingest note and each quoted reply clause by clause against the diff.
- Read the counter, state and route code, and each Must never row on every path.
- Ran the package tests: db `history-progress` 6/6, api `history-api` 8/8, web `history` 4/4, gateway `history` 18/18, worker `media` 14/14.
- Ran the three new e2e tests at desktop and phone (`E2E_SKIP_BUILD=1`): 6/6 passed.
- Probes are in `/tmp/probe28`. They used a throwaway test database (created and dropped by `createTestDatabase`) and an in-memory fake Redis. No app data was touched.

## Capture inventory

There are no captures: no source binds, and `captures/` is empty. So there are no inventory tables. At 1280x800 and 390x844 the screen was checked only through the e2e tests: the block, its texts and the hidden button are visible at both sizes.

## Findings

1. **A sync held for more than 24 h while the number is disconnected or stopped shows as "Concluída" (or "Nenhum histórico…"), not "Pausada: número desconectado".**
   - Cause: `numbersHistory` reads only conversations with `history_at >= now - 24 h` (`gte(conversations.historyAt, failedSince)`), and applies that to `requested` rows as well as `failed` ones. A `requested` conversation older than 24 h never reaches `staleRequested`, so its job `hist-<id>` is never checked.
   - Why it happens: nothing drains a number's history queue. When the session is not open, the gateway's `processHistory` re-delays the job every 5 s, and a stopped number has no worker at all. So the job stays queued for as long as the number is down.
   - This breaks criterion 5 ("pending ... whose job `hist-<conversationId>` is still in the number's queue", with no 24 h bound) and the state diagram (paused -> running on reconnect). The block says the sync is finished while requests are still waiting for the number to reconnect.
   - Probe `/tmp/probe28/p1.test.ts`. Input: a number with status `disconnected`, one history message, and one conversation `requested` 25 h ago whose job is treated as still queued (all of `staleRequested`).
     - `numbersHistory` returned `{"pendingFresh":0,"staleRequested":[],"failed":0,...}`.
     - `historyProgressOf` returned `{"state":"done","pending":0,"failed":0,...}`.
     - Expected: `paused`, pending 1.

2. **While the button's requests wait for the hourly cap, a second attendant request inside the 15 s interval turns the block back to "Sincronizando…" until the window opens.**
   - Cause: `wa:history-wait:<numberId>` is one key per number, and `processHistory` overwrites it on every delay.
   - Sequence:
     - An admin job is capped and writes `{capped: true, until: window}`.
     - An attendant request goes out (20 < 40).
     - A second attendant request less than 15 s later is delayed by the interval and overwrites the key with `{capped: false}`, TTL about 10 s.
     - After that TTL the key is gone. The admin jobs stay delayed until the window, but the state falls to `running`: no "Em espera", no "Retoma às".
   - This breaks criteria 4 and 13 for the "waiting for the hourly cap" state the request names.
   - Probe `/tmp/probe28/p2.test.ts`: the real `HistoryPacer` on a fake Redis, with the key writes emulated as `session.ts` does them (last write wins, TTL = wait). Input: 20 admin requests 15 s apart from 12:00; at 12:05:01 an admin wait, then attendant requests at +0 s and +5 s. The pacer returned:
     - admin `{"ms":3299000,"capped":true,"cap":20}`
     - attendant 1 `{"ms":0}`
     - attendant 2 `{"ms":10000,"capped":false,"cap":40}`
   - At 12:06:01, with 19 admin requests pending and held until 13:00, `historyProgressOf` returned `{"state":"running","waitCap":null,"nextWindowAt":null,"requestsUsed":21}`. Expected: `waiting`, with `nextWindowAt` 13:00.

There are no `differs` rows (no captures).

## Notes

- Criterion 16: the error text shows only while no progress was ever loaded (`failed && list === null`). After a later refetch fails, the page keeps showing the last data with no error.
- The waiting text is `requestsUsed de waitCap`. `requestsUsed` counts every request of the hour, while the button's cap is 20, so it can read "30 de 20 pedidos" when attendants spent the hour. This follows the approved copy, but it reads oddly.
- `requested` conversations over 24 h old with no job count as neither pending nor failed. That fits Q2's 24 h window, but the literal criterion 5 has no bound.
- Criterion 10: the api never reads `intervalMs` (only `perHour`). This is harmless because nothing displays it.
- Gateway: the display key `set` now runs before `moveToDelayed`. If that Redis write throws, the job fails (`attempts: 1`, `removeOnFail`) and the request is dropped. This is unlikely, since the pacer read on the same connection just succeeded.
- `GET /numbers/history-progress` opens and closes one BullMQ `Queue` per number on every call. That is a cost on a page that refetches every 30 s and on events. It is not a correctness problem.
- The loading text "Carregando…" in the block is not in the approved copy. It matches the page's existing loading text.
- The first e2e test accepts either "Sincronizando…" or "Concluída", so it does not pin the state of the seeded number.
- Must never rows walked:
  - pacing unchanged;
  - counters move only on inserted rows (the repeat path returns null, the conversation row is locked, and history repeats move nothing);
  - the route reads through `scoped`/RLS;
  - only Numbers reacts to `history` (inbox returns early; bots, contacts and sales filter by kind);
  - the route and refetches only read;
  - counters are written in the batch's own transaction, with no rejecting check;
  - the event carries ids only, and there are no new log lines;
  - refetches are throttled to one per 3 s.

  No row is broken except the reverse case in findings 1 and 2: a waiting sync is shown as done or running, not as a failure.
- The migration backfill and the live counter use the same definition (`payload ? 'history'`, distinct conversations). `history_last_at` starts null, as the plan says.
