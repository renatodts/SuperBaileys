# Review of 122-store-people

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

## S4: the hourly reading and `team.changed` (2026-12-24)

Fresh reviewer: critical 0, high 0, medium 3, low 3. Fixed: notices of one store ask for one sweep until its team is read; at most 25 teams a sweep, so silent stores do not hold the orders; a store that is held is left for the next sweep, and the route answers 503 `busy` instead of waiting; a notice refused while the store is off is written as one of the team; tests of a notice during a reading and of the single hint.

Left open: two readings at the same moment, one asked by an admin and one by the worker, may keep the older list for up to an hour. The next reading corrects it, and it takes two readings that overlap while the team changes.
