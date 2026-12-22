verified_sha: f8e521067576a642469b050f13487737039b63cd
fix_pass_sha: a2b7b7e12c62805375e89612e9a4f8c55d1692d2

# Review of 72-store-contacts

**Verdict:** not ready as it stands; five problems confirmed, none critical. The build does what the request and the quoted
replies ask: who is told, first batch, merge, deletion, no old sales, key check, positions given only to saved rows, no
store name in the code, contract respected. Finding 1 breaks a `Must never` row and should be fixed before the merge; 2 to
5 are small. Severity: 1 medium, 2 medium, 3 low, 4 low, 5 low.

How it was checked: request, `## Answers`, contract sources, migration, `packages/db`, worker, api, proxy, web and simulated
store read against each other; six throwaway tests on a throwaway database with `store-fixture.ts`, deleted afterwards.
No full suite, e2e or browser was run.

## Findings

### 1. A contact's e-mail saved while an admin changes the e-mail field is never told (criteria 5, 8; `Must never` "A change is lost")

`track_store_contact` reads `stores.email_field` without a lock, so it sees the old choice until the admin's transaction
commits, while `retellEmails` has already read the contact as it was. Neither writes a version. The contacts lock that
`retellEmails` takes does not help: `updateContact` takes it only when the phone changes. The window is between the update
in `retellEmails` and the commit, so it is short, but nothing repairs it before the next change of that contact.

- Probe: contact told at version 1 with `email: null`, field `mail`. Inside the transaction of
  `updateStoreRules({ emailField: 'work' })`, after it returned and before its commit, another transaction ran
  `updateContact(fields: { work: 'new@example.com' })` and committed.
- Returned: contact has `work: new@example.com`, store has `emailField: work`, but the row stays `version 1,
  settledVersion 1`, and with its time due `claimContact` gives `null`: no message goes. By reading, a store that had
  already read version 1 gets no new entry either, since only a new version clears the position.

### 2. "The store has N contacts" counts contacts the store does not have (criterion 12)

`contactsOfStore` takes `settled_version > 0` as "told", less a refusal of version 1. A refusal also settles, and a row that
starts again for a new address keeps the old `settled_version`.

- Probe a: version 1 refused with 400: `told 0, refused 1`. Then the contact is renamed: `told 1, waiting 1`. Version 2 is
  refused too: `told 1, refused 1`. The store never accepted anything.
- Probe b: contact told, the store moves to another origin with `updateStore`, the contact buys there, nothing sent yet:
  `told 1, waiting 1` (row `version 2, settledVersion 1, triedAt null`).

### 3. Settling a contact can deadlock with an admin's action on the store (Shape, "Locks")

The worker settles the contact and, in the same transaction, `releaseContacts` / `releaseStore` update `stores`: contact,
then store. `retellEmails` goes store, then contacts; by reading, `retryStoreSales`, `startSending` and `listAgain` do too.
It needs a hold that has just ended (`contacts_hold_count > 0` or `hold_count > 0`).

- Probe: `contactsHoldCount: 1`, one transaction runs `settleContact` then `releaseContacts`; between them another runs
  `updateStoreRules({ emailField: 'work' })` for a contact whose e-mail changes with it.
- Returned: the worker's `ok`, the admin's `PostgresError: deadlock detected`, so the save fails with a 500. If Postgres
  picks the worker instead, the settle is undone and the contact is sent again after the lease.

### 4. After a restored backup, the raised version goes with the message id of the version before (criteria 11, 15)

`listAgain` adds 100000 to `version` and leaves `message_id` as it was. The contract gives each new version a new
`webhook-id`; a store that drops repeated ids, as Standard Webhooks advises, ignores the message. The listing itself still
carries the new version, so the harm is limited to the message.

- Probe: contact sent and settled at version 1, then `readChanges(after = '5000')` with our position at 0, then `claimContact`.
- Returned: `messageId baf95fdb-…` with version 1, and the same `baf95fdb-…` with version 100001.

### 5. Contacts answered 429 never stop after 3 days (criterion 11: "Same … 3 days")

On a 429 the worker calls `holdContacts` only, which writes nothing on the contact: `failing_since` stays empty, so it can
never be given up, and "stopped after 3 days" never shows. The owner's contract also asks to stop and show it after 3 days.

- Probe: three rounds of `claimContact` then `holdContacts('rate_limited')`, with the row's times moved back 4 days after each.
- Returned: taken again every round; at the end `attempts 0, failingSince null, code null`, and the page `waiting 1, givenUp 0`.

## Notes

- A hold of the whole store does not start the 3 days for contacts either (an existing test expects `failingSince: null`): with the store down longer, sales stop and contacts keep trying each hour. Not probed apart from that test.
- Criterion 9 says a merge tells `contact.changed` of the one that stays; when it was already told and its data does not change, no message goes. The store is right anyway, but the text promises more.
- The 60 readings a minute are counted before the key is checked, so whoever knows the store's id can use them up and keep the real store out with 429.
- `position` orders by date within one batch of 500 of each kind; with more than that waiting, the order between batches is not strictly the oldest first.
- A restored backup is noticed only when the store's point is ahead of ours; versions lost by a restore that left the point equal are not healed for contacts, since `applied: false` counts as done.
- `contactFailures` is not reset by a 400 between two failures, although the store answered.
- A contact that no longer fits and never left keeps its row for ever, still "due", and is checked again in every sweep.
- The document says "`changes` is empty with the sending off"; a point far ahead of ours then gets 200 and comes back, instead of 400.
- `STATE.md` already says "delivered through a pull request" before the review and the fix pass.
