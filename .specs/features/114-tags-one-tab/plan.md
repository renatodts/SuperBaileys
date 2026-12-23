# 114-tags-one-tab

Renato, 2026-12-23 20:53 UTC, with a screenshot of the tabs of **Contacts**: can **Tags** and **Suggested tags** be one tab?

**Approved**: 2026-12-23 - product-owner proxy sub-agent: "APPROVE with conditions 1 to 5" - 1 and 2 carried by criterion 2, 3 by 3,
4 by 4, 5 by the visual review - Approved by proxy under Renato's standing authorization of 2026-12-20

**Break the plan:** round 1, fresh sub-agent, 2026-12-23 - high: 4, medium: 5, all fixed in the plan or the build: tags read of another
workspace and a failed read shown as "none" (4), a failed refresh keeps what is on screen (4), the order of the buttons in a dialog,
focus after each decision and at the end (3), the dialogs of apply and join live inside the review (3), the browser test, pairs at the
limit of the api read "100+" (2).

**Side effects check:** screen, copy, realtime, docs, tests - the tag filter of the inbox reads the same hook and kept its place (fixed)

**Docs check:** `docs/user-guide.md`, `apps/web/AGENTS.md`, `docs/patterns/web.md` - the first two changed

**Review:** fresh sub-agent, 2026-12-23 - 2 medium, 4 low, all fixed. Visual review: clear and easy to use passed; a failed read was a red box
inside the notice, now one line as in the contacts list. A second look passed it; the pale
Cancel button it doubted was a picture taken while the theme changed, and is right in a new one.

## Problem

The two tabs are about the same thing. Suggestions waiting for a decision are seen only by who opens the second tab, and
each tab has its own workspace picker. Everything the suggestions tab does (64-tag-suggestions criteria 8, 9, 10, 12, 13, AD-083)
stays possible from the one tab, and what waits is easy to notice without crowding the list of tags.

## Must never

| Must never                                          | Mechanism                                                                              | Criterion |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- | --------- |
| An action of the suggestions tab gets lost          | the lists and the two dialogs (apply, join) move whole; api and rules do not change    | 2, 3      |
| A suggestion of one workspace is shown over another | one picker for the tab; both reads are kept with their workspace, late answers dropped | 1         |
| The list jumps when the suggestions arrive          | the skeleton of the tags stays until both answers came, or the suggestions failed      | 4         |
| Suggestions that failed to load read as "none"      | a line with "Try again" in the place of the notice; the list of tags works without it  | 4         |

## Shape

`TagsAdmin` (`app/contacts/tags.tsx`) owns the workspace picker and draws the notice. `suggested-tags.tsx` keeps its data as the hook
`useTagSuggestions(companyId)` and its lists as `ReviewTags`, a wide `Modal`. No api, database or rule change. The tabs of
Contacts never had an address of their own (they are state of the page), so there is no old link to lead anywhere.

## Criteria

1. Contacts has one tab, **Tags**, in the place of the two, for the same people as before (admins of a workspace and masters), with one workspace picker.
2. WHERE the workspace has suggested names or similar pairs open THEN one notice above the list SHALL say how many of each, with the button
   **Review**, also over an empty list of tags. It is calm: normal text, an outlined button. With nothing open there is no notice. A refresh in
   real time updates it.
3. **Review** SHALL open a wide dialog with what the old tab had: new names (contacts, apply, see contacts, discard, and the text of too many
   open) and similar tags (reason, join, keep separate). Only the groups with something are drawn; when the last one is decided the dialog says
   there is nothing left to review. After applying or joining, the list of tags behind is up to date. "See contacts" closes it and opens the
   Contacts tab with the filter of the suggestion, as today. After each decision focus goes to the row that took
   the place, or to **Close**. When the dialog closes and the notice is gone, focus goes to **New tag**.
4. While the tags or the suggestions load, the skeleton shows; when they arrive nothing moves. A failed read of the suggestions says so with
   **Try again** and leaves the list usable; a refresh that fails keeps what is on screen. A failed read of the tags never says there are none.

## Side effects

| Item              | Applies? | Where                                                                 |
| ----------------- | -------- | --------------------------------------------------------------------- |
| Screen or control | yes      | 1 to 4; visual review at both sizes, light and dark                   |
| Copy              | yes      | new keys in both catalogs, unused ones deleted                        |
| Realtime          | yes      | 2, the `contact` event as today                                       |
| Docs              | yes      | `docs/user-guide.md`, `apps/web/AGENTS.md`                            |
| Tests             | yes      | `e2e/tests/tag-suggestions.spec.ts` follows the new path, no new test |
