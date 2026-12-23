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
