# Read receipts in the profile: a choice about all my conversations is made once, and says what it does

**Approved**: 2026-12-23 - product-owner proxy, "I APPROVE: plan 113, S1 to S3", under Renato's standing authorization of
2026-12-20, with five conditions taken in: true texts, "Saved." as the answer, the open inbox follows the choice without a
reload, a failed save goes back with an error toast, visual review in both languages, sizes and themes. The first sentence of the
description was then reworded to say who sees the ticks, as Renato asked.
**Break the plan:** round 1 - critical: 0 - high: 1 - an inbox open in another tab kept the old "When resolving": it now reads
`/me` when it opens and when its tab becomes visible. Medium, fixed: the focus was lost when "Return to the queue" emptied the
menu; the text was not true for the bot. Low, fixed: the skeleton's menu shape, docs, unused helpers; both new controls share
one `busy`. Low, not taken: a line saying the bot choice needs a bot, because its name already says bot.

**Fix pass:** done - review: 4 low, all fixed (the focus goes to the main button, an older `/me` answer never replaces a remembered
choice, choices made during a save wait their turn, the settings table of the guide). Visual review: the bot choice did not say
what is asked, fixed with its help and "Ask every time"; the switch text got a clear subject; left out, because they are
of shared parts and predate this: toast place on a phone, the green of a switch in dark, the header's line break.
**Side effects check:** Screen, Copy, WhatsApp behaviour (no change in what is sent; step 6 names the new place), Docs, Decisions (AD-027, AD-033) - none missing
**Docs check:** user guide, self-hosting, `apps/web/AGENTS.md`, `docs/patterns/web.md`, `e2e/AGENTS.md`, ui-guidelines - the first two and the guideline changed; the others stay true

## Problem

"Mark as read" sits in the three-dot menu of every conversation, but it is one choice of the person for all
the conversations they handle (`users.mark_read_on_whatsapp`, AD-027). Renato, 2026-12-23 20:46 UTC: "the option
for this should go to the Profile, not here in every chat, see? it is something global" and "be explicit about what it
does, that it makes it turn blue, something like that" (translated). The same is true of "When resolving"
(`users.bot_on_resolve`, AD-033), a select in the contact panel of every conversation, under "Bot in this conversation".

## What the code does today (checked)

`POST /conversations/:id/read` queues receipts only when the conversation is `open`, owned by the caller and the
switch is on (`mayMarkOnWhatsapp`, `packages/db/src/inbox.ts`). The panel calls it when the conversation is on
screen in a visible tab. Replying by itself never marks. The bot marks before it answers whatever the switch (AD-074).

## Solution

1. The tab "Signature" of My profile becomes "Conversations" (id stays `signature`, so links keep working). It has
   the signature card as today and a card with the switch "Mark messages as read on WhatsApp", described as
   "The customer sees blue ticks when you open a conversation assigned to you. When off, the ticks don't turn
   blue, even if you reply here." (never "they stay grey": the bot marks what it answers, AD-074)
2. The item leaves the menu of the conversation. A menu with no item draws no button, on desktop and phone.
3. "When resolving" moves to the same tab, as a card with its select, named "Bot after I resolve a conversation". "Bot in this conversation" stays in the
   conversation. The question on resolving says where a remembered choice is changed.

Not moved: "Receiving" over the conversation list, because it is not inside a conversation and is a state of the shift.

## Criteria

1. The switch in the profile shows the saved choice and saves it alone through `PATCH /me/preferences`; a toast answers;
   a failure puts it back and says so. Nobody's saved choice changes: no migration, no api change.
2. No conversation menu has the item, whoever handles the conversation.
3. With no action left, "More options" is not drawn on desktop or phone; with one or more it is as before.
4. Opening a conversation that is mine with the choice on still calls `/read` and queues receipts as before (07 criteria 3 to 10).
5. The text says that the ticks turn blue, when, and what happens when off, in both languages.
6. "When resolving" is chosen in the profile only, keeps each person's choice, and resolving still obeys it; the
   "Remember my choice" of the question names the place to change it.
7. The user guide, the real-phone check and AD-027 name the new place.

## Must never

- Turn receipts on for somebody who had them off, or the opposite.
- Send a receipt for a conversation of another person, the queue or on a reply.

## Slices

- S1 (1, 2, 3, 4, 5): profile card, tab name, menu, texts, `lib/read-receipts.ts` and its test.
- S2 (6): "When resolving".
- S3 (7): docs, ui guideline ("a choice for every conversation is never inside one conversation"), e2e of the main path.

## Side effects

| Item                                 | Applies?  | Where                                                        |
| ------------------------------------ | --------- | ------------------------------------------------------------ |
| Screen or control                    | yes       | S1, S2; both sizes, light and dark, visual review            |
| Copy                                 | yes       | both catalogs; unused keys removed                           |
| WhatsApp behaviour                   | no change | step 6 of the real-phone check names the new place           |
| Decisions                            | yes       | AD-027 and AD-033 updated in place: where the choice is made |
| Docs                                 | yes       | user guide, self-hosting, `.specs/ui-guidelines.md`          |
| Migration, access, audit, queue, env | no        | the columns and the route exist                              |
