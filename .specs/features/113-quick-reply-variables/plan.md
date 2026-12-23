# Quick replies: the same variable marks and list the flows have

## Problem

In Settings, Service, Quick replies, the Text box shows `{{nome}}` (the customer's name) as any other word, and the person has to read the
help line to know which variables exist and type them. A name that does not exist looks right until an agent inserts the reply and sees the
braces in the message box. Asked by Renato on 2026-12-23, with a screenshot of the dialog: have here the highlight the flows already have.

When this ships, the Text box of a quick reply marks its variables, lists the two it can use, and shows the others as wrong.

## Must never

| Must never                                              | Mechanism                                                               | Criterion |
| ------------------------------------------------------- | ----------------------------------------------------------------------- | --------- |
| The screen offers a variable the message box won't fill | the list and `fillReply` read the same names, in `lib/quick-replies.ts` | 2         |
| A stored reply can no longer be saved                   | an unknown variable is marked, never refused                            | 3         |
| The flow editor changes                                 | the component only moves; what is new in it is optional                 | 5         |

## Shape

1. `apps/web/app/bots/[id]/variable-field.tsx` moves to `apps/web/app/variable-field.tsx`, and its rules from `bots.css` to
   `variable-field.css`: it is no longer only of the flows; `globals.css` imports it right after. The `group` of a choice becomes optional: a choice without one is drawn
   with no heading.
2. `apps/web/lib/quick-replies.ts` gains `REPLY_VARIABLES` (the two names), read by `fillReply`, and `replyVariables(tr)` for the field.
3. `apps/web/app/settings/quick-replies.tsx` uses `VariableField` in the dialog and `VariableText` in the rows of the list. The text comes from
   state, no longer from `FormData`; `required` and the limit of 4096 stay.

No api, database or stored text changes.

## Criteria

1. In the dialog of a new or existing quick reply, each `{{x}}` of the text SHALL be a mark, as in a flow's text.
2. Typing `{{`, pressing the field's button or clicking a mark SHALL open the list with exactly the contact's name and the name of whoever
   answers, each with its variable; keys, picking and Esc work as in the flows, and Esc with the list open does not close the dialog.
3. A variable that is not one of the two SHALL be marked in the alert colour with the flows' sentence under the field. Saving still works:
   an agent reads the message before sending it, and the braces stay in sight there (57-inbox-replies criterion 8).
4. The rows of the list SHALL mark the variables of their text the same way, never cut in half by the limit of two lines.
5. The flow editor SHALL look and behave as before.
6. The help line says that `{{` opens the list, instead of listing the names the list now has.

## Out of scope

New variables for quick replies (contact fields); a mark in the message box or in the `/` list of the chat; refusing a save in the api. No other
text of the panel is filled with variables without this field (searched: `fillReply`, the bot engine's `run.ts` and `http.ts` are the only ones).

## Side effects

| Item              | Applies? | Where                                                                  |
| ----------------- | -------- | ---------------------------------------------------------------------- |
| Screen or control | yes      | 1 to 4, both sizes, light and dark; the list opens over a modal dialog |
| Copy              | yes      | two labels and the help line, in both catalogs                         |
| Docs              | yes      | `ui-guidelines.md` 18, `apps/web/AGENTS.md`, the user guide            |
| Everything else   | no       | nothing stored, sent, logged or read changes                           |

## Tests

`apps/web/test/quick-replies.test.ts`: every variable offered is filled by `fillReply`, and one not offered stays (the claim of the first
row of Must never). The screen is checked by hand and in the visual review: no new browser test (looks are not essential, AD-114).

## Assumptions

- Q1 mark an unknown variable, or refuse to save it as a flow does? Mark only: a person reads the text before it leaves.
- Q2 keep the help line? Yes, shorter.

**Open questions:** none.

## Answers

Approved by proxy under Renato's standing authorization of 2026-12-20, by a fresh product-owner agent on 2026-12-23. Q1: mark only. Q2: one
shorter line. Conditions: the text saved is what was typed, both names passed as known, no "Contact" heading, the visual review also covers
the open list, an unknown variable and a long reply, `canvas.spec.ts` passes unchanged.

**Break the plan:** 2026-12-23, a fresh agent: one high (a save through `FormData` would store an empty text), one medium (choices without a
group would not be drawn), two low (the import of the css, a mark cut at the end of a row). All taken, in Shape and criterion 4.

**Side effects check:** 2026-12-23, every row walked: screen (both sizes, light and dark, in a browser) and copy (both catalogs) apply; no route,
table, job, log, stored text or message changes - no gap found.

**Docs check:** 2026-12-23, `ui-guidelines.md` 18, `apps/web/AGENTS.md` and the user guide changed; no new decision (AD-118 is about flows).

**Review:** 2026-12-23, a fresh agent: no high or medium; one low, the outline of a mark at the start of a row lost its left edge.

**Visual review:** 2026-12-23, a fresh agent, 24 screenshots: clear and easy to use passed. Not organized: the list passed the edge of the dialog
on a phone, the outline in a row touched the next letter, and the text of a mark in a row was too light.

**Fix pass:** 2026-12-23, all four fixed; a second fresh agent looked at 22 new screenshots and passed the three. Left out: "click" said on a phone and the button to save lit beside the warning (the sentence is the
flows' own, and saving is allowed), a taller box, a hint for the shortcut and the heading of the list, which this change did not bring.
