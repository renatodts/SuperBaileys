# Automatic replies of WhatsApp Business do not end the bot

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" 1 to 5 - 1 carried by criterion 4, 2 by 1, 3 by 5, 4 by "The marker" and the open note in STATE.md, 5 by the user guide and step 7 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - high: 2, medium: 4, all fixed in the plan - H1 the greeting became the last message the AI reads, so it was told the customer had not answered (5); H2 a webhook run resolved with the customer unanswered (4); M3 a resend without the mark erased it (1); M4 busy groups pushed notes out (Shape 1); M5 null-safe SQL with an alias (Shape 4); M6 an old worker strips the field (Shape 2)

## Problem

The WhatsApp Business app sends a greeting (or an away message) by itself when a customer writes. It
reaches the gateway as a `fromMe` message of the phone, like one a person typed, so the bot's run
ends as `human` and the bot is held. Confirmed by Renato on a real phone, 2026-12-22 06:27 UTC:
the customer wrote, the flow started, the greeting arrived one second later and ended the run
before the first answer (backlog `wabiz-autoreply`, open since 11-bot).

When this ships, a message WhatsApp marks as automatic is shown in the chat with its own label and
changes nothing for the bot, the queues or the waits. A message typed on the phone still ends the run.

## The marker

WhatsApp puts it on the stanza around the message, not in the content: a `<biz auto_response="...">`
child, or an `<automated/>` child. Source: the parser of a whatsmeow fork that documents both as set
by the Business app on greeting and away messages (`types/message.go` of `Prodigy90/whatsmeow`).
Baileys 7.2.4 drops both. Nothing recorded on 2026-12-22 says whether the copy sent to our own
linked device carries them: the gateway logged no shape. So the gateway also logs the shape of every
one-to-one message of the phone (tag and attribute names, never content), and Renato's next test
confirms the marker or shows the real one. Not used: the message id. The greeting's began with `6A`
while iPhone ids begin with `3A`, but one sample is not a rule.

## Must never

| Must never                                         | Mechanism                                                                             | Criterion |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| The bot talks over a real attendant                | only an explicit marker makes a message automatic; without one it is a person, as now | 1, 3      |
| A customer's message is taken as automatic         | the mark is set only with `fromMe`                                                    | 1         |
| Content or phone numbers in the log (AD-006)       | the shape holds tag names, attribute names and content type names                     | 2         |
| The mark is lost because decryption finishes later | the stanza is noted synchronously, by message id, before Baileys decrypts it          | 1         |

## Shape

1. `apps/wa-gateway/src/stanza.ts` (new): `StanzaNotes` keeps shape and mark by message id
   for the last 1,000 own one-to-one or marked stanzas, and a mark survives a resend without it; `socket.ts` feeds it from `sock.ws` `CB:message` and offers `stanzaOf(id)`
2. `session.ts` `messages.upsert`: `fromMe` and marked -> `automatic: true` on `wa.message.inbound`
   (optional field: an old worker drops it and treats the message as typed, as before, for the
   minutes of the deploy)
3. `ingestInbound` stores `payload.automatic = true`; no migration
4. `packages/db/src/automatic.ts` (new): `isAutomatic(payload)` and the SQL `notAutomatic`, used by
   every rule that reads "the phone wrote": `botOnInbound`, `groupOnInbound`, `windowOpen`,
   `humanWindowOpen`, `botOnTimeout`, `unanswered`, the planned-message guard, webhook starts, `pendingCall`,
   the round-robin and `audioNotReady`
5. Timeline item `automatic` -> label "WhatsApp automatic reply" in `apps/web/app/inbox.tsx`

## Criteria

1. A `fromMe` message whose stanza has `<automated/>` or `<biz>` with an `auto_response`
   other than empty, `false`, `0` or `none`
   is published with `automatic: true`, in one-to-one chats and groups; without a marker, or from
   the customer, the field is absent.
2. Each one-to-one `fromMe` message received logs its id, shape and mark, with no content, name or JID;
   an `auto_response` value outside the known kinds is logged as `other`.
3. With an active run, an automatic message leaves the run active, the owner and the hold unchanged
   and the planned messages of "simulate typing" waiting, also in a group; a message without the
   mark still ends the run.
4. An automatic message does not close the two-hour window, stop a bot set to enter after some
   minutes, cancel a planned message, block a webhook start, answer a group's call or a webhook
   run's customer, or count as
   answered on the phone for the round-robin.
5. An AI turn still waits for the transcript of a customer audio when an automatic message came after it, and
   the AI reads the automatic message before the customer's last words, never as the last one.
6. The chat labels the message "WhatsApp automatic reply" instead of "Sent from the phone", in both languages.

## Out of scope

Messages of the history sync carry no stanza and stay unmarked: they never reach the bot.
Automatic replies already stored stay as they are.

## Side effects

| Item               | Applies? | Where                                                            |
| ------------------ | -------- | ---------------------------------------------------------------- |
| Queue or job       | yes      | optional field on `wa.message.inbound`; retry stays idempotent   |
| Copy               | yes      | criterion 6                                                      |
| WhatsApp behaviour | yes      | step 7 of the real-phone check; Renato tests greeting and typing |
| Logs               | yes      | criterion 2                                                      |
| Docs, Decisions    | yes      | AD-086, user guide, self-hosting step 7, gateway `AGENTS.md`     |

**Side effects check:** Queue or job, Copy, WhatsApp behaviour, Logs, Docs, Decisions - the logged `auto_response` value limited to known kinds.
**Docs check:** user guide, self-hosting step 7, gateway `AGENTS.md`, decisions, STATE.md - all updated for the new rule.
