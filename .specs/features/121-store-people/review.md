# Review of 121-store-people

Fresh reviewer sub-agent, one round, by reading. No critical or high finding. All criteria met after the fixes below.

| Finding                                                                                     | Severity | What was done                                                                  |
| ------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------ |
| A link took the store before the deals, and a won deal takes them the other way: a deadlock | medium   | the store is held shared, as a sale of the store does; a test has both at once |
| Sales of a linked person without an owner were given only after a good list                 | medium   | the daily check gives them also without a list                                 |
| Turning on could answer an error after it was done, when the store could not be read again  | low      | the reading of the team is skipped                                             |
| A choice could show the old value for a moment when an event came during its reload         | low      | the choice stays until a newer reading; any newer answer is shown              |
| The empty state did not say when people appear                                              | low      | it does                                                                        |

## Visual review

Fresh sub-agent on 28 real screenshots (1280x800 and 390x844, light and dark: alert, connection, people, linked, error, list,
empty). First round failed on Clear and on Beautiful: the Portuguese word for "link" also means to call and to turn on, the part had
the name of a page of Settings, the error did not say of whom, and the alert had uneven room. All four fixed, and one toast now
takes the place of the one before. Pending people stay red in the list of the store, as every other problem there.
