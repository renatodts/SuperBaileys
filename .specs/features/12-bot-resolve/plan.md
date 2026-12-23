# Bot after resolve: resolving a conversation asks whether the bot may answer when the customer returns, and the chat's contact panel switches the bot for that conversation

**Approved**: 2026-12-20 - product-owner proxy: "I APPROVE with 3 conditions." (1) when no active agent serves the number or the contact is "Don't use bot", Resolve resolves at once sending no `bot`, whatever the remembered choice (criterion 1); (2) after a "Yes", an attendant or phone message stored after `bot_since` closes the 2 h window again (criterion 3); (3) every switch change and every resolve with `bot` publishes realtime `conversation` so another open panel shows the new state (criterion 15) - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** `PATCH /me/preferences` keeps answering `400` for a bad body, as it already did; history events are stamped with `clock_timestamp()` so the `resolve` and `bot_off` events of one request keep their order
**Review:** sent at 28d212a
**Fix pass:** done - 1 finding fixed: a phone message typed in the same second as a "Yes" resolve now closes the 2 h window (phone times are WhatsApp's whole seconds, compared with `bot_since` rounded down). Notes not fixed are listed in review.md and in the STATE.md backlog
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 switching the bot on left `bot_hold` set, so the switch showed on while the bot stayed silent: on clears `bot_hold` too, and the panel says why the bot cannot answer right now (criteria 12, 12a); H2 a remembered "Always turn on" silently undid a colleague's "No": while the bot is off, Resolve always asks and says so (criterion 5a); H3 "Yes" on a bot-owned conversation could leave the 12 h window shut by the run the resolve itself ended: `bot_since` is taken after the run ends and windows count only what ended strictly after it (criterion 3); H4 a retried inbound job could still send pending bot texts after a switch-off: the retry path cancels them `bot_cancelled` when `bot_off` (criterion 7a, Must never row 1). Premise checked in production: agent mode `always`, conversation `waiting`/`none`, last attendant reply 19:07 UTC, no run ever started

## Problem

Renato tested the bot in production on 2026-12-20 and it did not answer: an attendant had replied in
that conversation 1 hour earlier, and 11-bot's re-entry window (criterion 40) keeps the bot out of a
conversation for 2 hours after an attendant's or phone message and 12 hours after a run ended, even
when the conversation was resolved meanwhile. Asked whether resolving should reset those windows,
Renato answered (2026-12-20): "When resolving a conversation, ask whether to turn the bot on and (remember the default). And then on the contact, the option there on the side to change the bot options." (translated)

So: when an attendant resolves a conversation whose number has an active bot, the panel asks "Let the bot answer when the customer comes back?" with "Yes" and "No" and a "Remember my choice" box. "Yes"
lets the bot greet the customer's next message even inside the old windows; "No" switches the bot
off for that conversation until someone switches it on again. A remembered choice is applied without
asking. In the chat's contact panel, beside "Don't use bot", a "Bot in this conversation" switch turns the
bot on or off for this conversation, and an "When resolving" select changes the remembered choice
("Ask", "Always turn the bot on", "Always turn the bot off").

## Must never

| Must never                                                                                     | Mechanism                                                                                                                                                                                                                                                                                                                             | Criteria        |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| The bot answers a conversation an attendant switched off                                       | `conversations.bot_off` is checked by the entry rule, by `bot.timeout` when it fires, by an active run on its next turn (it ends with reason `conversation_off`) and by the inbound retry path (pending bot texts fail `bot_cancelled`); only an attendant clears it, and Resolve never clears it without showing that the bot is off | 4, 5a, 6, 7, 7a |
| The bot answers while a human owns the conversation                                            | unchanged 11-bot rule: the entry rule needs `waiting` / `none` / `bot_hold` false; resolving with "Yes" never sets an owner                                                                                                                                                                                                           | 3               |
| Two auto-responders loop forever                                                               | `bot_since` resets the windows only at an attendant's explicit resolve or switch; `max_messages` and the 10-step limit still apply per run; a run's own `end` never sets `bot_since`                                                                                                                                                  | 3, 12           |
| A resolve is lost or doubled because of the question                                           | the question is asked before the request; one `POST /resolve` carries the answer; "Cancel" (or Escape) resolves nothing                                                                                                                                                                                                               | 9, 10           |
| A user changes another user's remembered choice, or a conversation in a company they can't see | the preference is written only for the session's own user; `PUT /conversations/:id/bot` runs under the tenant scope and answers 404 for an invisible conversation                                                                                                                                                                     | 5, 8            |

## External behavior

None - no third party is touched.

## Shape

The rules live in `packages/db/src/bot.ts` (entry rule, `windowOpen`) and `packages/db/src/inbox.ts`
(`resolveConversation`, new `setConversationBot`, preference), covered by db tests; the web reads
`detail.bot` and `me.preferences.botOnResolve`.

1. attendant presses "Resolve" -> `Chat` (exists) reads the conversation's `bot` field and the user's `botOnResolve` preference: `ask` shows `ResolveDialog` (new); `on`/`off` skip it
2. `ResolveDialog` -> `POST /conversations/:id/resolve {bot}` (exists, gains optional body); with "Remember my choice", `PATCH /me/preferences {botOnResolve}` (exists, gains a field)
3. `resolveConversation` (exists) with `bot: true` sets `bot_off = false` and `bot_since` to a time taken after `setOwner` ended any run; with `bot: false` sets `bot_off = true` and ends nothing more (the resolve already ended any run)
4. `ContactPanel` (exists) with a `conversationId` shows `ConversationBot` (new): switch -> `PUT /conversations/:id/bot` (new) -> `setConversationBot` (new); select -> `PATCH /me/preferences`
5. worker `botOnInbound` / `botOnTimeout` (exist) skip `bot_off`; `windowOpen` (exists) counts only runs ended and human messages after `bot_since`

```mermaid
flowchart LR
    C["Chat Resolve (exists)"] -->|1| D["ResolveDialog (new)"]
    D -->|2| R["POST /conversations/:id/resolve (exists)"]
    D -->|2| P["PATCH /me/preferences (exists)"]
    R -->|3| RC["resolveConversation (exists)"]
    CP["ContactPanel (exists)"] -->|4| CB["ConversationBot (new)"]
    CB --> PB["PUT /conversations/:id/bot (new)"] --> SB["setConversationBot (new)"]
    CB --> P
    W["botOnInbound / botOnTimeout (exist)"] -->|5| WO["windowOpen (exists)"]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| domain      | new end reason `conversation_off` ("bot turned off in the conversation"); history events `bot_on` / `bot_off`                                                      |
| stored data | `conversations.bot_off boolean not null default false`, `conversations.bot_since timestamptz null`, `users.bot_on_resolve` text `ask`/`on`/`off` default `ask`     |
| readers     | `GET /conversations/:id` gains `bot: {available, off, agentName}`; `GET /me` gains `preferences.botOnResolve`; the inbox timeline shows the two new history events |
| shared code | `resolveConversation(tx, id, actor, opts?)` - callers (`grep -rn "resolveConversation(" apps packages`): api route and tests only (criteria 2, 3)                  |

```mermaid
erDiagram
    users ||--o{ conversations : "owns (owner_user_id)"
    conversations ||--o{ bot_runs : "has"
    conversations ||--o{ messages : "has"
```

New: nothing - three columns on existing tables (door 1), no new entity or relation.

Data: `bot_off` and `bot_since` are written by the resolve route and the new switch; `bot_on_resolve`
by `PATCH /me/preferences`. Nothing to backfill (defaults keep today's behavior).

## Surface

| Route                             | In                                     | Out                                                                                  | Status                                                                                 | Who                                  |
| --------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------ |
| `POST /conversations/:id/resolve` | optional body `{bot?: boolean}`        | the conversation, as before                                                          | `200`; `409`/`403` as before; `422` bad body                                           | as before                            |
| `PUT /conversations/:id/bot`      | `{on: boolean}`                        | the conversation                                                                     | `200`; `404` invisible; `422` bad body                                                 | any member who sees the conversation |
| `PATCH /me/preferences`           | `{markReadOnWhatsApp?, botOnResolve?}` | `/me` as before, with `preferences.botOnResolve`                                     | `200`; `401` without a session; `400` empty or bad body (as the route already answers) | the session's user                   |
| `GET /conversations/:id`          | -                                      | gains `bot: {available: boolean, off: boolean, agentName, contactDisabled: boolean}` | `200`; `404` invisible, as before                                                      | as before                            |

## Landing

| One-way door | Literal shape                                                                                                                                                                   | Rejected                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1. Columns   | `conversations.bot_off bool not null default false`, `conversations.bot_since timestamptz null`, `users.bot_on_resolve text not null default 'ask' check in ('ask','on','off')` | reusing `bot_hold` for "off": it resets on reopen, and "No" must survive the customer's return |

## Criteria

### S1: the question at resolve (P1)

1. WHEN an attendant presses "Resolve" on a conversation whose number has an active bot agent (`detail.bot.available`) AND their `botOnResolve` is `ask` THEN the panel SHALL show "Let the bot answer when the customer comes back?" with "Yes", "No", "Cancel" and a "Remember my choice" box; WHERE no active agent serves the number, or the contact is "Don't use bot", THEN "Resolve" SHALL resolve at once, as before, sending no `bot`, whatever the remembered choice (PO condition 1)
2. WHEN "Yes" is chosen THEN `POST /resolve {bot: true}` SHALL resolve the conversation, set `bot_off` false and `bot_since` to now, and record history `bot_on`
3. WHEN the customer writes again after a "Yes" resolve AND the agent's entry mode lets it enter at that moment (11-bot criterion 32) THEN the bot SHALL start a run even if an attendant replied or a run ended within the last 2 or 12 hours before `bot_since`, including a run ended by that same resolve; only runs ended and attendant or phone messages strictly after `bot_since` still close the window as in 11-bot criterion 40
4. WHEN "No" is chosen THEN `POST /resolve {bot: false}` SHALL resolve it and set `bot_off` true with history `bot_off`; the customer's next messages SHALL reopen the conversation to "Waiting" with no bot run, also after the 2 and 12 hours pass
5. WHEN "Remember my choice" is checked THEN `PATCH /me/preferences {botOnResolve: 'on'|'off'}` SHALL store it for that user only, and the next "Resolve" by that user SHALL apply it without asking

While the bot is off in a conversation:

5a. WHILE `bot_off` is true THEN "Resolve" SHALL always show the question, whatever the remembered choice, with the line "The bot is off in this conversation." above "Yes" and "No"

6. WHILE `bot_off` is true THEN a `bot.timeout` that fires SHALL not start a run
7. IF a run is active when its conversation's bot is switched off THEN the run SHALL end at once with reason `conversation_off`, the summary note and `bot_end`, and the conversation SHALL go to "Waiting"

After a switch-off:

7a. IF an inbound job is retried after the bot was switched off THEN the bot's still-pending texts for that message SHALL be marked failed `bot_cancelled` and SHALL not be sent

8. IF the conversation is not visible to the user THEN `PUT /conversations/:id/bot` SHALL answer 404 and change nothing
9. WHEN "Cancel" or Escape is chosen THEN nothing SHALL be sent and the conversation SHALL stay as it was
10. WHEN the resolve request fails THEN the dialog SHALL close, the error line SHALL show, and the preference SHALL not be saved
11. `POST /resolve` with no body SHALL behave exactly as before this feature (`bot_off` and `bot_since` unchanged)

### S2: the bot options in the contact panel (P1)

12. WHEN the contact panel is opened from a conversation THEN, below "Don't use bot", it SHALL show "Bot in this conversation" (a switch, on when `bot_off` is false) and "When resolving" (select "Ask" / "Always turn the bot on" / "Always turn the bot off", the user's `botOnResolve`); switching on SHALL set `bot_off` false, `bot_hold` false and `bot_since` to now with history `bot_on`; switching off SHALL set `bot_off` true with history `bot_off` (and criterion 7)

What the panel says:

12a. WHILE the switch is on but the bot cannot answer now THEN the panel SHALL say why in one line: "No active bot on this number." (no active agent linked), "An attendant has this conversation." (a user owns it), "The contact is marked as Don't use bot."; nothing when the bot can answer

13. WHERE the panel is opened from the contact page (no conversation) THEN only "Don't use bot" SHALL show
14. WHEN the switch or the select changes THEN the panel SHALL show the stored value after the response, or "Couldn't save." and the previous value on error
15. WHEN the switch changes or a resolve carries `bot` THEN the api SHALL publish realtime `conversation` for it, and another panel showing that conversation SHALL show the new state without reloading (PO condition 3)

16. The timeline SHALL show `bot_on` as "<name> turned the bot on in this conversation" and `bot_off` as "<name> turned the bot off in this conversation"

## Out of scope

| Excluded                                | Why                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------ |
| Asking at "Return" or "Transfer"        | the request names resolving                                              |
| A settings page for preferences         | the panel's "When resolving" select is where Renato asked for the option |
| Starting the bot immediately at resolve | nothing to answer until the customer writes                              |

## Assumptions

| Assumption                                  | Chosen default                                                     | Rationale                                                        | Confirmed? |
| ------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- | ---------- |
| What "turn the bot on" at resolve means     | the bot may greet the customer's next message, old windows ignored | the failed test that started this request                        | y          |
| What "No" means                             | bot off for that conversation until someone switches it on         | "No" asked on purpose should not expire silently                 | y          |
| Where the remembered choice lives           | per user (`users.bot_on_resolve`), like "Mark as read"             | "remember the default" (translated) is the attendant's own habit | y          |
| "the option there on the side" (translated) | the contact panel beside the chat, under "Don't use bot"           | the panel already holds "Don't use bot"                          | y          |

**Open questions:** none - Q1-Q4 answered by the product-owner proxy (Answers).

Asked:

- Q1 Does "turn the bot on" at resolve mean the bot may greet the customer's next message even inside the old 2 h / 12 h windows?
- Q2 Does "No" switch the bot off for that conversation until someone switches it on, surviving the customer's return?
- Q3 Is the remembered choice per user (like "Mark as read") rather than per company?
- Q4 Is "the option there on the side" (translated) the contact panel beside the chat, under "Don't use bot"?

## Answers

- Q1: "I accept the default. \"Yes\" when resolving lets the bot greet the customer's next message, ignoring the 2 h and 12 h windows from before `bot_since`." - criteria 2, 3
- Q2: "I accept the default. \"No\" turns the bot off in that conversation (`bot_off`) until someone turns it on again, and still applies when the customer comes back and the conversation reopens." - criterion 4
- Q3: "I accept the default. The remembered choice is per user (`users.bot_on_resolve`), as \"Mark as read\"." - criterion 5
- Q4: "I accept the default. \"The option there on the side\" is the contact's panel beside the chat, below \"Don't use bot\", with the switch \"Bot in this conversation\" and the select \"When resolving\"." - criteria 12-14

## Differences from the source

None - no binding capture; the request is text.

## Sources

- Renato's message in the project thread, 2026-12-20 - binding - the request quoted in Problem
- 11-bot plan, criterion 40 and AD-032 - binding - the windows this feature resets
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - binding - the bot answers only when no human has the conversation
