# Review of 94-fast-ci

Fresh reviewer, 2026-12-23, on the whole diff, all fixed in one pass unless it says otherwise.

1. High: starting an old run of `main` again put it in the group `main` and cancelled the newest, which then never deployed: only a first
   attempt is in the group.
2. Medium: `pnpm e2e -g "<title>"` failed when the title exists at one size only: a stack may have no match, both may not.
3. Medium: a removed browser test was the only proof that a sale being saved cannot be left (a second sale could follow): kept inside the
   test of the new deal form.
4. Low: the packages on the runner were never pruned: pruned above 3 GB.
5. Low: a file dropped outside the conversation has no test any more: accepted.

Of the kept tests the reviewer doubted two: `board`, a card that goes back when the move fails, is removed; `english` stays, because it is the only one
that opens every screen.
