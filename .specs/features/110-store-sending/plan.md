# 110-store-sending

Renato, 2026-12-23 17:46 UTC, on the store's **Sales** dialog: why must sending be turned on, should it not be automatic? Its switches saved at
once above a disabled **Save**, which looked as if they needed it. And the dialog was too narrow.

**Approved**: by proxy under Renato's standing authorization of 2026-12-20; the request is Renato's own.

**Side effects check:** the db and api suites of stores, sales, new deals, contacts and feed; the browser specs of the store and of sales.

**Docs check:** `docs/user-guide.md`, `docs/store-contract.md`, AD-128, `.specs/ui-guidelines.md`.

**Review:** see `review.md`.

## Must never

| Must never                                                     | Mechanism                                                                           | Criterion |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------- |
| A store connected before starts sending without anybody asking | the migration pauses every store that was not sending                               | 2         |
| An admin's choice not to send is lost                          | `sending_paused`, written only by `endSending`, `allowSending` and `startSending`   | 2         |
| A deal won while nothing was sent goes later                   | `sending_since` starts again each time, and what never left is forgotten, as before | 1         |
| People's data goes without the admin having read that it does  | the text of the first connection and of **Store on** says it                        | 3         |

## Criteria

1. A new store starts sending when it is turned on, if it has the outgoing secret; without it, when the secret is saved. Until then the list and
   the dialog say what is missing.
2. Turning the sending off is kept: the store off and on again stays without sending. Turned on with the store off, it waits for the store. A store that was
   sending goes on after off and on.
3. The first connection and **Store on** say that won deals go with the customer's name, phone and e-mail, and where to change it.
4. **Sales** and **Store messages** are one form each, with one **Save** that is on when anything changed. Turning the sending off asks first, on save.
5. **Connection** shows the state, the switch and what is filled in; the data is edited after **Edit data**, with **Save** and **Cancel**.
6. The store's dialogs are wide.
