# Review: production only by version

Fresh reviewer sub-agent on `origin/main...ecd0c73`, 2026-12-22. No path found from a push to `main` or a
manual run to production. `pnpm ci:check` 48/48.

| #   | Severity | Finding                                                                                                                  | Fix                                                |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| 1   | high     | dev api and web in Coolify pointed at the topic branch; dev deploys would fail once it is deleted                        | branch set to `main` before the merge              |
| 2   | medium   | the runbook offered GitHub's release draft, which publishes before tests and deploy                                      | runbook tags with git; the run creates the Release |
| 3   | medium   | the dev webhook route matched `painel-dev.` on any domain, so an agency host of that name would lose its webhooks to dev | exact hosts, asserted by a test                    |
| 4   | low      | workflow tests missed a removed `needs`, tag trigger or swapped uuids                                                    | asserted                                           |
| 5   | low      | `pr.yml` comment said the deploy runs only on `main`                                                                     | corrected                                          |
| 6   | low      | AD-030, 040, 042, 049 did not point to their amendment                                                                   | pointed                                            |
| 7   | low      | guide said the order is not enforced without `read`                                                                      | corrected                                          |

Not verified by the reviewer: GitHub environment rules (Landing step 2), live dev routing.
