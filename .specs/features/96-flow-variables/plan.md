# Variables in flows: highlighted, picked from a list, and only the ones that exist

## Problem

In a flow's texts a variable such as `{{nome}}` looks like any other word, on the block and in its panel, and the person has to know its
name and type it. A name that does not exist is accepted and the customer gets a hole in the sentence, or the braces themselves.
Asked by Renato on 2026-12-23, with two screenshots of the Message block: highlight them, offer a dropdown over everything else when the
person wants one, and avoid letting unavailable ones be used. In the same hour Renato asked that removing a block moves from a loose link to a
three-dot menu beside the panel's close button.

When this ships, every variable is a mark in the text, typing `{{` or pressing the field's button lists what can be used at that point of the
flow, and a flow cannot gain a variable that nothing fills.

## Must never

| Must never                                                  | Mechanism                                                                                                     | Criterion |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------- |
| A bot in production stops because of this rule              | the rule runs only when a flow is saved; `checkFlow`, which every run calls, does not change                  | 6         |
| An old flow can no longer be edited                         | the save refuses only a name the stored flow did not already miss in that same step                           | 7         |
| A variable another bot or a webhook gives is called missing | the api reads the flows that lead to this one, through any number of bridges, and the webhooks of all of them | 5         |
| Another company's variable names are shown                  | flows, webhooks and fields are read by the flow's company, under the caller's tenant                          | 5         |
| What is typed is changed or lost by the highlight           | the field stays a native `textarea` or `input` with its plain text; the marks are a layer behind it           | 1         |

## Shape

1. `packages/bot-engine/src/variables.ts` (new, pure, no runtime import, exported as `@superbaileys/bot-engine/variables`): splits a text into
   words and variables; the texts of a step that take variables; which variables each step can use; the ones missing. The web imports this
   same file, so screen and api cannot disagree.
2. `packages/db/src/bot-variables.ts` (new): what comes from outside the flow (webhooks, bridges), the check of a save. `updateAgent` calls it;
   the builder asks it not to, and checks once after all its flows are stored, since they may lead to each other, against the flows as they were
   before (none for a new one). The builder's undo is not checked.
3. `GET /bot-agents/:id` gains `outside: {vars: {name, from: 'webhook' | 'flow', label, own?}[], loops}`: `own` marks this flow's own webhooks, which
   the screen replaces with its live list; `loops` says a bridge leads back here, and then what this flow saves is available in all of it.
4. `apps/web/app/bots/[id]/variable-field.tsx` (new) with rules in `apps/web/lib/variables.ts` (new); used by every text of a step that takes
   variables. `canvas.tsx` marks them in the block's line.
5. `SidePanel` gains `actions`, drawn before the close button; `MenuItem` gains `danger` and `icon`.

**What a step can use:** the contact's name (`nome`), the contact's fields, what comes from outside, and what a step before it saves: a step
gives its variables to every step reachable from the output that saves them (an answer; the fields of an AI route, only by that route; what is
saved from a response, by both outputs). A question that saves to a contact field also gives that key, because the run keeps it as a variable in a
group or when the field is gone; it is accepted and not listed. A step no path reaches from the start yet is offered everything the flow saves.

## Landing

| One-way door | Literal shape                                                | Alternative rejected                                                   |
| ------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 1. Problem   | 422 `invalid_flow` with `{stepId, code: 'unknown_variable'}` | a rule inside `checkFlow`: running bots with an old mistake would stop |

The stored flow does not change.

## Criteria

1. In the panel, each `{{x}}` in a text that takes variables SHALL be shown as a mark in the accent colour, following the text as it wraps
   and scrolls; copy, paste, undo and typing stay the browser's own.
2. A variable is what the engine fills: `{{x}}` with or without spaces, in any case; a condition matches exactly. In an HTTP step an invalid name
   such as `{{1}}` is text for the other system: neither marked nor refused. Elsewhere, a `{{x}}` the step cannot use, or one whose name is not valid, SHALL be marked in the alert colour with a sentence under the field that names it.
   Nothing is marked as missing before the contact's fields were read.
3. Typing `{{` or pressing the field's variable button SHALL open a list at that place, over every panel, dialog and scroll box and inside
   the window; it filters by what is typed after `{{` (name or label, ignoring accents); arrows move, Enter or Tab picks, Esc closes only the list.
   A click on a mark opens it to swap that variable. Picking writes `{{x}}` whole and puts the cursor after it.
4. The list SHALL have only what the step can use, in two groups: the contact (label and variable) and this service (variable and where it
   comes from), this service first. With nothing found it says so.
5. What comes from outside is the variables of the flow's webhooks and, for every flow that leads to it by a bridge its start reaches, directly or
   through others, its webhooks' and what can be used at that bridge. A webhook made or edited on the screen counts at once.
6. Saving a flow with a new missing variable, in a text or as the variable of a condition, SHALL answer 422 and store nothing, from the editor and
   from the builder; the builder's model gets the problem in words, and is told to leave out what only a webhook not made yet would give.
   The editor opens the first block with the problem, and the draft stays. A flow already stored keeps running and can be switched on.
7. A save SHALL accept a name the stored flow already misses in the same step, against what comes from outside today: a webhook deleted later never
   traps a flow. The mark stays.
8. The variable of a condition SHALL be picked from a list of what comes from this service at that step; one that is stored and missing stays
   selected, called not available.
9. On the board, the block's line SHALL mark variables as in 1 and 2, and never cut one in half.
10. "Remove" of a block SHALL be in a three-dot menu beside the close button, in red with a trash icon; without permission to edit there is no menu,
    no variable button and no list, only the marks.
11. A `{{` typed where no variable is filled (a menu option, the AI's goal) SHALL show one line under it saying so.
12. On a phone the list stays above the keyboard (`visualViewport`), and is part of the panel's dialog, which is modal there.

## Out of scope

Quick replies of the inbox (their three variables are another list), menu options and the AI's goal, where a variable is not filled today;
renaming a variable everywhere it is used.

## Side effects

| Item                                            | Applies? | Where                                                                                     |
| ----------------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| Error texts                                     | yes      | `problemTexts` in both catalogs; `problemForModel` for the builder                        |
| Tenant isolation                                | yes      | 5                                                                                         |
| Screen or control                               | yes      | 1 to 4, 8 to 10 at both sizes; the panel is a modal sheet on a phone                      |
| Copy                                            | yes      | both catalogs                                                                             |
| Dependency                                      | yes      | web gains the workspace package `bot-engine`, only its file without imports; Docker image |
| Decisions                                       | yes      | one AD                                                                                    |
| Migration, queue, realtime, audit, contact data | no       | nothing stored changes                                                                    |

## Tests

`packages/bot-engine/test/variables.test.ts` (what each step can use, the ones missing), `packages/db/test` (criteria 5 to 7),
`apps/web/test/variables.test.ts` (where the list opens, what picking writes), one browser path added to `canvas.spec.ts`.

## Assumptions

- Q1 block the save, or only warn? Block, but only for what is new (6, 7).
- Q2 offer a variable that exists only on some of the paths? Yes: the bot already writes the sentence without it.

**Open questions:** none.

## Answers

Approved by proxy under Renato's standing authorization of 2026-12-20, by a fresh product-owner agent on 2026-12-23, with conditions, all written above
(2, 6, 7, 10, 11, 12). Q1: block only what is new. Q2: yes, with no warning.

**Break the plan:** 2026-12-23, a fresh agent: five high, six medium, one low, all taken: fixtures that save before the source exists, webhooks and the
builder, the builder's baseline, a field's key as a variable, bridges in a circle, what a bridge really carries, own webhooks, what counts as a
variable, Esc, the keyboard of a phone, the builder's board without alerts, the button outside the label. On invalid names the two
disagreed: refused, except in an HTTP step.

**Side effects check:** 2026-12-23, each item of the table walked: texts in both catalogs, reads by company, both sizes in a browser, one AD; the
web image copies the whole workspace, so the new dependency needs nothing there.

**Docs check:** 2026-12-23, AD-118 in `STATE.md` and `docs/decisions.md`, the `AGENTS.md` of bot-engine, db and web, `ui-guidelines.md`, the user guide.

**Review:** 2026-12-23, a fresh agent: no high, two medium, six low; in `review.md`.

**Fix pass:** 2026-12-23, all eight fixed, with tests for the two medium ones.

## Sources

- Renato's messages of 2026-12-23 in the project thread - binding
- `.specs/STATE.md` AD-032, AD-036, AD-057, AD-062, AD-065, AD-066, AD-073, AD-084 - binding
