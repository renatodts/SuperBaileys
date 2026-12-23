verified_sha: 5b9bd9fc0a42343f28ea838ecc0a5599f1748f5b
fix_pass_sha: f95b5c36a71b8a923a3a837b2442db676cb2ee52

# Review of 75-queue-bot

**Verdict: needs a fix pass: one high problem and four low ones.** The bot of a queue can write its opening question to a
customer who has already asked for a person, which breaks the second `## Must never` row. The rest holds: which bot answers, no
endless loop, no mass message on saving a queue, one run per entry, tenant isolation, and companies with no queue bot.

How it was checked: the 15 criteria, the answers and conditions, and every `## Must never` row read against the code, with every
place that writes the owner, the hold or `queue_bot_at` (`setOwner`, `endRun`, `takeBack`, `giveNext`, the member removal, the
merge, the phone, the reopening) and every use of `trigger` and `bot_agent_id`. Throwaway cases over a fresh database with the
helpers of `packages/db/test/queue-bot.test.ts` (deleted afterwards), among them 12 rounds of concurrent job, customer message,
sweep and one of change of the queue's bot, bot switched off or transfer, and 10 rounds with the queue deleted. The author's
`queue-bot.test.ts` was run (32 pass). The two screenshots were looked at; they predate the new layout of the transfer dialog,
which was only read. The full suites, build and browser specs were not run. Migration, `SECURITY DEFINER` function, lock order,
merge, worker wiring, panel and docs were read, not run apart from what the cases above exercise.

## Findings

1. **High. A customer who asks for a person while the entry waits gets the queue's bot anyway** (`## Must never` row 2;
   criterion 6). `botOnEnter` in `packages/db/src/bot.ts` starts the run with an empty input and never reads what the customer
   wrote since the entry. `botOnInbound` drops that message in three cases: the bot answers after some minutes (`if (entry)
   return none()`), it answers outside hours and it is still inside them, or the message came in WhatsApp's offline batch.
   - Probe: Triage sends the customer to Sales; they write `atendente`, a handoff word of the Sales bot; then the entry is due.
   - Result: after 10 min, **"Which product?"**; at the end of the business hours, **"Which product?"**; with the message
     delivered as `offline` and a bot that always answers, **"Which product?"** at the next sweep. After a person's transfer,
     "I want an attendant" followed by "please", the same.
   - Expected: what the number's bot does today. The same words before its timer give "Right, I'll call an attendant.", because
     `botOnTimeout` reads every customer message since the trigger (33-bot-fixes-reports criterion 2). Here, every one since
     `queue_bot_at`, whichever came last; or the entry becomes a hold when the word arrives.
   - No test covers it: the after-minutes one only writes "hi?".

2. **Low. A `bot.enter` job that was already queued ignores the 24 h limit** (`## Must never` row 5; criterion 5). The limit is
   only in `queueEntriesDue` (`packages/db/src/queue-bot.ts`); `botOnEnter` checks that the entry is due, not that it is late.
   It needs the worker to stop between the sweep queueing the job and the job running, or during its retries.
   - Probe: the job of a fresh entry runs 30 h later.
   - Result: **"Which product?"** is sent, while the sweep at that same moment finds nothing due. Expected: nothing until they write.

3. **Low. The transfer dialog promises a bot where none will answer** (criteria 12, 13; the condition on what the dialog says).
   `apps/web/app/inbox.tsx` shows `queueBotText` for every queue whose bot is on, whatever the conversation is. A group can be
   transferred to a queue, and there `entryAfterMove` always says no. The same for a conversation with the bot switched off, a
   contact marked "Do not use bot", and the queue whose bot is talking now.
   - Probe: read, not run: `moveTo` filters by company and current queue only; `entryAfterMove` refuses each of those cases.
   - Result: "The bot X will answer the customer until someone takes over", then nobody writes and the conversation waits held.
   - Expected: no such line, at least in a group and where the bot is off, which the screen already knows (`isGroup`, `detail.bot`).

4. **Low. The history line of the limit says something false** (criterion 11). `queueBotLimit` in
   `apps/web/lib/i18n/en/bots.ts` and `pt/bots.ts` reads "The bot of this queue already answered 3 times in 24 hours", but
   `entryAfterRun` counts the runs of the bots of **all** queues in the conversation.
   - Probe: the author's own test "two bots passing the customer to each other stop at three runs".
   - Result: the line names Support, whose bot answered once; the Sales one answered twice. Expected: "queue bots already
     answered 3 times", as the user guide says. The comment on `queueBotLimit` in `apps/web/lib/types.ts` has the same mistake.

5. **Low. A flow reached through "continue in another flow" is started again by its own transfer** (criterion 10). `entryAfterRun`
   compares the queue's bot with `run.agentId`, the flow the run started with, not the one it is in (`state.flowId`).
   - Probe: Triage continues in Seller; Seller asks, then transfers to Sales, whose bot is Seller.
   - Result: "Which product?", "One moment", then **"Which product?"** again by itself; the second transfer stops it.
   - Expected: the customer goes to the people at the first transfer, as when Seller runs directly. Never endless.

## Notes

- Loops: a queue's bot never re-enters by its own transfer, and the count stops two bots at three runs, with or without the
  customer writing. Runs of a person's transfer count in it too, which only makes it stop earlier.
- Races: no deadlock and no error in the 22 rounds. After a deleted queue the conversation always ended waiting, held, with no
  entry. `linkable` locks the new flow before the conversations of the old bot, in the order of `setNumberBot`.
- Crash: the job is recognised as retried after a stall too (`wasRetried`), and `resumeRun` repeats the same message ids.
- Isolation: `queue_bot_entries()` returns ids of active companies only, has a fixed `search_path`, is revoked from everybody and
  granted to the app role; both references are composite; each company is then read under its own context.
- Bots that answer outside hours write to everybody who entered in the last 24 h when the hours end, and at the next sweep if the
  bot's rule is changed to "always" meanwhile. The first is criterion 5; the second follows from it. Neither comes from saving the queue.
- `docs/architecture.md` and AD-095 say that a customer who writes first starts the bot at once; that is true only of a bot that
  answers always, or outside hours when it is outside them. The plan and the code agree with each other.
- The dialog also promises an answer when the customer was silent for a day; the bot then starts only when they write (criterion 5).
- `GET /queues` returns `entryMode` and `entryMinutes` in `bot`, more than door 3 says; the dialog needs them.
