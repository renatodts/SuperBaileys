# Review of 113-chat-scroll

Two fresh reviewers on 2026-12-23: one of the code (diff at 30d31763, with `ChatScroll` driven alone in Chromium), one of the screens.

## Code: no critical or high, 2 medium, 5 low

1. Medium - the chat scrolls by itself more often now, so a press near the top of a short chat could ask WhatsApp for older messages. Fixed: only a move up asks.
2. Medium - something expanded while scrolled up did not come into view. Fixed: the press is looked at first.
3. Low - older messages could be announced as new when the page held only the person's own. Fixed in `hold`.
4. Low - a browser without scroll anchoring moves the text when a picture above it loads. Left: it was so before, and no such browser can be tried here.
5. Low - a press on a message kept the cursor from coming back to the box after a send. Fixed in `placeOf`.
6. Low - the builder's box moved once when "New conversation" appeared. Fixed: it is in the title's menu.
7. Low - a line that arrives as a proposal goes was not counted as new. Fixed.

## Screens: clear and organized pass, easy to use failed once

- Must fix - in a low window the builder left the messages less room than its controls. Fixed: "New conversation" went to the menu of the title and the box has one line there.
- Taken - "Send" of the flow test is off with an empty box, "Start test" is the main button.
- Left - the title row of the flow test (its tabs come with the tracing of the test) and "Apply" always in sight (warnings are read first).
- Looked at again by a third fresh reviewer after the fixes: clear, easy to use and organized all pass, nothing left to fix.
