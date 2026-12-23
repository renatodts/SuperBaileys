# Review of 90-account-list

Fresh reviewer, 2026-12-23, on the whole diff: no high finding, 2 medium, 3 low, all fixed in one pass.

1. Medium: a password link that arrived after another account was opened closed that account's panel and named nobody: the link's note
   has the name, and only the panel it came from closes.
2. Medium: the shared `Pager` counted from the last answer in Contacts, so Next did nothing after a failed page: Contacts passes the
   page it asked for.
3. Low: no test expected an attendant in the list, nor the order of the names: both asserted.
4. Low: the failed list, the failed panel and the late answer had no test: one browser test.
5. Low: a NUL in the search answered 500: refused with 400.

Open: count the rows of `messages` in production before the version tag; its index is built while writes wait.
