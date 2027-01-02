# UI guidelines

The rules every screen of `apps/web` follows. A feature thread reads this file before it plans or
builds a screen, and its plan names any rule it departs from (with an AD row). Started by
17-chat-focus-keys (AD-037) at Renato's request: "save the shortcut rules in a central
specification, as the project's UI development guideline".

Every text of the panel (labels, tooltips, group names, dialog titles, errors, spoken labels) is a
key in both catalogs, English and Portuguese (AD-084, [web patterns](../docs/patterns/web.md#texts)).
Code, comments and this file are English (AD-041).

## Visual review

Asked by Renato on 2026-12-23. **Every change or addition to a screen passes this before its pull request
merges**, whatever its size.

1. Take real screenshots of each changed screen, on desktop (1280x800) and on a phone (390x844), in light
   and dark, in its main states: with content, empty, open (menu, dialog, panel), with an error.
2. A fresh sub-agent that sees images, and that did not build the change, looks at them. It gets the
   screenshots, who uses the screen and for what, and this file; never the builder's opinion or the diff.
3. It answers pass or fail, with the reason and the place in the image, for each of the three:
   - **Clear:** easy to understand, with no ambiguity in names, states or what a button does.
   - **Easy to use:** the operator finds the next step at once and gets there with few presses.
   - **Beautiful and organized:** well structured, with order of importance, room and grouping that lower
     the cognitive load.
4. What fails is fixed, captured and looked at again by a reviewer until the three pass. A finding that is
   left out needs its reason in the pull request.
5. The pull request says so in "How I tested": `Visual review: clear, easy to use, organized` with what was
   found and fixed. A change with nothing to see writes `Visual review: no screen changed`.

## Labels and hints

Added by 65-i18n-web at Renato's request.

1. A label is short: the name of the field, nothing in brackets. Limits, units, format, examples and
   "optional" go in a hint under the field (`Hint` in `apps/web/app/ui.tsx`), tied to it with
   `aria-describedby`. A detail that does not help to fill the field is left out, and a hint never
   explains an internal rule.
2. A label or hint that depends on another choice follows it: the address of an AI connection says
   it must be OpenAI compatible only for a custom provider, and where the account id goes only for
   Cloudflare.
3. A text fits both languages at 1280x800 and 390x844: the Portuguese one is often the longer.

## Look

- The "Glass" design in `apps/web/app/base.css`: tokens `--ink`, `--muted`, `--glass`, `--sheet`,
  `--solid`, `--line`, `--rim`, `--shadow`, `--accent`, `--action`, `--radius`. Use them; never a
  raw colour outside `base.css`. Light and dark come from `light-dark()`, never from `prefers-color-scheme`:
  the person may have picked the other one (AD-127).
- Icons only from `Icon` in `apps/web/app/visual.tsx` (one stroke path each, 24 px grid).
- Dialogs use `Modal` from `@superbaileys/ui` (native `<dialog>`, Esc closes, focus inside); the
  phone navigation uses `Drawer` (native modal `<dialog>` from the left, AD-054). See Components.
  A dialog or menu is drawn inside the row that opens it: `modal.css` sets its own text size, weight, alignment and wrapping, so
  a cell's `nowrap` never reaches it.
- Every screen works at 1280x800 and at 390x844 (the two `pnpm e2e` projects).

## Phone navigation

Added by 37-mobile-drawer (AD-054), at Renato's request: the bottom bar had too many items.

1. At 820 px wide or less there is no bottom bar. The top bar shows a menu button ("Open menu")
   before the brand; it opens the drawer with every item of `navItems(me)` (`lib/nav.ts`), the
   workspace's name when there is only one. 821-1060 px keeps the top row, wider the side rail.
2. Ways to open: the menu button, or a horizontal drag that starts on the top bar. A drag from the
   left edge also opens it, but only as best effort: Safari and Android may take the edge for Back,
   so never tell users to rely on it. Ways to close: a drag left on the drawer or the backdrop, a
   tap on the backdrop, Esc, "Close menu", or an item. Focus goes back to the menu button.
3. Gesture rules and thresholds live only in `packages/ui/src/swipe.ts` (tested): 10 px axis lock,
   a mostly vertical move never moves the drawer, 40% of its width or 0.4 px/ms settles it, an
   interrupted drag goes back to where it began. A screen with a sideways scroller keeps it: an
   edge touch inside a box scrolled away from its start does not open the drawer.
4. Items are at least 44 px tall and show their full label. The page behind does not scroll.
5. A new main area is a new `navItems` entry, never a second menu. The one exception is Settings
   (AD-102): its own menu of categories, beside the content or in a drawer opened by the button that
   names the current category. That drawer has no swipe, which belongs to the main menu.

## Settings

Added by 82-settings-page (AD-102), approved by Renato on 2026-12-22 after he refused a menu of 13 items.

1. Few categories, tabs inside. A new setting goes into a tab that exists; a new tab needs a name that
   says what is in it; a new category needs a subject that none of the others has. A category of one
   screen (Privacy) has no tabs, and its main action is on the line of the title.
2. A screen has the title, the workspace when it is of one, the tabs with the main action at their end,
   and one card or one list. No paragraph over a list: details go in a `Hint` next to the field.
3. Lists use `Rows`: a name with one line under it, one status or role, and a chevron. The rest,
   dangerous actions too, is in what the row opens: a `Modal`, or a `SidePanel` for a person.
4. The tab and the workspace stay in the address.
5. **A subject is in one place** (Renato, 2026-12-24): never the same tab in two categories. What has a version of the
   workspace and one of the platform is one screen, with a selector at its top. A tab is named by what is in it, never "General", and
   holds only things of one group. What is chosen once for the whole platform and seldom changes is a block of **Installation** (AD-155): its name, one
   short line and the control at the end. The menu goes from the person and the workspace to its parts, then to the platform, parted by lines.
   **A choice that applies to everything a person does is in My profile**, never in the menu or panel of one
   conversation, contact or deal, where it reads as being about that one (Renato, 2026-12-23). Its description
   says what others will see.
6. What exists only for several workspaces shows only in the operation mode that has them (AD-111):
   ask `severalWorkspaces(me)`.

## Components

Added by 41-base-components (AD-057), so new screens and the bot builder look and behave the same.
All of them come from `@superbaileys/ui`.

1. `Modal`: a short task or a question. Give it a `title` (it then has a close button) and put
   the actions in `footer`; `size="wide"` for a list inside it. Focus goes back to the opener.
2. `SortableList`: any list a person orders (stages, fields, steps). Each row has a handle; a
   drag moves it after 6 px, a click on the handle does nothing, and the keyboard works (Space or
   Enter picks, arrows, Home and End move, Space or Enter drops, Esc cancels). One move at a time;
   the row stays where it was dropped while the api answers. No arrow buttons for ordering.
3. `SidePanel`: edit an item without leaving its list. Docked on the right above 820 px (wrap the
   list and the panel in `.side-panel-host`), a sheet from the right at 820 px or less. Esc and
   the close button close it; with unsaved changes, ask before discarding. With `over` it is the
   sheet at every size, for the details of a row of a wide list, which must keep its layout
   (the Won tab of Sales).
   What is about the contact of a conversation goes in a tab of its panel (`app/chat-panel`,
   AD-108), beside the messages, never in a dialog over them.
4. `SectionNav`: a page with several sections (Bots). A side list above 820 px, one row that
   scrolls sideways at 820 px or less; only that row scrolls sideways, never the page.
   An area has few categories; their pages are tabs in one head: the category, the workspace, the
   main button, then the tabs (`BotArea`, AD-116).
5. `Card`: a titled region of a settings or editor page, with an optional one-line description
   and actions in the header. Use it instead of a bare `section` with an `h2`. A box has the same room
   at the top as at the sides, from its own padding and never from the margin of what is inside.
6. `Switch`: anything a person turns on or off (a tool, "Active", "Allow voice messages").
   Added by 48-screen-layout (AD-062): no checkbox in the panel; `busy` while the api answers,
   never one that saves at once in the same dialog as a form with **Save**: there it is a field of the form (AD-131),
   and an optional one-line `description` under the label. Radios and selects stay as they are.
   Exception: a mode button in a toolbar (Internal note in the message box) is a plain button with
   `aria-pressed` and a highlight colour while on, never a switch inside or beside it; its name
   stays the same in both states, and a second click turns it off.
7. `ChipsInput`: a list of short values (keywords, hours, fields, select options, tags). A
   separator (comma or Enter by default, per field) turns the text into a chip; paste splits;
   Backspace on an empty box removes the last chip. `restricted` with `suggestions` picks only
   existing items and keeps their DB ids (tags, CRM fields). `validate` marks a bad chip in red.
   Chips are low, with clear room between them, and the X draws no border of its own.
8. `Menu`: secondary actions behind one button (the phone chat header's "More options"). Arrows,
   Home and End move, Esc closes and returns focus; a toggle is a `menuitemcheckbox`, one of several choices
   a `chosen` item inside a `group` with its heading (the theme, in the menu under the person's name). A right click
   opens `ContextMenu`, whose actions must also have a button or a key.
   **A destructive action exists only inside this menu**, never as a button or link in sight, even when
   it is the menu's only item: delete, remove, discard, block, cancel an invitation. It is the last item
   (`danger`), with the `trash` icon or one that says it better. The menu sits beside the title of a page
   or card, before the close button of a `Modal` or `SidePanel` (`actions`), or at the end of a row, and
   may hold other actions too (Renato, 2026-12-23).
   **One action with other ways to do it** is a split button: the common one, filled, joined to a `Menu`
   with the others (`.split-button`, the form of a new deal). A button says what happens now, not what happened the
   first time: read the state first, then name it (AD-132).
   Destructive is written in **red text, never on a red background**, in the menu and in the button that
   confirms in the dialog it opens (`button.danger`), the only place where that button is used.
   A line of a form being filled (a header, an option) keeps its small X, and so does a chip.
   **Two menus near each other** (Renato, 2026-12-24): three dots never have a fill, and on a line inside a card or
   panel they have no outline either, so the menu of the whole stands out. `menu.css` does it for a `li` or `tr`; elsewhere, `.ui-menu-quiet`
   around it. **A short choice with a clear icon each** (the theme) is one row of icons, `compact`: it leaves the menu open.
   `MoreMenu` (`apps/web/app/ui.tsx`) is the ready button: give it the item's name and its actions.
   **A button looks like a button**: the main one is filled, every other one has a visible outline
   (`--edge`), even alone at the end of a panel; none is loose text (Renato, 2026-12-23). Only a link inside
   a sentence and the way back are text. Buttons in a row have room between them, and actions of different kinds are parted by a line: `Sep`,
   which a switch draws by itself. A row that gets crowded moves its lesser actions into this menu.
9. Workspace pickers open on the workspace the person used last (stored per user in the browser),
   unless a link names one; then the default workspace; then the first.
10. Creating an item of a list (a number, a field, a tag, a workspace) is a "New ..." button that sits
    beside the list or picker of that same thing (New workspace, beside the list of workspaces), which
    opens a `FormDialog` (`apps/web/app/form-dialog.tsx`: first field in focus, error over the
    buttons, asks before losing what was typed); no add form above the list. Settings and facts of one item are a `Card`;
    on a phone a header with more than two actions keeps the primary one and puts the rest in a
    `Menu` "More options", and a filter row longer than the search box moves into a `SidePanel`
    "Filters" (with " · n" for the filters that differ from the default).
    The conversation list has the same at every width: one button "Filters", and with it closed each
    filter that is applied is a chip with an X (95-ux-review).
11. A board of cards (Sales) moves a card by a handle button, never by the whole card: mouse and
    finger drag with a placeholder and edge auto-scroll, and Space/Enter, arrows, Esc on the
    handle with a live announcement; the move sends `PATCH {stageId?, after}` (AD-064).

12. A list with nothing in it is an `EmptyState` (`apps/web/app/ui.tsx`): icon, what it is, at most
    one line, at most one action. A line of loose text is only for a part of a card.
13. One thing picked from a list in a dialog (a person, a department) is a row of `.choice-list`, never loose
    buttons. Every dialog has `title` and, with actions, `footer`.
14. In a conversation the days are separated by `DayLine` and each message shows only its hour. A phone is
    written by `phoneLabel`, everywhere.
15. What destroys data asks first in a dialog, whose confirming button is `button.danger` (red text, see 8).
16. The page of a thing with much to set (a flow, an AI agent) opens on what the person came to do;
    the rest is in tabs that stay mounted, and an error opens the tab that has it.

17. The first visit is a welcome, a short tour and the first steps (AD-117): each is seen once and each has
    a way out in one press. A step of the tour is a title and one line about what the person gets; a new page
    of the menu gets one step, a new button does not.
18. A text that takes variables, in a flow or in a quick reply, is a `VariableField` (`apps/web/app/variable-field.tsx`),
    never a bare box: it marks the variables, lists the ones this text can use and names the ones nothing
    fills. A list that opens over a panel or a dialog is a `popover` inside it (the top layer, no
    `z-index`), fits the visible window and takes its own Esc.
19. `Skeleton`: a screen, list or panel that is loading (Renato, 2026-12-23). Never the word "Loading": draw
    the shape and size of what comes, so nothing jumps when it arrives. What already works (title, tabs,
    filters, a way back) is real from the start; a button that needs the data is there, disabled. A button that
    is working keeps its own words. On a new page it stays for 300 ms,
    and on a tab for 100 ms, even when the data is already here; anywhere else (another conversation, a
    panel, a dialog, a filter) it leaves as soon as the answer comes (Renato, 2026-12-23). `api()` and `Tabs` do
    this, so a screen does nothing for it. A wide dialog keeps its top in place (`.modal-wide`).
20. Items of a list with more than a name (a tool, a server, a setting) are parted by a light line
    (`--line`) with even room above and below; groups are parted by more room and a heading. The name
    stands out, its status sits beside it, the explanation is muted under it, and the action is always at
    the same end. The eye must tell where one item ends (Renato, 2026-12-23).
21. A setting that follows a default from above (the installation's) says so on the item
    itself: "On" or "Off", "Using the global default" and an edit button. Changed here, it becomes a
    `Switch` with a "Use default" button that goes back (AD-120). What is on from above and cannot be
    changed here (global skills and MCP servers) is a list to read only, shown when it has something and
    never when it is hidden from that person: nobody has to open the global page to know what applies.
22. An editor on a canvas takes the whole page, with bars floating over it: zoom, fit, undo and the
    keys people know from other editors (AD-122). A squeezed canvas inside a page is not an editor.
23. A field of an amount is `MoneyInput` (`apps/web/app/money-input.tsx`, AD-121): the currency's symbol inside it, no hint about
    the currency. An amount on screen comes from `moneyLabel`, or `orderMoneyLabel` when it is of an order of the store, which has its own currency.
24. What an action answers ("Saved.", "Workspace created.") is a toast, never a line that appears in the page:
    nothing on screen moves because of an answer (Renato, 2026-12-23, AD-125). `useToast('success')` from
    `@superbaileys/ui`, called only after the api said OK. In the page stays only what is of the page: the
    error of a form, beside it; a failed read with "Try again"; a state that lasts. The error of an action with
    no form (a menu of a row, a switch, a drag) is `useToast('error')`: it waits to be closed. What must
    be acted on is `'warning'`, and waits too. A button that copies says so in itself: `CopyButton`.
25. A text that a customer or a colleague wrote (message, name, tag, field, email) can be one long link with
    no space. In a list it is cut by an ellipsis, elsewhere it breaks (`overflow-wrap: anywhere`), and a grid
    that holds it has `minmax(0, 1fr)` columns: it never makes its box wider than its place (Renato,
    2026-12-23).
26. **A large card of information** (a WhatsApp number, a contact, a deal) has one structure (Renato,
    2026-12-23): `Card` with an `icon`, the name with its state beside it, and one line that says which one it
    is; then `Facts`, one `Fact` per line on a soft background, parted by light lines, with the icon beside
    the name, the value in the middle and what can be done with it at the end; then `CardFoot` for what is only
    good to know. An action of a line is secondary: an outline with no fill (Renato, 2026-12-24). Never a row
    of names and values of different widths, with links loose between them.
27. A dialog has room for what it holds (Renato, 2026-12-23): `Modal` is 560 px, enough for a label and its help
    in one line; `wide` (720 px) for a list or a form of two columns; `small` (430 px) only for a question, a
    code to read or a welcome.
28. One dialog saves in one way (Renato, 2026-12-23). Either everything waits for "Save", switches too, or every
    control saves at once and the dialog has only "Close". A switch that saves by itself above a disabled "Save"
    reads as not saved: put it in another card or dialog. What works well for everyone is on from the start,
    not one more thing to turn on.
29. **Every form has the same structure** (Renato, 2026-12-23): `Fields`, `FieldGroup` and `WithUnit` of
    `packages/ui/src/form.tsx`, never a grid of its own. A field is its name, its control and at most one short
    line of help under it. In a row the three line up, however long one of them is. A field that would be alone
    in half a row takes the whole row. Fields filled together sit under a title, with a light line before the
    next group. What a number counts goes inside the field, at its end ("12 hours"), never in the name or in
    the help. An example of what to type is a placeholder; what the person needs to know while typing is help.
30. **A switch says what happens when it is on** ("Bot answers this contact"), never a negative ("Don't use
    bot"), even when what is stored is the opposite.
31. **The filters over a list are one row that fits its width** (Renato, 2026-12-23): the search, then what
    chooses, then a `Sep` and the switches. What does not fit goes to the next line whole. A filter that came
    from a link ("Contact: ...") is a chip on a line of its own under the row, with its way to clear it: its
    text is a person's, so it can be long. On a phone the search stays and the rest goes behind "Filters";
    a lone switch sits under the search instead.
32. **A chat scrolls only its messages** (Renato, 2026-12-23, AD-133): they are the children of `ChatScroll`, with the
    box to type under it, always in sight, also in a low window. It follows new messages; for who scrolled up it stays
    still and shows a round arrow, which becomes "New messages" when one arrives. What the person sends goes to the
    end (`toEnd`), older messages come in with `hold`. In a `SidePanel` it goes with `fill`. What sits between the
    title and the box is short, or scrolls by itself.
33. **A list with a search shows its results in its own place** (125-inbox-search, AD-146): the field is always in sight
    under the title, also on a phone; from two characters the results take the place of the list and its filters, and
    its X or Esc bring the list back as it was. Different kinds of result come under headings, a kind with nothing
    is not shown, and what comes late never moves what is on screen. What opens from a result leaves the results there.

34. **Never write that a change is saved** ("Each change is saved at once"): show it, with the toast of 24, also for a switch that saves by
    itself (Renato, 2026-12-24). And a help text never speaks of the screen it is on as if the work happened there.
35. **A model of an AI connection is a `ModelField`** (133-model-picker, Renato, 2026-12-25), never a bare box: it opens the connection's
    models and searches them while the person types. Any long list that comes from outside and may lack something is a `ComboBox`: what
    is typed is kept, with a note when it is not on the list. Esc gives back what was there. A short, closed list stays a `select`.

## Focus

The cursor is where the person's next keystroke belongs. Losing it costs a click per message.

1. **After an action, focus goes to where the work continues.** In the chat that is the message
   box: after Reply, after a send succeeds or fails, after cancelling a reply or a recording,
   after picking or removing an attachment, after toggling Internal note. On a new screen with
   one main field, that field.
2. **Never disable the field the person is typing in while a request runs.** A disabled element
   drops focus to the page. Keep it editable and take what is sent out of the field at the press,
   committed at once (`flushSync`), so a key typed while the request runs is never mixed with it;
   on failure put it back in front of what was typed since (`takeText` / `restoreText` in
   `lib/composer.ts`). A second submit while the request runs does nothing (a ref, not only
   state), and the field is free as soon as the api answered, not after a refresh.
3. **Async results never steal focus.** A request that settles later takes focus back only if
   focus is still in the same area or on the page body (`mayRefocus(placeOf(...))`). A live
   refresh (SSE) never moves focus.
4. **No automatic focus on a phone** (`(pointer: coarse)`): it opens the keyboard over the
   content. Gestures the person makes (tap Reply, send) may focus.
5. **A dialog returns focus** to the control that opened it when it closes.
6. Move focus after React has rendered the element enabled (the chat's `focusBox` effect), not in
   the same tick as the state change.

## Keyboard shortcuts

All shortcuts live in one registry: `apps/web/lib/shortcuts.ts` (`SHORTCUTS`). The listeners, the
tooltips and the Keyboard shortcuts dialog read it, so a key is never bound twice or shown wrong.

To add a shortcut:

1. Add an entry: `id`, `label` (a key), `group` (a dialog section), `when` (`idle`,
   `recording`, `always`), `keys`, `handled` (`dispatch` for a document listener through
   `matchShortcut`, `native` when the focused element already handles it, like Enter in the box).
2. Keys:
   - Alt + a letter (matched by `KeyboardEvent.code`, so a Mac's ⌥ that types a symbol still
     matches), Alt + ↑/↓, or a bare Enter / Esc / ? inside its scope.
   - The flow editor has its own keys (AD-122, `scope: 'editor'`): bare letters, and Ctrl or ⌘ only for
     what every editor does with it (save, undo, redo, copy, paste, duplicate, select all). They act only
     through `editorShortcut`, never while typing, in a dialog or a menu, or with the canvas covered
     (Ctrl+S is the exception: it saves from a field too). The rest of this list is for every other screen.
   - Never Ctrl or ⌘ (browser and OS shortcuts: reload, close tab, copy, tab search); never
     Alt + ←/→ (back/forward); never the letters E, I, N, U or ` (Option on a Mac types accents
     with them: ⌥N is the tilde dead key).
   - Nothing matches with Ctrl or ⌘ held (AltGr on Windows ABNT2 is Ctrl+Alt), on a dead key, or
     on auto-repeat (holding a key never runs an action many times).
   - The unit tests in `apps/web/test/shortcuts.test.ts` walk the registry and fail on a
     forbidden key or two live shortcuts with the same keys.
3. Scope: dispatch through `shortcutAllowed(id, placeOf(document.activeElement), dialogOpen())`.
   Shortcuts act from their area (for the chat: the composer, the conversation list, the timeline,
   the page body) and never from another field or while a modal dialog is open. A key that is not
   used keeps its normal effect (do not `preventDefault` it).
4. A shortcut runs the same handler as its button, behind the same disabled check. It never does
   what no button does.
5. A shortcut never throws work away silently (a draft, an attachment, a recording): it does
   nothing instead (`canSwitchConversation`).
6. **Product rule:** a new shortcut never changes who receives a message (for example Internal
   note) or who owns a conversation (Take ownership, Transfer, Return to Waiting, Resolve) without a
   product decision recorded in `.specs/STATE.md`. A key pressed by mistake there costs more than
   the click it saves.
7. Cover it in `pnpm e2e` (press the real keys in Chromium) and in the unit test.

Today's shortcuts (inbox):

| Group   | Action                | Keys              | Where                        |
| ------- | --------------------- | ----------------- | ---------------------------- |
| Message | Send                  | Enter             | message box                  |
| Message | New line              | Shift + Enter     | message box                  |
| Message | Cancel reply          | Esc               | chat, while replying         |
| Message | Attach file           | Alt + A (⌥A)      | chat                         |
| Message | Go to the message box | Alt + M (⌥M)      | chat                         |
| Voice   | Record voice note     | Alt + R (⌥R)      | chat, box empty              |
| Voice   | Send voice note       | Enter             | focused Send while recording |
| Voice   | Cancel recording      | Esc               | chat, while recording        |
| Chats   | Next / previous       | Alt + ↓ / Alt + ↑ | inbox, no draft              |
| Chats   | Keyboard shortcuts    | ?                 | inbox, outside text fields   |

The flow editor's keys are the `flow-*` entries of the registry; `?` lists them there.

The labels shown on screen come from the catalogs, through `apps/web/lib/shortcuts.ts`.

## Tooltips

- Use `Tip` from `apps/web/app/keys.tsx` around a button: `<Tip label="…"
  shortcut="record">…</Tip>`. It shows the label and, with `shortcut`, the keys as keycaps from the
  registry (⌥ on a Mac, Alt elsewhere).
- Shows after 400 ms of mouse hover and at once on keyboard focus (`:focus-visible`); never on a
  tap; hides on leave, blur and Esc. Drawn in the top layer (popover), so scroll boxes never cut it.
- The wrapped control keeps its own accessible name and carries `aria-keyshortcuts={ariaKeys(id)}`
  when it has a shortcut. Do not also set a native `title` on it (two tooltips).
- Give a tooltip to icon-only buttons and to the main buttons of a screen; not to every button.
  Buttons with visible text need one only to show a shortcut.
- `Tip` wraps with `display: contents`: a CSS rule written as `.parent > button` must also match
  `.parent > .tip-anchor > button`.

## Copy

- Descriptions (a tool's or a setting's one-line text, helper lines under a title, empty states)
  are for the person using the panel: say what the item is for and guide them in general terms.
  Do not explain the product's internal rules, limits or prerequisites there (for example "needs
  at least one document"); when a prerequisite blocks an action, show it where it blocks, as the
  disabled reason or an error. Renato asked for this on 2026-12-21.
- A name must be clear alone, to someone who never saw the screen (Renato, 2026-12-23). A WhatsApp number
  is always called that in full, never just "Number", which reads as a figure; a server of tools is an
  "MCP server", never just "server". The short form is fine right after the full one, in the same title
  or sentence. The one exception (Renato, 2026-12-23): the page of the WhatsApp numbers is "Devices" in the
  side menu, in its title and where a text sends someone to it, because the full name took two lines of the
  menu. Its button and every other text still say "WhatsApp number".
- A label is the conventional term of the field ("API key", "Incoming webhook secret", "API URL"), never a
  description made up for it ("secret of what we send"). The help under it says in one short sentence what
  it is for (Renato, 2026-12-23).
- A button says what happens when it is pressed: one that opens details is "See details", not the action
  that is inside.
- The operation modes are called Personal and Workspaces. The name is "Workspace" on screen and in the guides, in both languages.
  The panel is described by what it organizes (conversations, contacts, people), never by the kind of customer it is for. No screen
  says organization or agency. Code, commands, addresses and the database say workspace too (AD-139).
