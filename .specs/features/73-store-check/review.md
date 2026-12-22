verified_sha: 73f039bba51a1f19489bd1a6cdb7d1d37dea08e8
fix_pass_sha: c2be027f6970d7b106238f04c721db62d8e6c0a8

# Review of 73-store-check

**Verdict: one problem to fix, nothing that loses or misstates orders, money or data.** The daily check does what item 8 asks,
and the page of events does what item 9 asks except for one kind of failure that it leaves out. The quoted replies hold: 30
days, no personal data nor link, a buyer nobody knew becomes a contact, old contacts yes and old sales no.

How it was checked: the request, the answers, the criteria and every `## Must never` row read against the code; the
store-events browser test run on an isolated app with the simulated store, and its screens looked at in 1280x800 and 390x844
(store page, events, failed check, English); one probe. No real store was used.

## Findings

1. **A contact that finds out that the whole store refuses us leaves no event** (criterion 9: "failed with the reason and how
   many times it was tried, also when it waits because the whole store does"; request item 9: "resultado e motivo da falha, e
   botão para tentar de novo"). In `apps/worker/src/store-send.ts` `oneContact`, a 401 or 403 goes to `hold(r.code)` without the
   contact's ticket. `claimContact` has just moved that contact's `next_at` 2 minutes ahead, and `noteWaiting`
   (`packages/db/src/store-events.ts`) writes only what is due, so it skips the one that was tried. A sale does not have
   this: `hold(r.code, t)` makes it due again first. It happens with a wrong "secret of what we send", because `/info`
   uses the other key and passes. With several contacts waiting, the skipped one gets its row at a later failure; with
   one alone it never does. The page then shows no failure and no "Try again", while the store is on hold.
   - Probe: worker sweep over a throwaway database and the simulated store; one contact due, no sale due,
     `POST /events` answers 401 for it; four sweeps, with the store's wait and the contact's lease set to past between them.
   - Returned, for `GET /store-events`' own function `listStoreEvents`:
     `try 1 failed 1, messages sent 1, hold bad_signature 1, events []` ... `try 4 failed 1, messages sent 4,
     hold bad_signature 4, events []`. Expected: one `contact.changed`, `failed`, `bad_signature`, counted 4 times.

## Notes

From reading only; no probe was made.

- `claimCheck`: the 6 hours of criterion 7 are clock time since the check began, not turns. A worker stopped, or a company suspended, for over 6 h in the middle of a check makes the next turn fail as `endless` and blame the store; it goes on by itself a minute later.
- `event-list.tsx` `useStoreEvents`: an event that arrives while "Show more" loads starts a reload of the old number of pages and discards the click; the person has to press again.
- `order-routes.ts`: a well-signed message of a type other than `order.changed`, and one that ends in an unexpected error (500), leave no row; criterion 11 says every message with a good signature has one.
- `keepListed`: an order that always fails to be saved stops every later order at the same page, as criterion 5 says; the card shows it, but not which order it is.
- `buyerWasDeleted` also matches by e-mail, as criterion 2a says: of two people who share one, deleting the first keeps the second from becoming a contact by a check. The order is kept under "Without contact".
- "Try again" on a waiting sale or contact shows the failure "Try again in a few minutes" beside its own next time; the two sentences repeat each other.
- The short text in Portuguese for Renato (criterion 19) is not in the repository, so it was not checked; the steps in the user guide match the screens and the code.
