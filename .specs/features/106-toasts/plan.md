# 106-toasts

What the panel answers to an action ("Saved.", "Agency created.") shows in a toast that floats over the screen, instead of a line that pushes the content down.
Renato asked for it on 2026-12-23 16:19 UTC, for the whole platform. It follows AD-054, AD-057, AD-084 and AD-119. Dev only.

**Approved by proxy** (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with its conditions taken in below: errors of actions with no form are toasts too (8, 9, 11), an
old error leaves when its action is tried again (4), the limit of three never drops an error (2), "Copied" stays inside its button with a fixed width (9), the sign-in address loses `reset=1` (8), and
the request is done only with S3.

**Break the plan:** round 1 - critical: 2, high: 7 - all taken: one box moved by hand with the clocks outside React (5); what must be acted on is a warning and a toast may carry a link (4, 8); `say(null)`
closes only its own (4); the agency's answers are in S2 (8); a success survives a full page load (2); the sync of history closes, or stays open when there is nothing to sync (8); the flow editor keeps
its floating words with Undo (11); no `role="status"` on the box, so tests of other threads keep working (6); below the header of what is in front (3).

**Side effects check:** every row below done, S1 to S3; web and ui unit tests and the whole browser suite, desktop and phone.
**Docs check:** ui-guidelines, web patterns, decisions index, STATE and the `AGENTS.md` of ui and web; README and user guide needed no change.
**Review:** approved with fixes by a fresh reviewer (`review.md`): one high, two medium, five low; and the visual check of screenshots.
**Fix pass:** done, all eight and the findings of the visual check.

## Problem

Renato (translated): "Change this in the WHOLE platform: feedback messages such as saved, updated, etc. MUST NOT CAUSE LAYOUT SHIFT. Install some toast or
notification mechanism and use it." His screenshot is the profile: "Saved." appears on top of the card and every field, and the button just pressed, goes down 57 px.

About 25 places do it today, in three ways: a green line over the form (`useNotice`), a line over a list, and a word that appears beside the button. Each invents its own place and
its own life: most stay until the next action.

## Must never

| Must never                                                                      | Mechanism                                                                                        | Criterion |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| The answer to an action moves what is on screen                                 | the toasts are in the top layer, out of the layout                                               | 1, 8      |
| A toast says done when the api refused                                          | called only after the answer, where the line was set                                             | 8         |
| An error disappears before it is read                                           | an error toast has no timer; the error of a form stays in the form                               | 4, 9      |
| A toast is out of reach or hidden behind an open dialog, or lost when it closes | it lives in the top modal dialog while there is one, and goes back to the page when it closes    | 5         |
| A toast covers the button that saves                                            | at the top centre, below the header of what is in front; the box around the cards takes no press | 3         |
| Someone who cannot see the screen is not told                                   | live regions (`aria-live`, no role) that exist before the words come; assertive for errors       | 6         |
| A toast takes the focus from where the person types                             | it never calls `focus()`                                                                         | 6         |

## External behavior

None: CSS and React only. No library: the panel has no UI library (AD-054), and those looked at draw outside an open native `<dialog>`, where a modal makes them inert.

## Shape

`packages/ui`: `toast.ts` (the list as pure functions and a small store: add, dismiss, how long), `toast.tsx` (`Toaster`, mounted once in the root layout; `toast(text, options)`,
callable from anywhere on the client) and `toast.css`. `apps/web` mounts it inside `I18nProvider`. Data: none.

## Criteria

### S1 - The mechanism

1. `toast.success(text)`, `toast.error(text)` and `toast.warning(text)` show a card over the page. Nothing on the page changes place when it appears, stays or goes.
2. A success goes away by itself: 4 s, plus 50 ms for each character over 40, at most 8 s. The clock stops while the mouse or the focus is on the toasts and while the tab is hidden.
   Every toast has a close button. The same text again renews the one on screen instead of adding another; at most three successes are shown, the oldest leaves first, and an error is never dropped.
   A success not yet read when the page loads again (a language, another agency) is shown by the next page.
3. Toasts are at the top centre, at most 420 px wide; below the top bar, or the header of the conversation, sheet or dialog in front when it is at the top,
   with 12 px at each side. Only the card takes presses.
4. An error or a warning has no timer: it stays until it is closed, its part of the screen is left or its action is tried again. A toast may carry one action.
5. With a modal dialog, sheet or drawer open the toast shows over it and can be pressed; when that dialog closes the toast goes on over the page, with its clock where it was.
   An error or a warning said before a dialog opened leaves then: over it, it would read as being about it.
6. A screen reader hears a success or a warning politely and an error at once, once each. The focus never moves by itself; after the close button is pressed it goes back to where it was.
7. It slides in in 180 ms; with reduced motion it only appears. Tokens only, light and dark; an icon and the words tell the kind, never the colour alone.

### S2 - Screens no other thread is changing

8. A success line or word becomes a toast with the same words, set at the same point of the code, and so does the error of an action with no form, in: Settings (everything through `useNotice`, which now says it in a toast, so the
   files other threads have open need no edit), the bot of a group, knowledge base, transcription, AI connections, suggested tags, the sync of history of a number, and the sign-in page
   after a new password. Errors alone: skills, tags, fields, pipelines, deal fields, the sales board, the deal page, the menu and switches of a contact, the bot of a conversation, people and invitations.
   "The key was removed, enter it again" is a warning.
9. What stays in the page: the error of a form (beside what it is about), a failed read with "Try again", a state that lasts (a number with a problem, unsaved changes, the result of an
   import or of a connection's test, beside its row), a link shown once, and what a button says of itself in place ("Copied", same width).
10. `.specs/ui-guidelines.md` has the rule, and `docs/patterns/web.md` says how to call it.

### S3 - Screens other threads are changing, each after its thread is on main

11. The same as 8 in: the AI agent, default tools and autofill, external tools, global AI (tools thread); the store and the next step of a deal (store thread); webhooks; domain and brand; operation mode, currency
    and agency, whose files still draw the empty line; and what the open threads add meanwhile. The flow editor keeps its own words, which already float and carry Undo.
12. At the end `useNotice` is gone and no `className="ok"` or `"notice"` line answers an action.

## Not covered

- Errors of a form keep appearing over its buttons, as `FormDialog` does. They push what is under them, but they must be read beside the field.
- Actions that show nothing today when they succeed (a switch that turned) keep doing so: the control itself is the answer.

## Side effects

| Item              | Applies? | Where                                                                                       |
| ----------------- | -------- | ------------------------------------------------------------------------------------------- |
| Screen or control | yes      | 1 to 8, both sizes, both themes, over a dialog                                              |
| Copy              | yes      | the name of the region and of the close button in both catalogs; the messages do not change |
| Docs              | yes      | `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, web patterns, ui-guidelines                  |
| Decisions         | yes      | an AD: feedback of an action is a toast                                                     |
| Tests             | yes      | unit tests of the pure rules; the browser tests that read these lines read the toast        |
