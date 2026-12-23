# Review

Code: fresh reviewer, 2026-12-23, by reading. Screens: fresh reviewer on 22 screenshots (1280x800 and 390x844, light and dark).

## Taken

- While a deploy runs the version from before the column, a store could end up sending with the switch off and no way to stop it. The view says what is
  true (`paused` only when it does not send), and stopping works whenever it sends.
- Confirming **Save and stop sending** stops first, so a field that is refused no longer holds the stop back; starting stays last.
- A field changed and changed back is no longer an edit, so it cannot undo what another admin saved meanwhile.
- The choice made with the store off is told to the other open pages.
- Without the outgoing secret, turning the sending on is kept, and it starts when the secret is saved.
- Texts: what the stop button does, the limit of the discount, the e-mail note beside the sending, whether a secret is set in its own empty
  field, a button to **Connection** when the secret is missing, and a phone's switch beside its name.

## Not taken

- An admin who stops the sending in the seconds a deploy takes, through the old version, has the choice forgotten at the next off and on.
- A saved secret that can no longer be opened: the store page already says so, as before.
- No test of the migration's one `UPDATE`: checked by hand on a database with a store that sends and one that does not.
