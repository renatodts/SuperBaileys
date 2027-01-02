# One tab for the choices of the installation

**Approved:** 2027-01-02 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes, all taken: the texts
of Currency and branding, and the three holes below. The idea itself was approved by Renato.
**Review:** a fresh code reviewer (1 medium, 3 low) and a fresh visual reviewer (clear passed; 2 medium, 4 low).
**Fix pass:** done - `docs/store-contract.md` named the old tab; loading draws the real lines, so nothing moves; the lock of the currency says whose store it is;
the branding block is a region as the others; cancel and a refused save are tested. Left out, older than this change and of shared components: the reason told twice in the
dialog of the modes, no close button in the small question, the row of tabs with no hint that it scrolls on a phone, the green of the switch in the dark.
A second fresh visual reviewer: the three pass; 2 low, optional, left out (a lock on the currency's select, an icon on a block that failed).
**Side effects check:** screen, copy, docs, decisions - one doc missed, fixed.
**Docs check:** `docs/user-guide.md`, `docs/self-hosting.md`, `docs/store-contract.md`, `docs/decisions.md`, `.specs/ui-guidelines.md` changed; `apps/web/AGENTS.md` says nothing false.
**Break the plan:** round 1 - critical: 0, high: 3, all taken - Save is off while the mode picked is the one in use (4); what is picked or answered lives only
while the dialog is open, which does not close while it saves (4); the e2e of the modes opens the dialog, and the unit and English lists follow.

## Problem

Settings › Platform has seven tabs, and three of them hold one control each that almost never changes: Operation mode, Currency and SuperBaileys
branding. Renato, 2027-01-02 (translated): "can't these menus be combined into something general? suggest". The coordinator suggested one tab,
Installation, with three blocks parted by lines, each with its title, one short sentence and its control; the other tabs stay and the old links lead
to the new one. Renato: "I liked it!".

## Must never

| Must never                                                    | Mechanism                                                              | Criterion |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| A link kept by somebody opens another tab                     | the three ids are names of the new tab in `OLD_TABS`                   | 2         |
| One setting that cannot be read hides the other two           | each block reads, fails and tries again on its own                     | 3         |
| A choice loses what protected it (confirmation, lock, reason) | the same api, dialog, lock and answers as before; only the place moves | 4 to 6    |

## Shape

1. `lib/settings.ts`: the tab `installation`, before Audit, in place of `mode`, `currency` and `powered-by`.
2. `app/settings/installation.tsx` (its blocks in `installation-block.tsx`): one card with a block for each of `OperationMode`, `PlatformCurrency`, `PlatformPoweredBy`. A block has its
   title and sentence on the left and its control on the right; on a phone the control goes under them.
3. The mode shows the one in use and a button that opens the cards in a dialog with Save and Cancel.

No api, database or environment change.

## Criteria

1. WHEN the super-admin opens Settings › Platform THEN the tabs SHALL be Accounts, Workspaces (where it showed before), AI defaults, Installation and Audit
2. WHEN an address with `tab=mode`, `tab=currency` or `tab=powered-by` is opened THEN Installation SHALL open and the address SHALL follow
3. Installation SHALL show Operation mode, Currency and SuperBaileys branding in one card, parted by lines, each with a title, one short sentence and its
   control; IF one cannot be read THEN only its block SHALL say so, with "Try again"
4. Operation mode SHALL say the mode in use; WHEN "Change mode" is pressed THEN a dialog SHALL offer the modes as cards, with the same reasons for a mode that
   cannot be picked, and Save off while the picked one is in use; closed without saving, it SHALL open again with the mode in use; WHEN it is saved THEN the dialog SHALL close, a toast SHALL say so and the block SHALL show the new mode; not saved, the dialog SHALL stay with the error
5. Currency SHALL ask before it changes, as before; WHILE a store is on, it SHALL be locked and the sentence SHALL say why
6. The branding switch SHALL save at once with a toast, as before

## Out of scope

| Excluded                                              | Why                                                      |
| ----------------------------------------------------- | -------------------------------------------------------- |
| Other tabs of Platform (AI defaults, accounts, audit) | Renato approved that they stay as they are               |
| The notice and the line of the version                | they are of the whole category, over and under every tab |

## Side effects

| Item              | Applies? | Where                                                                     |
| ----------------- | -------- | ------------------------------------------------------------------------- |
| Screen or control | yes      | 1 to 6; both sizes, light and dark; visual review                         |
| Copy              | yes      | both catalogs                                                             |
| Docs              | yes      | user guide, self-hosting, store contract, `ui-guidelines.md` (Settings 5) |
| Decisions         | yes      | AD-155, amending AD-144 (2): "operation mode and currency are a tab each" |
