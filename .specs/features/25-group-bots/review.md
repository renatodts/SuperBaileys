verified_sha: 0c208476976ecc13b25bf7f3bbb581e1c770e9bd
fix_pass_sha: 9a7a5507e0db88ba63cf2b4f486eaf9293454135

# Review: 25-group-bots (bots in WhatsApp groups)

**Verdict: changes needed.** Most of the feature is built: the per-group flow picker, mention and keyword entry, the participant rule, follow-ups from the run's participant only, quoted replies, the limits, the loop guard, the 100 calls a day AI cap, no CRM in groups, the participant-only AI context, the settings route and the panel at both sizes. Three things are wrong, and a probe confirmed each one:

1. A call left waiting by one run is resolved away by the next run. This breaks a `## Must never` row and the replies to Q3 and Q8.
2. A run whose participant answered after the bot's last message still resolves the group (criterion 19 S3, Q8).
3. The 2 h human window is not counted from the group's `bot_since` (criterion 16).

Scope checked: every commit `6dbc2af..HEAD` (4 commits). The only uncommitted change is the `**Review:**` header line in `plan.md`.

How it was checked:

- I read the request, the PO approval conditions and every reply in `## Answers` sentence by sentence against the code.
- I read `packages/db/src/group-bots.ts`, the `bot.ts` and `bot-ai.ts` diffs (`endRun`, `endRunsWhere`, `groupOnInbound`, `retryConsumed`, `requeueAi`, `counterpartOf`, `turnTools`), `ingestInbound`'s group status rule, the worker's `deliverBot` and `enqueueSend`, the api route, the web panel, the migrations, the README and AD-044.
- Probes went in a throwaway db test that has since been deleted. Each one ran on the fresh per-file database that `createTestDatabase` makes. A copy is in `/tmp/gb-scratch/zz-review-probe.test.ts`.
- For the browser run I used `E2E_SKIP_BUILD=1 pnpm e2e -g "group"`, in the e2e's own compose project, which it removes afterwards. The api and web builds are newer than the last source change. I added a throwaway spec (since removed; copy in `/tmp/gb-scratch/zz-review-shots.spec.ts`) that took screenshots at 1280x800 and 390x844 into `/tmp/gb-scratch/`. All 8 tests passed: the 6 existing group tests plus the throwaway spec in each project. No data of a running app was touched, because nothing else was running.

## Design captures

`.specs/features/25-group-bots/captures/` does not exist, and the plan cites no capture. There was nothing to inventory. The panel seen in the browser was checked against the wording of criterion 26 instead:

| Criterion 26 item                                                                          | 1280x800                                                                                       | 390x844                                                           |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| "Bot in the group" section in the group panel                                              | same (between description and Participants)                                                    | same                                                              |
| Flow picker, "None" by default                                                             | same                                                                                           | same                                                              |
| Keywords field                                                                             | same ("Keywords (optional)", placeholder "price, hours")                                       | same                                                              |
| "Everyone" / "Only these participants" / "Everyone except these" with participants to tick | same (list shows only when the mode is not All)                                                | same                                                              |
| Note that the flow does not read or save CRM data                                          | same                                                                                           | same                                                              |
| "Save"; "Saved." only after 200; api error text otherwise                                  | same (keyword "a" → "Check the group's bot: up to 10 keywords, with 2 to 40 characters each.") | same                                                              |
| Fits the window                                                                            | same (section 323 px wide; page scrollWidth 1280)                                              | same (section 336 px wide; scrollWidth 390, no horizontal scroll) |
| Read-only flow name for a member without the right                                         | not seen in browser; code renders `groupBotLine`                                               | not seen                                                          |

## Findings

### F1. A call left waiting by one run is resolved away by the next run (Must never "A call to the business is silently lost"; Q3, Q8; criterion 19 S3)

`pendingCall` (`packages/db/src/group-bots.ts`) looks for calls only after "the business last spoke" before the run started. It counts the bot's own messages as the business speaking. So when one run ends with the group waiting because of Bruno's call, the next run (started by a keyword while the group is waiting, which the entry rule allows) takes the previous bot's last message as its floor. Bruno's call is no longer seen, and the group resolves.

Probe (db test, fresh database):

- Input: setup with keyword `preço`. Ana sends `@loja` (mention), which starts run 1. Bruno sends `@loja me ajuda` (mention, ignored). Ana sends `12345`, which ends run 1. Carla sends `qual o preço?`, which starts run 2. Carla sends `999`, which ends run 2.
- Returned: `{"afterRun1":"waiting","run2Sends":1,"final":"resolved","runs":[["111111111111111@lid","end"],["333333333333333@lid","end"]]}`. Bruno's unanswered call leaves the waiting queue with nobody having answered it.

### F2. The participant's last answer after the bot's last message does not keep the group waiting (criterion 19 S3, Q8, break H1)

Criterion 19 S3 says the group is resolved only if, among other things, "the run's participant wrote nothing after the bot's last message". `endRun` checks only `pendingCall`, so this second condition is never tested. A flow whose `end` step has no text resolves the group right after the participant answers, even though nobody read that answer.

Probe (db test, fresh database):

- Input: flow `q` (question "What is the order?", save to var) → `fim` (`type: 'end'`, no text). Ana sends `@loja`, and the bot asks. Ana sends `12345`.
- Returned: `{"sends":0,"status":"resolved","end":"end"}`. The expected status is `waiting`.

### F3. The 2 h human window is not counted from the group's `bot_since` (criterion 16)

`humanWindowOpen` (`packages/db/src/bot.ts`) uses `c.botSince`, which is `conversations.bot_since` (12-bot-resolve, set only by the 1:1 bot switch, which groups refuse). It does not use `wa_groups.bot_since`. A phone or attendant message from before the admin picked the flow therefore still blocks the bot for 2 hours. Criterion 16 says the window is "counted after `bot_since`". This refuses what should pass.

Probe (db test, fresh database):

- Input: a phone message in the group is moved to 30 min ago, and `wa_groups.bot_since` is set to 10 min ago. Ana then sends `@loja` (mention).
- Returned: `{"sends":0,"runs":0}`. The expected result is 1 send and 1 run.

## Notes

- Fix idea for F1: take the "business last spoke" floor from user and phone messages and resolve events only, not from bot messages. F2 needs the participant check from criterion 19 in `endRun`'s group branch. F3 needs `g.botSince` passed to `humanWindowOpen`.
- The plan's criteria numbers repeat (7 twice, 19-23 twice). The replies in `## Answers` and the Must-never table cite 30-33, which do not exist. Code comments cite those numbers too, so traceability is ambiguous.
- `messagesLeft` (20 bot messages an hour) also counts failed or cancelled bot messages. That is conservative, and only a note.
- Loop guard: a person who sends three quick split messages within 3 s of a bot message would end the run as `loop` with the hold. This is unlikely with human reading time. Not probed.
- `setGroupBot` locks `wa_groups` and then the conversation (via `saveGroupBot`). `groupOnInbound` locks the conversation and only reads `wa_groups` without a lock, so I saw no deadlock. The lock order is still the reverse of the inbound path. Note only.
- The panel's explanatory line says the bot answers "when the number is mentioned" and does not mention keywords. Minor copy.
- An inactive flow can be picked (it is shown as "(off)"). It then never answers, because the entry rule requires `active`. This matches criterion 3, but nothing in the panel warns about it.
- The HTTP 400 check runs before the 404 and 403 checks, so a member without the right who sends a malformed body gets 400 rather than 403. Not wrong per the Surface table.
- `.specs/STATE.md` says 25-group-bots was "delivered through a pull request" and that `review.md` records its gates. No PR exists from this branch yet (no push was done).
- AD-044, the README group-bot paragraph and real-phone step 9 (criterion 28), and the audit sentence `group.bot` are present. No new log line carries text (criterion 23 S4): neither the db nor the api diff adds a log line, and the worker is unchanged.
- `pnpm --filter @superbaileys/db test test/group-bots.test.ts`: 29 of 29 pass. The existing criterion 16 test passes only because `conversations.bot_since` is null (F3).
