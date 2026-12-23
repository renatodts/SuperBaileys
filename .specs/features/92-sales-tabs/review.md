# Review of 92-sales-tabs

**Review:** a fresh reviewer agent, 2026-12-23, over the whole diff, with a database probe and the row's markup in a browser. 1 high, 2 medium, 7 low. No defect of
isolation, access or double counting. One fix pass.

| Finding                                                                                                | Outcome                                                                     |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| H1 A press on a closed sale outside its button opened nothing                                          | Fixed; the e2e presses the name                                             |
| M1 Contacts, Fields could keep the fields of the company before when a read failed                     | Fixed                                                                       |
| M2 An order paid and then canceled is "link to send" or "waiting" when the store offers its link again | Kept, and said in criterion 3: the row must agree with the page of the deal |
| L1 A stage typed and not added was dropped without asking                                              | Fixed: it asks                                                              |
| L2 With two names being saved, only the last refusal was read before closing                           | Fixed: all are waited for                                                   |
| L3 A deal made in the default pipeline pinned it as the person's choice                                | Fixed                                                                       |
| L4 `sending` and `other` have no filter                                                                | Said in criterion 4: they pass by themselves, and "All" has them            |
| L5 A link asked for by the store's panel whose send was lost is not told live to the list              | Accepted: rare, and the next change or visit reads it                       |
| L6 A button still said "store page"                                                                    | Fixed. "Only mine" in Portuguese stays as drawn on the approved screen      |
| L7 The contact and the deal of an order opened over the list                                           | Fixed: in a new tab, as from a deal                                         |

Gates: lint, typecheck, build, docs and ci checks, every unit test (one test of the store's messages, which this change does not touch, failed once in the full
run and passed alone); e2e of components, controls, English, no company, pipelines, the store's specs, new deal, sales panel, deal data, drawer, settings and contacts at
1280x800 and 390x844, with the screenshots looked at.
