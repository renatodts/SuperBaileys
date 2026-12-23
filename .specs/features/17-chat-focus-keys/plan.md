# Chat focus and keyboard shortcuts: the message box keeps the cursor after Reply and Send, the main chat actions have shortcuts, and their tooltips show the keys

**Approved**: 2026-12-20 - product-owner proxy: "I APPROVE the 17-chat-focus-keys plan with these conditions: 1. Add the line above to Must never and a test for it in criterion 13. 2. In `.specs/ui-guidelines.md`, the texts the user sees (labels, group names, "Keyboard shortcuts") stay in Portuguese. The guideline also has to say that a new shortcut can never change who receives the message nor the owner of the conversation without a recorded product decision. 3. A test on Mac (⌥R, ⌥A, ⌥M) and on Windows with an ABNT2 keyboard (AltGr) in the browser run or in the unit test, as in criteria 16 and 17." - conditions carried by the new Must never row and criterion 13b, criterion 20, and the unit tests of criteria 16-17 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at e01559b
**Fix pass:** done - finding 1 fixed: after a send failed with a 5xx or a network error, the retry posts only the failed text under the same `clientMessageId` and what was typed after it stays in the box (`textToSend` in `lib/composer.ts`, unit test, and the review's probe as an e2e test); finding 2 not changed in code: a disabled box cannot take focus and enabling it would let a reply go out from a conversation the person does not own, so criterion 4's example was wrong and is corrected (the box is focused when "Internal note" is ticked, criterion 5); notes not fixed, listed in review.md
**Break the plan:** round 1 - critical: 1 - high: 5 - C1 on a Mac US/ABC layout ⌥N is the tilde dead key, so an Alt+N note toggle fired while typing "no" and could send a note to the customer: the note toggle has no shortcut (Out of scope), no shortcut matches when `key` is `Dead`, and the registry avoids the Mac dead-key letters E, I, N, U (criteria 16, 17); H1 Esc could not cancel a recording because focus sits on the primary button, outside criterion 18's places: the composer's own controls are an allowed place (criterion 18); H2 a read-only box dropped what was typed right after Enter: the box stays editable while sending, a second Enter waits, and on success only the sent text is removed (criterion 2); H3 an async send that finished could pull the cursor out of a field the person moved to: focus returns only if it is still in the composer or on the page body (criterion 5a); H4 holding Alt+↓ would open (and mark read) every conversation passed: auto-repeat is ignored, so each press is one deliberate open, like a click (criterion 13); H5 Alt+↑/↓ from the box discarded a draft or a recording, and is a Mac paragraph gesture: it does nothing while there is a draft, a file, a pending reply or a recording (criterion 13a)

## Problem

An agent answering many conversations in the inbox loses the cursor on the two gestures they make
most. After "Send" (Enter or the button) the message box is disabled while the request runs, so
the browser drops focus to the page and the next message needs a click on the box first. After
"Reply" on a bubble the focus stays on that small button, so the agent clicks the box again
before typing the answer. Recording, cancelling a recording, attaching a file, switching to "Internal note" and moving to the next conversation are mouse-only, and nothing on screen tells a person
which keys exist: the only hint is the message box's native title "Enter to send, Shift + Enter for a new line". Every extra click costs seconds per message on a shift of hundreds of
messages. Evidence: Renato (2026-12-20): "when I click Reply or simply send a message, the message input loses focus. it should keep the focus better, right? and through shortcuts too, and shortcut icons in tooltips, like to record audio, cancel audio, send.. you know? to know the buttons' shortcuts. not needed on every button of the interface, just the main ones for navigation" (translated); and
"save this about shortcuts in a central specification, as a guideline for UI development in the project" (translated). In code at `ec5152c`: `apps/web/app/inbox.tsx` sets the textarea
`disabled={busy || ...}` and the bubble's "Reply" only calls `setReplyTo(m)`.

When this ships, an agent types, presses Enter, and keeps typing the next message; presses
"Reply" and types the answer straight away; records with Alt+R (⌥R on a Mac), sends the voice
note with Enter or drops it with Esc; moves between conversations with Alt+↑ / Alt+↓; and sees
each main button's shortcut as keycaps in its tooltip, with "?" opening the full list. Feature
threads after this one follow one written UI guideline (`.specs/ui-guidelines.md`) for focus,
shortcuts and tooltips.

## Must never

| Must never                                                                                                                                                          | Mechanism                                                                                                                                                                                                                        | Criterion |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A shortcut sends a message, a note or a voice note the person did not send, or sends one twice                                                                      | no shortcut sends except Enter in the message box (exists) and Enter on the focused primary button while recording; every shortcut runs the same handler as its button, behind the same `composerDisabled` check (`composer.ts`) | 6, 7, 14  |
| A shortcut overrides a browser or OS shortcut people rely on (reload, close tab, back/forward, copy/paste, tab search)                                              | registry rule: shortcuts use Alt + a letter or Alt + ↑/↓, never Ctrl or ⌘, never Alt + ←/→; Alt with Ctrl or ⌘ (AltGr on Windows) never matches; a unit test walks the registry                                                  | 16, 17    |
| A shortcut acts while the person types in another field (contact panel, deal dialog, filters) or while a dialog is open                                             | `shortcutAllowed(where)` in `apps/web/lib/shortcuts.ts`: chat shortcuts only from the composer (box and its buttons), the conversation list, the timeline or the page body; none while a modal dialog is open                    | 18, 19    |
| The cursor jumps out of something the person is typing elsewhere (live refresh, a new message arriving, a slow upload finishing)                                    | focus moves only on the gestures listed in criteria 1-5; a live refresh calls no focus; a send that settles later refocuses only if focus is still in the composer or on the body (`mayRefocus`)                                 | 5, 5a     |
| On a phone, the keyboard pops up by itself when a conversation opens                                                                                                | `focusOnOpen({ finePointer })` is false on a coarse pointer                                                                                                                                                                      | 4         |
| Typing an accent on a Mac (⌥N ~, ⌥E ´, ⌥I ˆ, ⌥U ¨) triggers a shortcut, or an internal note goes to the customer because a key flipped "Internal note"              | no shortcut matches when `event.key` is `Dead`; the registry never binds E, I, N, U; "Internal note" has no shortcut                                                                                                             | 16, 17    |
| What the agent typed right after Enter is lost, or the draft / recording is thrown away by a shortcut                                                               | the box stays editable while sending and success removes only the sent text; Alt+↑/↓ does nothing while there is a draft, a file, a pending reply or a recording                                                                 | 2, 13a    |
| Alt+↑/↓ opens a conversation other than the one the person saw as next or previous, because the list reordered (a new message arrived) between looking and pressing | next/previous is computed from the open conversation in the list order at the moment of the key press (`neighbourConversation`); a live refresh never changes which conversation is open                                         | 13b       |
| Holding a key opens and marks read a run of conversations (the team's unread signal, WhatsApp blue ticks with "Mark as read")                                       | `event.repeat` never matches a shortcut; each Alt+↓ is one open, exactly as one click                                                                                                                                            | 13        |

## External behavior

| Behavior relied on                                                                                                                                                                                    | Verified by | Evidence                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KeyboardEvent.code` names the physical key whatever the layout or modifiers, so Option+R on a Mac gives `code: "KeyR"` while `key` is "®"; matching letters by `code` works on Mac and on ABNT2 / US | doc, test   | https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/code (read 2026-12-20); the browser run presses `Alt+KeyR` in Chromium at both viewports (criterion 6)                                                                                              |
| AltGr on Windows reports `ctrlKey` and `altKey` together, so an Alt shortcut that also requires "no Ctrl" never fires while someone types `@`, `/` or `?` with AltGr                                  | doc         | https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/getModifierState ("AltGraph ... On Windows, ... Ctrl and Alt") (read 2026-12-20)                                                                                                                    |
| Chrome reserves Alt+F, Alt+E, Alt+←/→, Alt+Home, Ctrl/⌘ combos; Firefox opens its menu bar with Alt+F, E, V, S, B, T, H; neither binds Alt+R, Alt+A, Alt+N, Alt+M or Alt+↑/↓                          | doc         | https://support.google.com/chrome/answer/157179 and https://support.mozilla.org/kb/keyboard-shortcuts-perform-firefox-tasks-quickly (read 2026-12-20). A page `preventDefault` on these keys also stops Option+letter typing a symbol on a Mac, which is the point |
| The Popover API (`popover="manual"`, `showPopover()`) draws an element in the top layer, so a tooltip is not cut by the composer's `overflow: auto`; supported by Chrome 114, Safari 17, Firefox 125  | doc         | https://developer.mozilla.org/en-US/docs/Web/API/Popover_API (read 2026-12-20)                                                                                                                                                                                     |

## Shape

This reuses the composer's single primary button and its pure rules (`apps/web/lib/composer.ts`,
AD-031), the existing `Modal` for the list of shortcuts and the existing icons; it adds no route and
no stored data. The rules that change an outcome (which shortcut matches an event, where a shortcut
is allowed, what Esc does in each state, whether opening a conversation focuses the box, how keys
are written on a Mac and elsewhere) are pure functions in `apps/web/lib/shortcuts.ts` and
`apps/web/lib/composer.ts`, covered by vitest; the browser run (`pnpm e2e`) covers that focus really
lands where the criteria say.

1. key press or click in the inbox -> `Inbox` / `Chat` in `apps/web/app/inbox.tsx` (exists) - one `keydown` listener on the document while the inbox is mounted
2. `apps/web/lib/shortcuts.ts` (new) - `matchShortcut(event, platform)` returns a registry id or none; `shortcutAllowed(where, dialogOpen)` decides if it may run
3. `Chat` (exists) - runs the same handler as the button (`primary()`, `pickFile`, note toggle, `setReplyTo(null)`, `voice.finish(false)`), then moves focus per criteria 1-5a
4. `Tip` (new, `apps/web/app/ui.tsx`) - shows label + keycaps from the registry on hover and keyboard focus; `ShortcutsDialog` (new) lists the registry
5. out: the page; nothing is sent or stored that a click would not send or store

```mermaid
sequenceDiagram
    participant K as keyboard / mouse
    participant C as Chat (inbox.tsx)
    participant S as lib/shortcuts.ts
    participant B as composer handlers
    participant T as Tip / ShortcutsDialog
    K->>C: 1. keydown / click
    C->>S: 2. matchShortcut + shortcutAllowed
    S-->>C: id or none
    C->>B: 3. same handler as the button (composerDisabled checked)
    B-->>C: done or failed
    C->>C: 3. focus the message box or the primary button
    C->>T: 4. label + keys from the registry
    T-->>K: 5. tooltip / dialog / page updated
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | none                                                                                                                                                                                                                                                                                                                                                                  |
| stored data | nothing to migrate                                                                                                                                                                                                                                                                                                                                                    |
| readers     | the inbox screen only                                                                                                                                                                                                                                                                                                                                                 |
| shared code | the message box is no longer `disabled` while sending (still `disabled` while recording or when the person cannot write); `send()` returns early while busy - readers: `e2e/tests/chat.spec.ts` asserts `toBeDisabled()` while recording, kept; `Bubble` gains nothing new (its "Reply" button gets a `Tip`) - callers `grep -rn "Bubble" apps/web`: `inbox.tsx` only |

Data: none - the feature stores nothing.

States: the composer's recorder states (`idle`, `starting`, `recording`) exist (AD-031); this adds
which element holds focus in each:

```mermaid
stateDiagram-v2
    [*] --> BoxFocused : open (fine pointer) / Reply / send done / send failed
    BoxFocused --> Starting : Alt+R or Record audio
    Starting --> Recording : microphone open
    Recording --> BoxFocused : Enter on Send / Esc / Cancel
    Starting --> BoxFocused : microphone refused (error shown)
```

## Surface

None - nothing consumed outside the web app.

## Landing

| One-way door                                                                                                                                | Literal shape                                                                                                                                                                                                                                                                                                  | Alternative rejected                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A UI pattern the codebase does not have yet, which later features copy: one shortcut registry, one tooltip component, one written guideline | `apps/web/lib/shortcuts.ts` exports `SHORTCUTS` (`{ id, label, group, keys: { alt?, shift?, code?, key? } }`), `matchShortcut`, `shortcutAllowed`, `formatKeys`; `<Tip label shortcut?>` in `ui.tsx`; buttons with a `Tip` carry `aria-keyshortcuts` and no native `title`; `.specs/ui-guidelines.md` + AD row | shortcuts written inline in each component: two features would bind the same key and no list could show them; native `title` tooltips: they cannot draw keycaps, appear late and never on keyboard focus |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the message box keeps the cursor, and the composer's buttons show their keys (P1)

The agent sends, replies and records from the keyboard without clicking the box again, and hovers a
composer button to see its shortcut.

**Acceptance Criteria**

1. WHEN an agent who can reply presses "Reply" on a bubble THEN the system SHALL show "Replying to: …" and put the cursor in the message box, at the end of what is already typed
2. WHEN a text, a note, a file or a voice note is accepted by the server THEN the system SHALL put the cursor in the message box; WHILE the send runs the box SHALL stay enabled and editable (focus never drops to the page), Enter SHALL not start a second send, and on success the system SHALL remove only the text that was sent, keeping anything typed after it
   - "ok" sent, "good morning" typed meanwhile → box shows "good morning"; nothing typed meanwhile → empty box; the sent text edited meanwhile → box keeps the edited text
   - refined by [31-enter-race](../31-enter-race/plan.md) criteria 1-4: the sent text leaves the box at the press and comes back on failure; the send stops blocking Enter once the api answered
3. IF the send fails THEN the system SHALL keep the typed text, show the error and put the cursor back in the message box
   - refined by [31-enter-race](../31-enter-race/plan.md) criterion 2: the text taken at the press comes back in front of what was typed since
4. WHEN a conversation opens on a device with a fine pointer and the person can reply or write a note THEN the system SHALL put the cursor in the message box; WHEN it opens on a coarse pointer (phone) THEN the system SHALL not focus it
   - desktop, can reply → focused; phone → not focused; desktop, someone else's conversation → not focused: the box is disabled until "Internal note" is ticked, and ticking it focuses the box (criterion 5) - corrected in the fix pass, review finding 2

The next criterion covers the other composer gestures.

5. WHEN the person cancels a reply, cancels or sends a recording, removes or picks an attachment, or turns "Internal note" on or off THEN the system SHALL put the cursor in the message box; a live refresh or a new incoming message SHALL never move focus

A send that settles later is criterion 5a.

5a. IF focus has moved to another field or control (contact panel, a dialog, the company filter) by the time a send, upload or recording settles THEN the system SHALL leave focus where it is

- focus in the box or on the composer's primary button → refocus the box; focus on the page body → refocus; focus in a contact field → untouched

6. WHEN the message box is empty, no file is attached, "Internal note" is off, the person can reply and they press Alt+R (⌥R on a Mac) where criterion 18 allows THEN the system SHALL start recording exactly as the "Record audio" button does; IF any of those conditions fails THEN Alt+R SHALL do nothing (no recording, no character typed)
7. WHEN recording starts THEN the system SHALL move focus to the primary button ("Send"), so Enter sends the voice note through that button's handler, once
8. WHILE recording, WHEN the person presses Esc THEN the system SHALL cancel the recording as "Cancel" does, sending nothing
9. WHILE not recording and a reply is pending, WHEN the person presses Esc in the message box THEN the system SHALL cancel the reply as "cancel" does
   - recording and replying → Esc cancels the recording only; replying only → cancels the reply; neither → nothing happens
10. WHEN a pointer hovers, or keyboard focus reaches, the primary button, "Attach file", "Internal note", the recording's "Cancel", the reply's "cancel" or a bubble's "Reply" THEN the system SHALL show, within 400 ms, a tooltip with the action's label and, when it has one, its keys as keycaps: "Record audio" Alt R, "Send" Enter, "Save note" Enter, "Cancel recording" Esc, "Cancel reply" Esc, "Attach file" Alt A, "Internal note" (no keys), "Reply" (no keys); on a Mac the keys read ⌥ R and so on; the tooltip SHALL hide when the pointer leaves, focus leaves or Esc is pressed
11. The controls in criterion 10 SHALL carry `aria-keyshortcuts` with their keys (for example `Alt+R`) and their accessible name SHALL stay as today ("Record audio", "Send", "Attach file", "Reply", "Cancel", "cancel")
12. WHERE the device has no hover (touch only) the system SHALL not show tooltips on tap; keyboard focus still shows them

### S2: moving around the inbox and finding every shortcut (P1)

The agent changes conversation, attaches, switches to a note and goes back to the box from the
keyboard, and opens one list of every shortcut.

**Acceptance Criteria**

13. WHEN the person presses Alt+↓ / Alt+↑ where criterion 18 allows THEN the system SHALL open the next / previous conversation of the list as shown (current tab and company filter), exactly as a click on it does (including marking it read), and focus its message box under criterion 4; at the last / first conversation it SHALL do nothing; with no conversation open Alt+↓ opens the first; a key held down (auto-repeat) SHALL open nothing more than the first press did

What Alt+↑/↓ does with work in progress is criterion 13a.

13a. IF the open conversation has text in the box, an attached file, a pending reply or a recording THEN Alt+↓ / Alt+↑ SHALL do nothing and the key keeps its normal effect in the box (on a Mac, ⌥↑/⌥↓ move the caret)

Criterion 13a is refined by [31-enter-race](../31-enter-race/plan.md) criterion 4: also while a send runs, even with an empty box.

13b. The next / previous conversation SHALL be computed from the open conversation's position in the list as it is at the key press; a live refresh SHALL never change which conversation is open - list [A, B, C], B open, Alt+↓ → C; a new message moves C to the top ([C, A, B]), Alt+↓ → nothing (B is last); open conversation not in the list (other tab) → Alt+↓ opens the first

14. WHEN the person presses Alt+A while the "Attach file" button is enabled THEN the system SHALL open the file picker as the button does; WHEN they press Alt+M THEN the system SHALL put the cursor in the message box
15. WHEN the person presses "?" outside a text field, or uses the new "Keyboard shortcuts" button in the composer bar THEN the system SHALL open the dialog "Keyboard shortcuts" listing every shortcut of the registry with its label and keys, grouped "Message", "Recording" and "Conversations"; Esc or "Close" closes it and focus returns to where it was
16. The shortcut registry SHALL give every shortcut Alt with a letter or ↑/↓, or a bare Enter / Esc / ? inside its scope; none SHALL use Ctrl or ⌘, Alt with ← / →, or the letters E, I, N, U (Mac dead keys), and no two shortcuts active in the same place SHALL share keys (unit test over `SHORTCUTS`)
17. IF Ctrl or ⌘ is held together with Alt (AltGr on Windows), or the event's `key` is `Dead`, or it is an auto-repeat THEN no shortcut SHALL match
    - Alt+R → record; Ctrl+Alt+R → nothing; ⌘+Alt+R → nothing; Alt+Shift+R → nothing; ⌥N on a Mac (key `Dead`) → nothing; Alt+↓ repeat → nothing
18. Chat shortcuts (criteria 6, 8, 13, 14) SHALL act only when focus is in the composer (the message box or one of its buttons), in the conversation list, in the timeline, or on the page body; IF focus is in another field or control (contact panel, deal dialog, company filter, header buttons) THEN they SHALL do nothing and the key keeps its normal effect
19. WHILE a modal dialog is open (deals, transfer, resolve, shortcuts) no chat shortcut SHALL act

### S3: one UI guideline for later features (P1)

The next feature thread finds the rules for focus, shortcuts and tooltips in one file.

**Acceptance Criteria**

20. The repository SHALL hold `.specs/ui-guidelines.md` with: the focus rules (criteria 1-5 as general rules), how to add a shortcut (registry only, key rules of criterion 16, scopes of criterion 18, test), the tooltip convention (`Tip`, keycaps, `aria-keyshortcuts`, no native `title` on such buttons, touch behaviour) the list of today's shortcuts, that user-facing text (labels, group names, "Keyboard shortcuts") is Portuguese, and that a new shortcut never changes who receives a message or who owns a conversation without a recorded product decision; `.specs/STATE.md` SHALL carry an active AD row that points to it, and the plan template note in STATE SHALL tell feature threads to read it before building a screen

## Out of scope

| Excluded                                                  | Why                                                                                                                                                       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shortcuts outside the inbox (CRM, funnel, bots, settings) | Renato: "not needed on every button of the interface, just the main ones for navigation" (translated); the guideline tells later features how to add them |
| Shortcuts the person can change                           | no request; the registry keeps that possible later                                                                                                        |
| A shortcut for "Internal note"                            | break round C1: a key that flips who receives the text is too costly by mistake (⌥N is the Mac tilde); the checkbox stays one click away                  |
| Shortcuts for Take, Transfer, Resolve                     | they change who owns a conversation; a key press by mistake costs more than the click saves; the guideline says when to add one                           |
| Labels that follow AZERTY or other non-QWERTY layouts     | the users are Brazilian (ABNT2 / US, same letter positions); `code` keeps the physical position                                                           |
| Tooltips on every icon button of the app                  | Renato scoped it to the main ones                                                                                                                         |

## Assumptions

| Assumption                      | Chosen default                                                                                                                                                                   | Rationale                                                                                                                                  | Confirmed? |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| Which keys                      | Enter send (exists), Shift+Enter new line (exists), Alt+R record, Enter send voice, Esc cancel recording / reply, Alt+A attach, Alt+M message box, Alt+↑/↓ conversations, ? list | Alt+letter is free in Chrome, Firefox, Edge and Safari and does not collide with typing; WhatsApp Web's Ctrl+Alt combos collide with AltGr | y          |
| Focus on opening a conversation | desktop yes, phone no                                                                                                                                                            | the phone keyboard would cover the history                                                                                                 | y          |
| Tooltip delay                   | 400 ms on hover, immediate on keyboard focus                                                                                                                                     | long enough to not flash while the mouse crosses the bar                                                                                   | y          |

**Open questions:** none - all resolved by the product-owner proxy (Answers).

## Answers

- Q1 which keys: "I accept the default: Enter sends, Shift+Enter breaks the line, Alt+R records, Enter sends the audio, Esc cancels the recording or the reply, Alt+A attaches, Alt+M goes back to the box, Alt+↑/↓ changes conversation and "?" opens the list. Alt + letter does not clash with the browser nor with AltGr. I also agree with leaving "Internal note", Take, Transfer and Resolve without a shortcut: a mistake there is expensive." - criteria 6-9, 13, 14, 15; Out of scope
- Q2 focus on open: "Accepted: on desktop the cursor goes to the box, on the phone it does not. On the phone the keyboard would cover the history." - criterion 4
- Q3 tooltip delay: "Accepted: 400 ms on hover and at once when the focus comes from the keyboard. That way the tooltip does not flicker when the mouse passes over the bar." - criterion 10
- Must never: "I accept the 8 lines and add one: | Alt+↑/↓ opens a conversation other than the one the person saw as next or previous, because the list was reordered (a new message arrived) between looking and pressing | the next/previous is computed from the open conversation, in the order of the list at the moment the key is pressed; a live refresh does not change which conversation is open nor the selection | 13 |" - Must never row, criterion 13b
- Approval conditions 2 and 3 - criterion 20 (Portuguese UI text, "a new shortcut never changes who receives a message or who owns a conversation without a recorded product decision"); unit tests for criteria 16-17 (Mac ⌥R/⌥A/⌥M, AltGr)

## Differences from the source

None - no binding capture; the request is text only.

## Sources

- Renato's request in the project thread, 2026-12-20 - binding - quoted in Problem
- Renato: "save this about shortcuts in a central specification, as a guideline for UI development in the project" (translated) (2026-12-20) - binding - criterion 20
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - non-binding - "Inbox" section, the multi-agent chat this improves
