# Review of 108-release-notes

Fresh reviewer, 2026-12-23, at a852ae1: 5 medium, 4 low, none higher. It compiled v1.0.0, updated it to this branch, went back
and moved it to images, with the real services. All nine are fixed.

| #   | Finding                                                                                  | Outcome                                                                                       |
| --- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | medium: the restore of a compiled install dropped the database before reading the backup | checks the backup, restores into a second database, then replaces                             |
| 2   | medium: a failed backup went on, and `up` then started the new version                   | one chained block that says "Backup complete"; `docker compose start` brings the old one back |
| 3   | medium: the backup does not restore on a new server as written                           | the guide says to install and start that version there first                                  |
| 4   | medium: moving to the images skipped the breaking changes and the backup                 | both are the first step of that paragraph                                                     |
| 5   | medium: the changelog left out the changed rule of the store contract                    | listed as a breaking change                                                                   |
| 6   | low: relative links lead nowhere in a Release and in `/install`                          | full addresses, with a test                                                                   |
| 7   | low: `--yes` without a version could accept notes nobody saw                             | the notes are printed with `--yes` too, and the guide names the version                       |
| 8   | low: a step for the operator stood under "Fixed"                                         | moved to the breaking changes                                                                 |
| 9   | low: a compiled backup does not say its version                                          | the update starts by printing it                                                              |

Not proven here: that the token of `release` may create the Release (403 in v1.0.0). The next version tag shows it; the notes are also in
the summary of the run, to make the Release by hand.

## Second review: v0.1.0 (2026-12-23)

A fresh reviewer read the change to `v0.1.0`. No blocking finding: gate, channels, notes and installer work once the tag
`v1.0.0` is gone, and refuse or move nothing while it exists. Four low findings, all fixed: the commit to compare the first
migrations with, a word in the install guide that no image exists before `v0.1.0`, old clones that keep `v1.0.0`, and the
link of `SECURITY.md`. The decision became AD-129, because other pull requests took AD-127 and AD-128.
