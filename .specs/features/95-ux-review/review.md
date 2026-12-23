# 95-ux-review - review

Each slice had a fresh reviewer and one fix pass.

## S2 - Bots

Twelve findings, none high; all fixed except as noted.

1. (medium) An upload that ended, or a page that was read again, closed the text being typed. Fixed: only the dialog of that document closes.
2. (medium) "Remove key" failed behind its dialog. Fixed: the dialog runs it, says the error and stays busy.
3. (medium) "Create" could be sent twice while the new page opened. Fixed: the button stays off (`leaving`).
4. (medium) The warning about a model that reads no photos was on another tab than the model. Fixed: on both.
5. (medium) Blocks of the phone's sheet had 34 px. Fixed: the small size is only for a wide screen.
6. (low) A chip or a header row taken off in a dialog was lost without a question. Fixed: `dirty`.
7. (low) "New server" did nothing while the list was missing. Fixed: off until it loads.
8. (low) The board moved back after a block was dragged. Fixed.
9. (low) The notice about the provider was far from the model. Fixed.
10. (low) A trigger that needs hours or minutes did not say where they are. Fixed: a link to the tab.
11. (low) AD-116 without status and date; an old comment. Fixed.
12. (low) Two names for the external tools on one screen. Fixed in the texts of the panel.

## S3 - First steps and tour

Eleven findings, all fixed.

1. (high) "Take a conversation" was undone when it was resolved. Fixed: it reads what a person took or sent.
2. (medium) "Invite your team" counted the admin's own invitation and never another master. Fixed.
3. (medium) The tour opened with its card out of place. Fixed: the dialog opens before the first measure.
4. (medium) Next had no focus on the first step, and the window had a ring. Fixed, with the browser test.
5. (medium) A new step was not read aloud for sure. Fixed: one live region that stays.
6. (medium) The open first steps did not fit a small phone. Fixed: they scroll and leave room for the list.
7. (medium) "All set" was never seen on a computer. Fixed: the state lives above the open conversation.
8. (medium) The checks had few tests. Fixed: `packages/db/test/onboarding.test.ts`.
9. (low) A very short window cut both cards. Fixed: they scroll.
10. (low) An attendant was told to connect a phone. Fixed: their own text.
11. (low) A dismissed welcome could come back when the page was left at once. Fixed: `keepalive`.

## After - every screen captured again

281 captures compared with the 247 of the start. One regression found, from S1: the list of products of a deal
had a letter on each line, because the new rows of the transfer dialog reused its class `pick-list`. Fixed with a
class of its own (`choice-list`) and a check in `e2e/tests/new-deal.spec.ts`.

The run on `main` after S3 failed in two tests that the branch had not run: the exact answer of `/me` in
`read-receipts-api.test.ts` did not know `onboarding`, and `knowledge.spec.ts` found the empty list and "Saved" at
the same time, as both are a status. Both tests fixed; every package's suite ran green after it.
