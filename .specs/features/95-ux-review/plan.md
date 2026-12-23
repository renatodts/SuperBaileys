# 95-ux-review

Every screen, tab, state and flow of the panel was opened in a seeded copy of the app (247 captures, computer and phone, both roles) and read as an
operator would. This plan fixes what was found and adds a first-steps list and a guided tour. Renato asked for it on 2026-12-23 03:03 UTC, and allows
changes of behavior that keep the direction of the product; each one is listed in "Behavior that changes". It follows AD-054, AD-057, AD-084, AD-102 and
AD-108. Dev only.

**Approved**: by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with its conditions taken in below: default tools
get a tab, reading photos is a tool, no paragraphs over the lists of Bots, one onboarding piece at a time, nothing shown to accounts that are already set up,
the agency's own brand in the welcome.

**Break the plan:** 14 findings, all taken: when the welcome may open (15), a second number of the same contact (5), one route for the first steps (14), a board
that starts hidden (11), tour as a native dialog (16), first visible tab (9), a place for every control (9 to 12), merge of keys and an old api (13), the e2e specs
named (Side effects), what a bad link says today (8), the action of each state of a number (7), chips from what is applied (1), a formatter of its own (3), who
gets the tour (16).

## Problem

What was found, worst first:

| Where    | Finding                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Bots     | nine sections side by side; company picker, a paragraph and a form stacked above each list; "agent" names both a flow and an AI agent |
| Bots     | `/bots/connections` is wider than the page and its right side is cut; the text of a menu option has no room in the step panel         |
| Bots     | a flow opens on its settings, with the board below the fold; an AI agent is four long cards in a row                                  |
| Inbox    | three selects and a switch take half of the conversation list; the header wraps to two lines with two ways to the contact             |
| Inbox    | a message of another day shows the day without the hour, and nothing separates the days; two dialogs have no title or close button    |
| Contacts | "Start conversation" when one exists; the red "Erase data" is the loudest button; a hole in the grid                                  |
| Sales    | a lost deal shows its next step in green                                                                                              |
| Numbers  | numbers with a problem are mixed with the others; the banner repeats the page; every detail has the same weight                       |
| Sign in  | an unknown password link says "not found, refresh the page", and no bad link shows a way out                                          |
| All      | empty lists are one line of loose text; phones and dates are written in different ways; small touch targets                           |
| New user | nothing says where to begin                                                                                                           |

## Must never

| Must never                                              | Mechanism                                                                                | Criterion |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------- |
| Something that could be done before is gone             | each control moved is listed with its new place                                          | all       |
| An old address stops working                            | no route changes; categories and tabs are drawn over the same addresses                  | 9         |
| A filter hides conversations without the person knowing | with the filters closed, each active one is a chip with its name                         | 1         |
| What was typed is lost when a tab changes               | the tabs of a flow and of an AI agent stay mounted                                       | 11, 12    |
| The tour gets in the way of answering a customer        | only on the inbox with no conversation open, once, and Esc or "Not now" ends it for good | 15, 16    |
| The tour points at something that is not there          | a step whose target is not visible is skipped                                            | 16        |
| A person sees a first step they may not do              | the list is only for who manages, and each step follows the rights of its page           | 14        |

## Criteria

### S1 - Inbox, contacts, sales, numbers and sign in

1. **Filters.** The list has the tabs and one button "Filters" with the number of active ones. It opens company, queue and tag, each with its label, and
   "Clear filters". Closed, each filter that is applied (a tag is not, in Groups) is a chip whose X removes it. On the phone they open in a side
   panel, as in the other lists. The switch to receive conversations is one line; its text shows only
   when it says something to act on (off, at the limit, not saved).
2. **Conversation header**, one row of actions at 1280 px: Contact and Sales, Transfer, and the main action. Mark as read in WhatsApp and "Return to the queue"
   are in "More options", as on the phone. The link "See contact" goes; the name opens the contact's page.
3. **Days.** A line with "Today", "Yesterday" or the date separates the days, and each message shows the hour; an event stays without one. The day is the reader's. The same in the
   contact's history. The conversation list and the numbers keep their own form.
4. Transfer and Resolve are dialogs with a title, a close button and a footer. Transfer lists queues and people as rows.
5. **Contact page.** With a conversation the main button opens it, and "Start on another number" stays beside when a connected number has none; without one it
   starts it. "Erase data" is quiet: red only in its dialog.
   Dialogs of new contact, import and merge have a title and a close button.
6. **Sales.** The next step of a lost deal is neutral.
7. **Numbers.** Numbers with a problem come first, keeping their order while a dialog is open; the button follows the state: Connect, Connect again (logged out, blocked,
   code expired) or Stop (running, reconnecting). The banner does not show on this page. The card keeps phone,
   bot, queue and last activity; "show when the customer is typing" and what the sync of the history brought are in "Details"; the card keeps one line of the sync.
8. **Shared.** `EmptyState` (icon, title, one line, one action) in every list with nothing; a part of a card keeps its line. `phoneText` writes every phone. A bad link of
   invitation or password says so and leads to where a new one is asked. On the phone every button and link of a row is at least 40 px high.

### S2 - Bots

9. Four categories, each with tabs on its page, over the same addresses: **Flows**; **AI agents** (Agents, Skills, Knowledge base, Default tools); **Integrations** (AI connections,
   External tools, Credentials, Transcription); **Reports**. Who may not open a tab does not see it, as today; a category leads to the first tab the
   person may open. The company's autofill by AI goes to Default tools; the agency's default tools and usage are there and in AI connections, which has no company picker.
10. Every page has one head: title, company picker (with more than one), and its main button. "New flow", "New AI agent" and the others open a dialog. A flow is a
    "flow" in every text; "agent" is the AI one. "Create with AI" names the builder. No page is wider than the window at 1280x800 and 390x844.
11. **Flow page.** Tabs "Flow" (first, with the board filling the window) and "Settings" (settings, where it is used, delete). Save, Active and "Create with AI" stay on top.
    A problem opens the tab that has it, and "show on the board" opens the board, which fits the view when first shown. The text of a menu option takes the whole line.
12. **AI agent page.** Tabs "Instructions" (name, connection, model, instructions), "Tools" (tools, reading photos, skills, external tools) and "Advanced" (temperature,
    size of the answer). The notice about data sent to the provider stays by the model. An error opens the tab that has it. The tester stays beside. Duplicate and Delete are in "More options".

### S3 - First steps and tour

13. `users.onboarding` (jsonb, default `{}`): `tour` and `steps` with the day they were finished or dismissed. `GET /me` returns it; `PATCH /me/preferences` sets it, only the
    person's own, one key at a time merged in SQL. Without the field (an older api) nothing is shown, and a failed save still ends it on screen. People who exist when the migration runs see the tour once too.
14. **First steps**, for who manages a company, in the empty side of the inbox (above the list on the phone, collapsed): connect a number, invite the team (not in individual
    mode), create a quick reply, build a flow, take a conversation. One route, `GET /me/first-steps`, answers for the companies the person manages in the active agency, under RLS.
    Not shown while the welcome is up, with no company, or when all was done at the first load. "Hide" ends it.
15. **Welcome**, once, on the inbox with no conversation open (known only after the address is read), with the brand of the agency: name, one line, where to find it again, "Start the tour" and "Not now".
16. **Tour**: a light over the real screen and a card with title, one line, "2 of 8", Back, Next and Skip. Conversations and their tabs, filters, where to answer, then each
    item of the menu the person has, and the profile, where "Take the tour again" is. On the phone the menu is one step. Arrow keys and Esc work, focus stays in the
    card, reduced motion is respected, and it measures again when the page changes. It is a native modal dialog, so no shortcut of the page runs under
    it. Who cannot open the inbox does not see "Take the tour again". `Tour` lives in `packages/ui`; where the card goes is a pure function.
17. Both languages, light and dark.

## Behavior that changes

| Change                                                                                       | Why                                                                         |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Mark as read and return to the queue go to "More options"                                    | used seldom; the header fits one line and Resolve is always in one place    |
| "Start conversation" opens the one that exists                                               | the api already refused or reused; the button now says what happens         |
| A new person is welcomed once with a tour; who manages a company sees what is left to set up | the panel had no way in: an empty inbox said nothing about what to do first |
| A flow opens on the board                                                                    | the board is what people open a flow for                                    |

## Side effects

| Item              | Applies? | Where                                                                                                                                                            |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit sentence    | no       | a preference of the person, as the others of the profile                                                                                                         |
| Tenant isolation  | yes      | 14: read under RLS                                                                                                                                               |
| Browser tests     | yes      | queues, crm-tools, ai, ai-tools, ai-extra, transcription, reports, http, knowledge, mcp, number-bot, builder, history, english; seeded people have seen the tour |
| Access            | yes      | 9, 14                                                                                                                                                            |
| Error texts       | yes      | 8: used or expired link                                                                                                                                          |
| Realtime          | yes      | 14: rereads on `number` and `message`                                                                                                                            |
| Migration         | yes      | 13: one column with a default                                                                                                                                    |
| Screen or control | yes      | 1-17                                                                                                                                                             |
| Copy              | yes      | both catalogs; keys of what goes are removed                                                                                                                     |
| Contact data      | no       | reads only                                                                                                                                                       |
| Decisions         | yes      | AD-116: Bots in four categories, a flow is never called an agent; AD-117: onboarding saved per user                                                              |

**Side effects check:** walked for each slice. Tenant isolation: first steps read under RLS, tested against another company of the same agency. Browser tests: every spec of the list ran on both sizes; only a new user of the seed has not seen the tour. Access: 403 for who manages nothing. Realtime: the card rereads on `number`, `message` and `conversation`. Migration: one column with a default, additive, so the version before runs beside it. Copy: keys in both catalogs. No gap left open.

**Docs check:** ui-guidelines (filters, empty state, day lines, area pages, tour), user guide, web map, AD-116 and AD-117.

## Slices

S1 (1-8), S2 (9-12), S3 (13-17), one PR each; then all screens are captured again and compared.

## Out of scope

New reports, a new design for Settings and the sales board (approved by Renato), changes to customer messages.
