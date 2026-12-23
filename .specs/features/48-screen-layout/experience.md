# Experience document: screen migration

The consolidated experience the backlog item asks for before approval. The same content, with
HTML prototypes beside screenshots of today's screens, is published for Renato at
https://claude.ai/artifact/J6aoeTC1roE2CgKzZmsTfU (Portuguese, product copy). Screens are named by
their English meaning (AD-041); the strings in quotes are the product copy.

Method: every screen and tab opened in the `pnpm e2e` stack on `9587f88` at 1280x800 and 390x844
as the master (`mara@`), an admin (`ana@`) and the super-admin (`sara@`), read against the audit
findings 7-14 and the UI guideline.

## Delivery

1. Components and copy: `Switch`, `ChipsInput` (optional database ids), `Menu`; every checkbox
   becomes a switch, every comma or line list becomes chips; the remembered company; the
   Transcription empty state.
2. Screens: contact page in cards; Numbers in cards with the history in a dialog; "New number",
   "New field" and "New tag" in dialogs; Sales filters behind one button on a phone; the
   phone conversation header with a "More options" menu.
3. Deal order: drag a Sales card to any place of any stage, by mouse, finger or keyboard, saved
   for everyone.

## Components

- **Switch**: on/off with the label beside it and an optional help line under it. Saves at once
  when the option belongs to the page ("Don't use bot"); inside a form it counts on "Save".
- **ChipsInput**: each list item is a chip. A separator in the box, Enter or Tab confirms;
  separators are set per field (comma and line break by default, line break only for a select
  field's options, so "Campinas, SP" stays one option) and are read from the box's value, not
  from key presses (Android keyboards send none); pasting "a, b, c" makes three; Backspace in an empty box removes the last; duplicates are dropped; an invalid piece is
  marked and blocks the save with the field's message. With suggestions, a chip keeps the
  database id (tags, fields); restricted fields take only suggestions.
- **Menu**: a "More options" button opening a list of actions; arrows move, Enter runs, Esc closes
  and returns focus.

## Screen by screen

| Screen                         | Change                                                                                                                          | Part    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Inbox list                     | no layout change; "Mark as read" becomes a switch                                                                               | 1       |
| Conversation                   | "Internal note" and "Bot in this conversation" become switches; phone header: today's primary action + "More options"           | 1, 2    |
| Resolve dialog                 | "Remember my choice" becomes a switch                                                                                           | 1       |
| Contacts list                  | no change                                                                                                                       | -       |
| Contact page                   | cards per area (Service, Tags, Fields, Deals, Conversations, Activity); tags as chips; switches                                 | 1, 2    |
| Contacts › Tags                | "New tag" in a dialog; remembered company                                                                                       | 1, 2    |
| Contacts › Fields              | "New field" in a dialog; select options as chips; remembered company                                                            | 1, 2    |
| Contacts › Import              | remembered company                                                                                                              | 1       |
| Sales board                    | remembered company; "My deals" switch; phone filters behind "Filters"; manual card order                                        | 1, 2, 3 |
| Deal page                      | no change                                                                                                                       | -       |
| Numbers                        | a card per number; history in a dialog; "New number" in a dialog; remembered company                                            | 1, 2    |
| Bots › Flows (list, editor)    | "Active", "Simulate an attendant", linked numbers and "Resolve the conversation" switches; hand-off keywords and hours as chips | 1       |
| Bots › AI chat step            | route fields as chips                                                                                                           | 1       |
| Bots › AI agents               | tools, skills, MCP tools switches; CRM tags and fields as restricted chips with ids; auto-fill switch                           | 1       |
| Bots › Skills, MCPs            | "Show to the agency" switch; remembered company                                                                                 | 1       |
| Bots › Knowledge base, Reports | remembered company                                                                                                              | 1       |
| Bots › Transcription           | empty state without an AI connection; "Transcribe audio" switch; remembered company                                             | 1       |
| Bots › AI connections          | the agency's default tools as switches                                                                                          | 1       |
| Group bot                      | keywords as chips; participants with switches                                                                                   | 1       |
| Team, Admin                    | "I will be the master of this agency" and Admin › AI default tools as switches; layout already done by 45-default-org           | 1       |
| Profile                        | no change                                                                                                                       | -       |

## Layouts

- **Contact page** (prototypes for both sizes): above 820 px a two-column grid, "Fields" (two columns of facts, "Edit fields" in its header) on the left; "Service", "Tags", "Deals" stacked on the
  right; "Conversations" and "Activity" full width below; "Delete contact" last. One column on a
  phone.
- **Numbers** (prototypes for both sizes): header "WhatsApp numbers" with "New number" at the right. Each number a card:
  nickname and status badge, facts (Company, Phone, Bot, Last activity), actions
  ("Connect" and the others of today), and the history line with "Details".
- **Sales on a phone**: one row with the search box and "Filters · n"; the panel holds Company,
  status and "My deals". Cards have a drag handle; a placeholder shows the landing place.
- **Conversation on a phone**: back, name, today's primary action ("Take" or "Reopen" when
  allowed, else "Resolve") and "More options" with every other allowed action in today's order
  (Deals, Contact, Transfer, Return, "Resolve" when not primary) and "Mark as read"
  as a switch item.
- **Transcription without a connection**: the card shows "No AI connections yet." and
  "Add connection" (masters) or "Ask a master to create an AI connection." (others).

## Help texts and shortcuts

Each screen's title line, card descriptions, empty states and tooltips were read against the
ui-guidelines Copy rule (guide the person, never explain internal rules).

- Transcription: "Ask a master to create an AI connection." over a disabled form becomes the
  empty state of criterion 13; the help line under the connection select stays.
- Numbers: the history block's "Requests in the last hour: 0 of 40 (the Sync recent history button uses up to 20)" explains a limit; it moves into the "Details" dialog as "Requests in the last hour: 0 of 40", and the limit shows only when it blocks the button (disabled reason).
- Contact page: the two switch descriptions stay as written; section headings become card titles.
- Sales on a phone: the filter button reads "Filters" or "Filters · n".
- Every other screen: no copy change found.
- Shortcuts: none added or changed; the chat's Alt+↑/↓, Alt+A, Alt+M, Alt+R and ? keep working on
  a phone header with the menu (the menu has no shortcut).
