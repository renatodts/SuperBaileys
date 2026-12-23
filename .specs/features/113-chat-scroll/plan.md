# 113-chat-scroll

In every chat of the panel only the messages scroll: the box to type stays where it is, new messages are followed, and who scrolled up
keeps their place and gets a button to the new ones.

**Approved**: 2026-12-23 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with five
conditions, all taken: a long proposal lands on its top, the whole path is one press away, lists of problems never push the box out, the
question about a request that changes data counts as new, and what the checks cover.

**Break the plan:** 5 high, 8 medium, all taken: only the message that was pressed may hold the scroll, and then it stops following; `fill`
only for the test; what was typed while an AI agent answers survives an error; a hidden test measures nothing; one height from the start;
an explicit key of the newest message; `hold` by the place of a message, not by heights; the poll goes to the end too. What the person
sent (also the purchase link of the Sales panel) is never announced as new.

## Request

Renato, 2026-12-23 (translated): "In the flow builder the screen is small, the scroll appears, fine, but it includes the typing bar...
one has to keep scrolling. Scroll down by itself if the person did not scroll up, because who scrolled up wants to see the old ones; then
show an icon: new messages. The same for the service chat of the platform and for the other chats with AI (test of agents and so on)."

## Problem

- Test of a flow: the whole panel scrolls (`.side-panel-body`), with title, path and typing bar in it, and nothing follows the answers.
- Builder: its messages have a scroll of their own (46dvh), but the box is in the panel's scroll too; it always jumps to the end.
- Test of an AI agent: the box is fixed, but nothing follows the answers.
- Conversation: it jumps to the end on every new message, also while the person reads older ones.
- Contact page, conversation to read: opens on the oldest message of the newest page.

## Must never

| Must never                                        | Mechanism                                                                                          | Criterion |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------- |
| Who reads old messages is moved by a new one      | `following` turns off only by a move up of the scroll; while off nothing scrolls by itself         | 3         |
| A picture or a growing box leaves the end cut     | sizes of the scroller and of each message are watched; while following, any growth ends at the end | 2         |
| Loading older messages moves what is being read   | `hold()` measures and restores around the same commit                                              | 6         |
| Opening the chat asks WhatsApp for older messages | that request still needs a gesture of the person (`userScrollAt`, unchanged)                       | 6         |
| The button opens the keyboard of a phone          | focus goes to the box only with a fine pointer                                                     | 4         |

## Shape

- `packages/ui/src/chat-scroll.tsx`, `ChatScroll`: the scroller, the button over it and the handle `{ toEnd, hold }`. Pure rules in
  `chat-scroll.ts` (is it at the end, does it still follow), unit tested. Used by the five places above.
- `SidePanel` gains `fill`: its body is one column with the panel's height and the content decides what scrolls.
- Room in small windows: the intro of the test shows only before the first message, the path shows its last four steps, and in the
  builder the model is one line, and "last change / Undo" and (in a sheet) the proposal scroll with the messages.

## Criteria

1. In the test of a flow, the test of an AI agent, the builder and a conversation the box to type and its button SHALL stay visible and in
   place however many messages there are, at 1280x800, 1280x500 and 390x844; only the messages scroll. A long list of problems, an
   error or a notice scrolls by itself
2. WHILE the person is at the end, a new message, a running step, a picture that loads or a taller box SHALL leave the end in view. Except a proposal of the
   builder on a phone taller than the view, which lands on its top: its warnings come before "Apply"
3. WHEN the person scrolled up THEN nothing SHALL move the messages until they go back to the end, send something or press the button
4. WHILE scrolled up a round button with an arrow ("Go to the latest message") SHALL show over the messages; WHEN a message arrives it SHALL
   become "New messages" with the arrow; a press goes to the end, follows again and gives the box the cursor (never on a phone). Events of
   a conversation (who took it) and what the person sent are not new; a proposal and the question about a request that changes data are
5. WHEN the person sends (text, file, voice note, note, a choice, an answer of the test) or starts the test again THEN the chat SHALL go to the end
6. Older messages loaded on top SHALL keep the message being read in place
7. Expanding something inside a message (a transcript, an answer of a system) SHALL bring its end into view, never past its start
8. The box of both tests SHALL stay enabled while an answer runs, so the cursor is not lost; sending waits

## Out of scope

Tracing of the test (another thread), marking as read while scrolled up (unchanged), a count of new messages, the page of a phone keyboard.

## Side effects

| Item              | Applies? | Where                                                         |
| ----------------- | -------- | ------------------------------------------------------------- |
| Screen or control | yes      | criteria 1 to 8; visual review                                |
| Copy              | yes      | two texts in both catalogs, through `UiTextProvider`          |
| Decisions         | yes      | AD-133: a chat scrolls only through `ChatScroll`              |
| Docs              | yes      | `packages/ui/AGENTS.md`, ui-guidelines Components, user guide |

**Review:** `review.md`: no critical or high; the visual review failed once on the builder in a low window
**Fix pass:** done, all but one low that was there before
**Side effects check:** screen, copy, decisions, docs - `placeOf` reads the button of the chat as part of its messages; no api, queue, data or log
**Docs check:** user guide, ui-guidelines, web patterns, `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, STATE, decisions - all but `apps/web/AGENTS.md` changed; README says nothing of it
