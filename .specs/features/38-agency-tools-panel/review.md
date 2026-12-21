# Review: 38-agency-tools-panel

Fresh reviewer sub-agent on the branch diff against `origin/main` (da5777c), before the fix pass.

**Verdict:** not ready - 2 medium, 3 low, 2 nits.

1. Medium - the e2e used `check()`/`uncheck()`, but the box changes only after the api answers,
   so Playwright would see no change. Fixed: `click()` then an `expect`.
2. Medium - the e2e had no cleanup; a failure would leave Calculator hidden for the seed agency
   and break `ai-tools.spec.ts`. Fixed: `finally` restores the agency's list.
3. Low - the panel showed a tool as on when the installation keeps it off (no search provider,
   turned off in Admin › AI). Fixed: `getHiddenTools` returns the installation reason and the panel
   shows it.
4. Low - the agent page's link can sit next to another reason when a tool is both hidden and off
   for the installation. Left: hiding is still one of the blockers there, and the panel now shows
   the other reason.
5. Low - no test for the failure path of a save or the master-only link. Left: both are screen
   states with no rule behind them; the api and db rules have tests.
6. Nits - a bare `<a>` (left: the other Bots pages use plain links too); the load error was a
   muted line (fixed: `ErrorLine`).
