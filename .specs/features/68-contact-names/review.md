# Review: 68-contact-names

Fresh reviewer sub-agent, 2026-12-22, over the first commit. No critical finding. One fix pass.

| #   | Severity | Finding                                                                             | Fix                                                         |
| --- | -------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1   | high     | The test of what the AI reads failed: no run id in its reference                    | test fixed; it now proves the AI half of criterion 9        |
| 2   | medium   | A name the customer says to the bot, equal to the address book's, stayed private    | the bot and the AI tool clear `saved_name`                  |
| 3   | medium   | A batch queued before an unlink stored the names again                              | `names_forgotten_at`, and the unlink takes the batch's lock |
| 4   | medium   | The title of a new deal was filled with the address book's name, which the AI reads | it starts with `customerName`, else the phone               |
| 5   | low      | A username replaced the person's own name                                           | usernames are not sent                                      |
| 6   | low      | A name typed while a message waited could be lost                                   | the contact is read again under a row lock                  |
| 7   | low      | Self-hosting text and two plan lines                                                | corrected                                                   |

Accepted: saving a contact in the panel without changing its name does not make an address book name
public; a rollback to the previous release would let bots use such names.
