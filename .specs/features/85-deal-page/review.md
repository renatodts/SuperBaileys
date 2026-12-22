# Review of 85-deal-page

**Review:** a fresh reviewer agent, 2026-12-22, over the whole diff. No high finding, 2 medium, 5 low. One fix pass.

| Finding                                                                                            | Outcome                                                                       |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| M1 A live refresh could take the amounts out of the open dialog, and Save closed it without a word | Fixed: what the dialog may change is fixed when it opens, and the api refuses |
| M2 A sale with a problem no longer said its state or its order                                     | Fixed, tested                                                                 |
| L1 The focus was lost after a dialog open for more than 10 seconds                                 | Fixed: coming back to the box counts again                                    |
| L2 A closed deal was called lost, and a refused read key blamed two keys                           | Fixed: each request has its own texts                                         |
| L3 A won deal left without products said it was being sent and canceled at once                    | Fixed, tested                                                                 |
| L4 The first send after a renewal could repeat the id of a lost one                                | Fixed: a link that goes away forgets it                                       |
| L5 A contact with no WhatsApp address is offered "Send"                                            | Accepted: as before, very rare, and the refusal is clear                      |

Gates: lint, typecheck, unit tests of web, db and api, build, docs and ci checks; e2e of the store, orders, sales, funnels, new
deal and English at 1280x800 and 390x844, with the screenshots looked at.
