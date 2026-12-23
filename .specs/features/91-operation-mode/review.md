# Review: 91-operation-mode

**Verdict: approved with fixes** (2026-12-23, fresh reviewer, mostly by reading; `apps/web` tests of the mode run by them). Sound:
lock order, the setup as one transaction, refusal rules, access of `/admin/mode`, tenant isolation, and an api or web one version apart.

| #   | Severity | Finding                                                                                                | Outcome                                                                                      |
| --- | -------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 1   | medium   | An unblock read the status before the locks, so a block at the same moment could skip the mode's check | fixed: the mode's lock, then the row, then the check; tested                                 |
| 2   | medium   | In Individual, people and invitations left in an archived company were not listed                      | fixed: `listedCompany`; tested                                                               |
| 3   | low      | The disconnected-number banner named the company in Individual                                         | fixed                                                                                        |
| 4   | low      | With several blocked agencies and none active, only the first could be unblocked                       | fixed: the picker shows then                                                                 |
| 5   | low      | An empty Details tab in Individual with no active company                                              | fixed                                                                                        |
| 6   | low      | The agency's card kept the old name after a rename                                                     | fixed                                                                                        |
| 7   | low      | "Refresh the page" was wrong advice in `/setup`                                                        | fixed: "Pick another mode"                                                                   |
| 8   | low      | In Individual, an agency with a name of its own cannot be renamed, and a master's invitation shows it  | accepted: only an installation that came from a larger mode has it, and that mode renames it |
| 9   | low      | Guides that sent every mode to Agency                                                                  | fixed                                                                                        |
| 10  | low      | Brand and domain was blank while loading                                                               | fixed                                                                                        |

Test gap left: the brand picker staying for a company with its own brand has a unit test (`hasOwnPanel`), no e2e.

## Follow-up: a blocked mode explains itself (criterion 14, 2026-12-23)

Visual gate by a fresh agent on 16 screenshots (desktop and phone, light and dark): easy to use and well organized passed; clear failed on
two sentences without "only". Fixed with its wording, and with what it found in the code: a second press on the same card brings the
reason back into view, saving takes it away, the text says that people lose access, and a refused save reads the counts again.
A second fresh agent looked at the new screenshots: one sentence could be read as the remaining agency losing access; rewritten with its words.
