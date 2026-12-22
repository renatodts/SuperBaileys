# Review of 86-agency-first-company

Fresh reviewer, 2026-12-22, on the whole diff: no high or medium finding, 5 low, all fixed in one pass.

1. No test asserted the company of an agency made with `masterSelf`: asserted.
2. The migration's test had no limit and checked little of the audit row: the agencies have a limit of 0, the whole row is checked.
3. The self-hosting guide said every agency has a company, which the CLI's `agency add` makes false until `company add`: said.
4. This file and the plan's two check lines were missing: written.
5. AD-060 did not point to AD-106: it does.
