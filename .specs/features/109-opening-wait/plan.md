# The bot's first message waits for the greeting

**Approved**: 2026-12-23 - product-owner proxy sub-agent: "APPROVE with conditions" - A carried by criterion 6, B by criterion 1 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1, fresh sub-agent, 2026-12-23, run beside the first draft of the code - high: 1, medium: 1, low: 3 - H1 the chat still showed the greeting after the bot's message (6); M1 a message sent in the wait answers no step (Side effects); lows worded in 1 and Side effects

## Problem

In Renato's test in dev (2026-12-23 17:33 UTC) the greeting of the WhatsApp Business app was
recognised as automatic and the bot stayed (67-automatic-replies), but the bot spoke first: the
customer wrote at 17:33:00, the bot's message was stored at 17:33:00.66 and the greeting reached the
gateway at 17:33:01.51. In the test of 2026-12-22 the greeting also came about one second after the
customer. Renato asked for a wait of a few seconds when the bot starts a conversation, and not on
the messages after it.

When this ships, the greeting comes first and the bot's first message follows it.

## Shape

- `OPENING_WAIT_MS` = 5 s after the customer's message, about three times the slowest greeting seen
  (two samples). WhatsApp's time is a whole second, so the real wait is 4 to 5 s. Fixed, no setting.
- `applyTurn` plans the first message with the `payload.botSay` and `bot.say` jobs of "Simulate an
  attendant" (AD-059), so the guard, the retries and the actions that wait for the message are the
  ones already in use. The chat shows its existing countdown line. No screen changes, no migration.
- Without the simulation the text stays one message and shows no "typing" (`typingAt` = `dueAt`).

## Criteria

1. The first message of a run leaves no earlier than 5 s after WhatsApp's time of the customer's
   message, unless the customer asks for a person meanwhile; the messages after it keep their timing.
2. With "Simulate an attendant", the first message leaves at the later of its own wait and those 5 s.
3. A run that starts later than that (after minutes) sends at once, and so does a queue's bot that
   gets the conversation from another bot.
4. Groups, runs started by a webhook and AI turns (which already wait 4 s and then for the model) do
   not wait.
5. In the wait, an automatic greeting changes nothing, a person who writes cancels the message, and
   another customer message answers no step of the flow, as with the simulation.

6. The chat shows the greeting before the bot's planned message, as the customer gets them, unless
   the customer wrote again in between.

## Side effects

- The run's contact writes, deals, HTTP calls and end wait for that first message (AD-072), so they
  happen up to 5 s later.
- A customer who asks for a person in the first message gets the confirmation after the wait; one
  who asks during the wait gets it at once.
- A second customer message inside the wait is not taken as the answer of the first question, which
  the customer has not seen. This was only so with the simulation, and now holds for every bot.
- A worker stopped for more than 10 minutes during the wait drops the first message (`bot_expired`),
  as with the simulation.

**Side effects check:** round-robin leaves a conversation with a planned message alone (`queues.ts`), also when the first turn already ended the run
**Docs check:** architecture.md, decisions.md, user-guide.md, self-hosting.md step 7, STATE.md
