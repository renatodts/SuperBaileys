verified_sha: 238b2f9625d55673f213a40cc09fa4c946432440

# Review: 12 bot after resolve

**Verdict: passes, with one low-severity finding.** The request ("When resolving a conversation, ask whether to turn the bot on and (remember the default). And then on the contact, the option there on the side to change the bot options." (translated)) is built. Resolve asks "Let the bot answer when the customer comes back?" with Yes / No / Cancel and "Remember my choice". A remembered choice is applied without asking. The chat's contact panel shows "Bot in this conversation" and "When resolving" under "Don't use bot". Q1-Q4 hold, and so do the three PO conditions, except for a one-second gap in condition 2 (finding F1).

How I checked:

- I read the diff ed8a53e..238b2f9 (nothing uncommitted) against every criterion, every Must never row and every Answer.
- I ran api, worker and web and drove them with Playwright at 1440x900 and 390x844. The only conversation in the data is resolved, so I **stubbed in the browser** `GET /conversations/:id` (status open, owned by Ana, `canAct.resolve`, with `bot.off`, `available` and `contactDisabled` varied) and stubbed `POST /resolve`, `PUT /bot` and `PATCH /me/preferences`. No write reached the app's data. Logging in creates a session row.
- One backend probe: a throwaway vitest file in /tmp/rv12/probe, run against its own test database (`createTestDatabase`).

## Findings

- **F1. A phone message typed within the same second after "Yes" does not close the 2 h window, so the bot greets the customer anyway (PO condition 2, criterion 3).**
  - Cause: `windowOpen` compares `messages.created_at > bot_since`. A phone message's `created_at` is its WhatsApp timestamp, in whole seconds (`ingestInbound` stores `createdAt: at`), while `bot_since` is a millisecond `new Date()`.
  - Probe (/tmp/rv12/probe/phone.test.ts):
    1. Customer "hi", then take, attendant reply, and `resolveConversation(..., {bot: true})` at ms 600-800 of a second.
    2. 50 ms later, a phone message (`fromMe: true`, `timestamp = floor(now/1000)`) is ingested and run through `botOnInbound`.
    3. The customer writes "hi?".
  - Returned: `botSince 20:40:20.735Z`, phone `createdAt 20:40:20.000Z`, `sends: ["Olá, Bia!\n\nEscolha:..."]`, conversation `open` / owner `bot`. The run started, although the phone message was typed and stored after `bot_since`.
  - The gap is at most about 1 s (more if the phone's message reaches the server late).

No capture tables: `.specs/features/12-bot-resolve/captures/` does not exist. The plan says "no binding capture; the request is text", so there are no `differs` rows.

## Notes

- Criterion 1 / PO condition 1: verified in the browser. `available: false` → `POST /resolve {}` with no dialog. `off` + `contactDisabled` → `{}` with no dialog.
- Criterion 1: verified in the browser at both sizes. The dialog shows the question, "Remember my choice", Yes, No, Cancel. It fits at 390 wide (356x172).
- Criterion 5a: verified. With `bot.off`, the dialog adds "The bot is off in this conversation." even after "Always turn the bot on" was chosen.
- Criterion 5: verified in the browser. "Always turn the bot on" in the panel sends PATCH `{botOnResolve:"on"}`, then Resolve sends `{bot:true}` with no dialog. Yes + Remember sends resolve, then PATCH `on`.
- Criterion 9: verified. Escape sends nothing and closes the dialog.
- Criterion 10: verified. A 500 on resolve closes the dialog, shows "Something went wrong. Try again." and sends no PATCH.
- Criteria 12 and 14: verified. The switch sends PUT `{on:false}`. On a 500 it returns to on and shows "Couldn't save.".
- Criterion 12a: verified. "An attendant has this conversation." shows when the conversation is user-owned.
- Criterion 13: verified. On /contacts/:id only "Don't use bot" shows; there is no "Bot in this conversation" or "When resolving".
- Criterion 16: verified. The timeline shows "Ana turned the bot on in this conversation" and "Ana turned the bot off in this conversation".
- Criterion 15 (realtime): read, not exercised live, because it would need a real write. `ownership()` publishes `conversation` for resolve and for PUT /bot. `Inbox.onEvent` refreshes the selected chat, and `ConversationBot` re-syncs from `bot.off`.
- Must never row 1 holds only on the client. Server-side, `resolve {bot:true}` clears `bot_off` unconditionally. If Resolve is pressed while a colleague's switch-off has not yet arrived by realtime (SSE gap or reconnect), a remembered "on" silently undoes the colleague's "No" (the case break H2 closed).
- Criterion 12a lists only three reasons. In Renato's own premise (waiting/none, attendant replied 1 h ago, not resolved) and with `bot_hold` set after a phone message or a `customer_asked` end, the switch shows on, no line appears, and the bot stays silent. This is a spec gap, not a deviation.
- Must never row 1: bot texts already enqueued to BullMQ before a switch-off are still sent; only the retry path cancels them. This is the same as 11-bot's human takeover race.
- `history()` now stamps `clock_timestamp()` for every history event (take/transfer/release/resolve too), not only the new ones. This is harmless for ordering, but it is a change outside the feature.
- The Inbox reads `me.preferences.botOnResolve` once at mount. A change made in another tab is not seen until reload, so a stale "on"/"off" or "ask" is applied.
- In the dialog the DOM order is Cancel, No, Yes and the display order is Yes, No, Cancel (left-aligned), so Tab reaches Cancel first. The `.resolve-bot .row-actions { justify-content: flex-end }` rule has no visible effect.
- The "When resolving" select is changed optimistically, before the response arrives (criterion 14 says "after the response"). It reverts on error.
- Every "Yes" resolve, including one applied from a remembered "on", adds "turned the bot on in this conversation" to the timeline, even when the bot was never off. This is per criterion 2, but noisy.
- When the api dev server starts it logs "migrations applied". The dev DB already held `bot_since` values from the builder's run.

## Fix pass

- F1 fixed in `packages/db/src/bot.ts` `windowOpen`: attendant messages compare with `bot_since` exactly; phone messages (WhatsApp whole-second times) compare with `bot_since` rounded down to the second, inclusive. The db test "a phone message after Yes closes the 2 h window again" now sends the phone message in the same second as the resolve.
- Notes left for later are in the STATE.md backlog ("Bot phase 2").
