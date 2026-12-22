# Review of 77-store-conversation-link

Fresh reviewer sub-agent, 2026-12-22, at efc7bd0 against `origin/main`, by reading the code.

| Severity | Finding                                                                         | Fix                                                       |
| -------- | ------------------------------------------------------------------------------- | --------------------------------------------------------- |
| medium   | the row of AD-097 in STATE was a placeholder                                    | written                                                   |
| medium   | learning the domain could wait for an admin's change, or fail, before the order | `hearPanel` skips a held store; `learnPanel` never throws |
| low      | a connection pointed at another store kept the domain the old one called        | both columns are emptied with the new address             |

Checked without a finding: `stores_to_send`, hashes of contacts told before, deletes, merges, isolation, the trust in the host,
`safeNext`, the page, both catalogs.
