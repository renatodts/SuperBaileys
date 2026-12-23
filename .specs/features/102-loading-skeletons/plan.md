# 102-loading-skeletons

While a screen waits for its data it draws the shape of what is coming, softly pulsing, instead of the word "Loading…". Renato asked for it on
2026-12-23 14:40 UTC, for every page and loading state of the panel. It follows AD-054, AD-057 and AD-084. Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with its conditions taken in below: every screen has a
stage (7), a conversation is measured (5), the stages still open are kept in `.specs/STATE.md`, and the final check covers every visible text (8).

**Break the plan:** round 1 - critical: 0, high: 5 - all taken: the hidden text stays outside the inert box (2); "Back to conversations" and the error of a
conversation stay real (4); one skeleton for each section of the sales panel (4); quick replies keep their own words and `role="status"` (4); states without the
word "Loading" are listed (4, 7).

## Problem

Renato (translated): "On the platform as a WHOLE, 'Loading...' keeps showing and causes layout shift. Use skeleton loaders with animation; it can be a
simple animation, but so that there is not so much layout shift. Change all the pages and animation states of the platform."

Today 45 places draw one line of text, 21 px high, where a table, a board, a form or a conversation then appears. Everything below jumps down, and on a page
such as a deal the whole page is empty first. A few more draw nothing at all and then appear (an invitation, a new password, the search of a contact).

## Must never

| Must never                                                       | Mechanism                                                                                        | Criterion |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| Someone clicks or tabs into a thing that is not there yet        | the shapes are `inert` and `aria-hidden`; what works while loading ("Back") stays outside        | 2, 4      |
| Someone who cannot see the screen is not told that it is loading | each skeleton has the hidden text "Loading…" beside the inert box, never inside it               | 2         |
| A failure or an empty list looks like loading for ever           | only the loading branch changes; the failure, the empty state and "Try again" stay as they are   | 4         |
| A list already on screen turns back into shapes on a refresh     | the skeleton takes only the branch where there is no data yet, the one that shows the text today | 4         |
| Movement for who asked the system for less                       | no pulse under `prefers-reduced-motion`                                                          | 3         |

## External behavior

None: CSS and React only.

## Shape

Single module: `packages/ui` gets `skeleton.tsx` and `skeleton.css` (AD-054), and each screen of `apps/web/app` uses it in its loading branch. Each skeleton is
drawn with the classes and elements of the real thing (its table, its card, its list row), with bars in place of the texts, so the height of a row comes from the same
CSS. No rule changes an outcome. Data: none.

- `Skeleton`: the hidden text and, beside it, the inert box of the shapes, which has no box of its own (`display: contents`), so the layout of the parent stays.
- `Bone`: one bar. As text it takes the line height of where it is; as a control it takes the size of a button or a field; as a circle, of an avatar.
- `SkeletonTable`: a table with the columns given, stacked on a phone as the real one.
- `Bones`: the same shape a few times.

## Criteria

### S1 - The component

1. `Skeleton`, `Bone`, `Bones` and `SkeletonTable` exist in `@superbaileys/ui`, with tokens only, in light and dark.
2. What is inside is hidden from the keyboard and from a screen reader, which hears "Loading…" ("Carregando…") instead.
3. The bars pulse (opacity only). With reduced motion they stand still. When they show: criterion 15.

### S2 - Screens no other thread is changing

4. No loading branch below draws a text; each draws the shape of its content, and its failure, empty and "try again" states are the same as before:
   - Inbox: the list of conversations, a conversation (header, messages, message box; "Back to conversations" stays a working button and the error keeps its own branch),
     quick replies (with their own words for a screen reader), the group panel, the contact panel, the sales panel (each section has its own, in its place), and `/c/[id]`.
   - Contacts: list, tags, fields, suggested tags, duplicates, the contact page and its history and activity, joining, erasing.
   - Sales: the board, the deal page, its history, the deals and orders of a contact, the search of a contact.
   - Numbers: the cards, the history line, the bot and history dialogs, the QR code.
   - Bots: flows, knowledge base, reports.
   - Settings: every list drawn by `Rows`, the audit log, privacy requests, the wait before a tab opens, the agencies.
   - Outside: invitation and new password, which are blank today.
5. For a page with what loads and then what is under it, the first row of the content starts at the height where the first row of the skeleton was: at most 8 px of
   difference at 1280x800 and 390x844, on the conversations, contacts, contact, deal, numbers, flows and Settings lists. When a
   conversation opens, its header and its message box move at most 8 px.
6. A button that is working ("Load more") keeps its own size: it keeps its text, with `aria-busy`, instead of changing it to "Loading…".

### S3 to S7 - Screens other threads are changing, each after that thread is on main

7. The same as 4 and 6, as each of them merges:

   | Stage | Waits for                                    | Screens                                                                                                             |
   | ----- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
   | S3    | default of the agents' tools                 | AI agents and their page, skills, connections, credentials, external tools, default tools, transcription, global AI |
   | S4    | variables in flows, then the full page board | the page of a flow, its webhooks, the empty box of the builder's board                                              |
   | S5    | closed sales                                 | closed sales and the one opened beside them                                                                         |
   | S6    | currency of the platform                     | new deal, products and next step of a deal, setup, operation mode, accounts, the store and its events               |
   | S7    | brand and domain of a company                | brand, domain                                                                                                       |

8. When all are done, no visible text says that something is loading (`common.loading`, any `loading*` key and `numbers.historyLoading` are searched in
   `apps/web/app`), and `ui-guidelines` says how a new screen loads.

### S8 - At least one second (Renato, 2026-12-23 16:08 UTC; replaced by S9)

Renato (translated): "About the skeleton, force the effect for at least 1 second, so there is no layout shift, even if it has already loaded."

9. A skeleton that appeared stays for at least 1000 ms, set in one place (`SKELETON_MIN_MS`): an answer, or a failure, that comes sooner waits; one that comes
   later is shown at once. Answers that wait keep the order they came in.
   A skeleton that takes the place of another at once (the sections of a page) goes on with its time, so a page does not wait one second for each part.
10. Only the reading of data waits. What is sent (a message, a save) and what arrives with no skeleton on screen is never held; while one is on screen, any other reading waits
    with it, a second at most.
11. The browser tests build without the wait; a unit test covers the rule.

| Must never                                  | Mechanism                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------- |
| An older answer lands on top of a newer one | who asks later never goes before who waits already (`SkeletonClock.settled`) |
| A screen waits for ever for a skeleton      | the wait has a fixed end, whatever happens to the skeleton                   |
| A message or a save gets a second slower    | only `GET` waits                                                             |

### S9 - 500 ms, only on a new page or tab (Renato, 2026-12-23 17:44 UTC)

Renato (translated): "it is 1 s for everything, as I asked, but now everything feels slow, even small changes like switching chats. What I need is that it stays only for big
changes: a change of page, or of tab in the navigation. And make it 500 ms, not 1 s. The others can have no time limit. When the answer arrives, let it go."

12. The skeletons that appear first after a page opens, or after a tab of the navigation is picked, stay for at least 500 ms. This takes the place of criterion 9; its order of answers holds, and a
    skeleton that takes the place of a held one goes on with its time.
13. Any other skeleton (another conversation, a panel and its tabs, a dialog, a filter, a later part of the same page) is never held: the answer replaces it as soon as it comes. The one exception:
    while a held skeleton is on screen, every reading waits with it, so that answers keep their order (at most what is left of the 500 ms).
14. A page is a new address (path), by a full load or not. A tab is one of `Tabs`; buttons that filter a list are not. It counts
    whoever changes it, a click or the screen itself. A tab with nothing to load holds nothing that is opened later.
15. A skeleton that is not held draws its bars 150 ms late, with its room kept from the start, so a fast answer does not flash.

### S10 - 300 ms on a page, 100 ms on a tab (Renato, 2026-12-23 20:53 UTC)

Renato (translated): "for the platform, changing tabs can have just 100 ms of minimum skeleton. For a page, change from 500 ms to 300 ms."

16. The times of criterion 12 are 300 ms for a page and 100 ms for a tab; the rest of S9 holds. A tab of a category of Bots is an address that loads, but counts as a tab when the person
    comes from another tab of the same category.

## Not covered

- What appears only when there is something to say (the banner of a number with a problem, the switch to receive conversations, the store's orders of a contact) keeps appearing late: room kept for it
  would be empty for most people.
- Closed sales reserve the figures and filters of a company with a store; without one, the room of the filters closes when the list arrives.
- The retention dialog keeps "Counting what would be deleted..." under its form: it is the answer to a button that was pressed, not a list being read.
- The number of rows is a guess (5 to 8). What is under a list with another number of rows still moves.

## Side effects

| Item              | Applies? | Where                                                                                           |
| ----------------- | -------- | ----------------------------------------------------------------------------------------------- |
| Screen or control | yes      | 4 to 6, at both sizes, in both themes                                                           |
| Copy              | yes      | the unused loading keys go from both catalogs; `ui` gets no new words but the shared "Loading…" |
| Docs              | yes      | `packages/ui/AGENTS.md`, web patterns, `ui-guidelines` Components                               |
| Decisions         | yes      | an AD: a loading state is a skeleton with the shape of its content                              |
| Tests             | yes      | one render test of `Skeleton` (inert, announced outside it); looks are checked by hand (AD-114) |

**Side effects check:** S1, S2, S5 and S7 (2026-12-23), in a browser at 1280x800 and 390x844 with the answers of the api held back: the first row, header, chat header
and message box moved 8 px or less on every measured screen (conversations, chat, contacts, contact, sales, deal, numbers, flows, knowledge, reports, people, audit log,
brand). Looked at by hand: the panels of a conversation and of a group, the tabs of Contacts, invitation, new password, closed sales; dark theme on the inbox and the
sales board. Not seen in a browser: service lists (empty in the seed), QR code, dialogs of numbers and of merging. No route, permission or event changed.

S3 (2026-12-23), measured the same way: AI agents and their page, skills, connections, default tools and transcription moved 4 px or less at the top; credentials and external
tools have no data in the seed and use the same rows as each other. Global AI already loads with the rows of Settings.

S4, S6 and S8 (2026-12-23), measured the same way against the simulated store: products of a deal, store, operation mode and an account keep their first row within 8 px on
a phone and 31 px at most on a desktop, where a dialog in the middle of the screen moves with its height. The wide dialogs stay
at the top of the window, so what comes changes only where they end. "New deal" remembers which companies have no store. The account panel shared the class `account` with the menu, which pushed it to the right on a phone: it is `account-details` now.
The whole browser suite passed once with the real second (69 and 12 tests, 8.7 minutes instead of about 4).

**Review:** sent at f7a339d

**Fix pass:** done (S4, S6 and S8 in `review.md`) - Flows shows no buttons after a failed read and both are disabled while it loads; Contacts on a phone draws cards without the names of the
columns; "Export CSV" counts with a skeleton. The full browser run also showed that a conversation being opened took the region name "Conversation" of the real one:
it has no name now.

**Docs check:** `packages/ui/AGENTS.md`, `apps/web/AGENTS.md`, `docs/patterns/web.md`, `ui-guidelines` (Components), AD-119, and the open stages in `STATE.md`.
