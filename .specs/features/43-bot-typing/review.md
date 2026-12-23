verified_sha: ab6eaaacfd7d7832b5229b10fe9a77fc342292ed

# Review: 43-bot-typing ("Simulate an attendant")

**Verdict: changes requested (two `differs`, no behaviour bug confirmed).** The engine work (planning, guard, cancel paths, presence, counting, panel lines) does what the request, the Ingest refinement and the PO proxy's Answers ask, and every `## Must never` row holds on the paths read. Two things differ from the approved plan: the docs commit deleted the plan's body, and the `paused` presence on cancel (Answers: "Optional, taken") was never built.

Scope: `git diff de6b95b..HEAD` (4665970, b029441, ab6eaaa); nothing uncommitted. The spec was read from `git show 4665970:.specs/features/43-bot-typing/plan.md`, because HEAD no longer has it (finding 1). `packages/db/test/bot-say.test.ts`: 22/22 passed at this sha.

## Findings

1. **differs - the approved plan's body was deleted in HEAD.** Commit ab6eaaa ("docs: Simulate an attendant in README…") cut `.specs/features/43-bot-typing/plan.md` from 261 lines to 9. Only the header lines are left (Approved, Break the plan, Side effects check, Docs check). Problem, Must never, External behavior, Shape, Surface, Landing, Side effects, Criteria, Out of scope, Assumptions, `## Answers` and Sources are all gone. Evidence: `git show ab6eaaa --stat` shows `plan.md | 256 +----`, and `wc -l` gives 9 at HEAD and 261 at 4665970/b029441. The plan's own header and AD-059 cite criteria 3a, 6a-6c, 9, 10 and 12a, and PO Q1-Q6, that no longer exist in the repository. The fix pass and later features (the Builder catalog) would read a spec with no criteria. Restore the body from 4665970.
2. **differs - no `paused` presence after a cancel.** The `## Answers` say: "Optional, taken: on cancel send presence `paused` (never `available`) - criterion 13". Criterion 13 says: "`composing`, or `paused` after a cancel". AD-059 also claims states `composing`/`paused`. But nothing ever queues `paused`:
   - `botSayStep` always returns `presence: null` on `cancelled`.
   - `cancelSays` (called from `setOwner`, `endRun` and the phone path) queues nothing.
   - `processBotSay` hard-codes `state: 'composing'`.
   - `grep -rn "'paused'" apps packages` (outside tests) finds it only in the type/schema (`socket.ts:38`, `shared/src/wa.ts:582`) and in unrelated history code.

   Effect: when a person assumes during "typing", the customer's phone keeps showing "typing…" for up to about 10 s after the cancel.

## Notes

- Request/Ingest vs build: the switch is on the flow agent only. The Ingest said "in the flow and in the AI agent", but PO Q1 bound "(a), on the flow agent only… one switch covers both flow steps and AI answers". `simulationOf` applies it to AI answers through `applyTurn`, so this matches.
- Q2 is met: off by default, whole seconds 1..120, default 3..12 (migration 0037 CHECK, `validReplyDelay`, `updateAgent` 422 `invalid_reply_delay`, `botErrorText`).
- Q3 is met: 50 ms/char within 1.5..15 s, next message 1..2 s plus its own typing (`planSays`, `typingMs`).
- Q4 is met: "Not sent: the bot stopped in this conversation" for `bot_cancelled`/`bot_expired`. The countdown never goes below 0:00: `botSayLabel` floors at 0:01, then shows "Bot typing…", then the pending label.
- Q5/Q6 rows hold: 3a (a turn counts its joined count; `messagesLeft` uses distinct `turnId`), 3b (only `i === 0` quotes), 5a/6b (idle and AI delays add the planned time), 6a (flow step consumes nothing while the run has planned messages), 6c (keyword cancels, then plans the handoff), 12a (`bot_expired` past 10 min).
- Must never "bot message after a person took over": `setOwner` (take, transfer, release, resolve, panel reply), `endRun` on `human`/`conversation_off`/`agent_off`, `endRunForConversationOff`, the 1:1 and group phone paths, and the guard at both steps (owner user, `bot_off`, person/phone message after `plannedAt`, agent inactive or unlinked, contact "Don't use bot", group left or relinked) all cancel.
- Remaining window: between `botSayStep`'s commit and `enqueueSend`/`markSayQueued`, a takeover can no longer stop that send. This is the same few-ms window the immediate path always had. The bubble shows "Not sent" until the gateway's `sent` update moves it to sent (`advanceTo` ranks `failed` as 0).
- Must never "sent twice / lost": the send step queues with `clientMessageId` (the wa-send jobId) before marking `queued`. `retryConsumed` re-plans unqueued planned messages with the same `bot-say-*` ids and re-sends queued ones under the same id. Bounded by AD-011.
- If a `bot.say` send job is lost while workers stay up, the message stays `pending` with the plain pending label, and 6a swallows customer answers at flow steps until it is 10 min overdue. Nothing expires it before then except a new turn or a cancel.
- `latestPlannedDue` expires overdue messages (`bot_expired`) inside the 6a path, which returns `none()`, so no realtime `message` goes out for that change.
- `contextOf` (bot-ai.ts) has no status filter: a planned message later failed `bot_expired` while the run continues is read by the model as said.
- `storeTexts` sets `lastMessagePreview`/`lastMessageAt` to a planned text at plan time. The conversation list shows a reply the customer has not got yet, and keeps it if it is cancelled.
- If the turn's flow has the switch off while older planned messages of another flow are still pending, the new texts go out at once, ahead of them. No reachable path found: 6a and the AI delay block new turns during the wait, and 6c cancels first.
- A sim turn over 4096 characters that is re-split into its single texts counts as one `turnId` in the group hourly cap, where `counted` (joined pieces) may be 2. Trivial.
- Editor: `simulate` is always sent. Clearing a seconds field and then turning the switch off (fields hidden) makes save fail with the range error.
- The gateway compares the worker-stamped `at` with its own clock (10 s). Clock skew over 10 s between hosts would drop every "typing".
- Screens (criterion 14), `/tmp/shots/bot-typing-chat-{desktop,phone}.png`: cancelled, typing and waiting lines show in the bubble foot at 1280x800 and 390x844 without overflow. The waiting countdown reads "179:57" because the seed plans 3 h ahead, outside the 2-min maximum. That is a seed artifact; the label itself is right.
- Screens (criterion 15), `/tmp/shots/bot-typing-editor-{desktop,phone}.png`: the "Simulate an attendant" switch (a checkbox with `role=switch`), its help text and the "Wait from / to (seconds)" fields show when on, and stack on the phone. Matches.
- "answers in m:ss" counts down to `typingAt`, not to the send, as criterion 14 words it.
- The request's "waiting seconds to 2 minutes, per answer" applies to each turn's first message; later messages of the same turn come 1..2 s apart (PO Q3 accepted).
- README step 11 (indicator on a real phone) is still `blocks go-live`, for Renato, as the approval says.
