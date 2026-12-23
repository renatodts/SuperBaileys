# 93-store-email-buyer

A sale the store asks for (79-store-sales, AD-099) is refused when its buyer has only an e-mail. Renato reported it from dev on
2026-12-23 02:14 UTC, and asked for the contract's rule: `name`, `whatsapp` and `email` may be `null`, but `whatsapp` or `email` comes.

**Approved**: by proxy under Renato's standing authorization of 2026-12-20, with the findings below.

**Break the plan:** fresh reader, 9 findings. Taken: search every e-mail field, the lock of the store, telling the contacts after the
buyer is written, one field of ours reused after "none", the page that sends only edits, no limit, the updated store in the answer, own insert
of the field. Not taken: a change that writes an e-mail another contact has, which was so before.

**Side effects check:** the areas below, by the reviewer's concurrent probe (sales, order, rules, outbox) and the suites of db and api.

**Docs check:** `docs/store-contract.md`, `docs/user-guide.md`, 79-store-sales criterion 3.

**Review:** see `review.md`.

## Cause

Read in dev's events: six `sale.requested` refused as `invalid`, `data.contact.email`. The company has no contact field of type e-mail, and none is
chosen on the store page ("none: do not send the e-mail" is how every store starts), so `checkPerson` refuses. `whatsapp: null` and
`shippingCents: null` were read well.

## Must never

| Must never                                            | Mechanism                                                                                                  | Criterion |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------- |
| E-mails the company chose not to send reach the store | with none chosen, the field `store_email` is made and chosen, never another one the company has            | 2         |
| A refused request leaves a field or a choice behind   | made in the transaction of the sale                                                                        | 2         |
| Two requests at once make two fields, or deadlock     | the store is held `for no key update` from the start when only an e-mail comes, then contacts, then fields | 2         |
| Somebody the company knows is made twice              | after the chosen field, every other e-mail field is searched; two people are `ambiguous_contact`           | 1         |
| An open store page undoes the choice                  | the page sends only what was edited in it                                                                  | 2         |

## Criteria

1. `sale.requested` of a new sale with an e-mail, `whatsapp` null, empty or missing, and `name` with or without a value answers 200. The
   contact is the one with that e-mail, in the chosen field, else in any e-mail field of the company; else a new one. The answer,
   `sale.won` and the reading of changes say `"whatsapp": null` and the e-mail, or the one the contact already has in the chosen field.
2. When an e-mail comes without a phone, also with an `id` we know, and the store page has no usable e-mail field, the contact field `store_email`, "E-mail (name
   of the store)", is made if missing, and chosen, whatever the limit of fields. The history has both, by the store. If it already had data,
   the store's contacts are told again. If that key is a field of another type: `invalid`, `data.contact.email`.
3. Without `whatsapp` and without `email`, and no `id` we know: 422 `invalid`, `data.contact`, also with a name. An e-mail that is not one, alone:
   `invalid`, `data.contact.email`.
4. Changing and giving up that sale work as for any other.

## Side effects

Contacts outbox, orders of the store (from then on their e-mail is kept, as when somebody chooses the field), store page and contact page (show the
field), audit. A company that chose "none" gets the field chosen again by the next sale with only an e-mail: without it that buyer could not be
found again.

## Out of scope

Choosing a field on a change of a sale, on an order, or on a sale that has a phone: they keep dropping the e-mail when none is chosen.
