# Review of 93-store-email-buyer

Fresh reviewer, 2026-12-23. No blocker; no deadlock in 12 rounds of sales, an order, a rules save and the outbox at once.

1. The answer says the e-mail the contact already has in the chosen field, not the one asked. Kept: only what is empty is filled. Written in the plan
   and in the contract.
2. A contact known by `id`, without a phone and with no field chosen, lost its e-mail in the answer. Fixed: the field is made for it too.
3. An open store page called the new field "no longer an e-mail field". Fixed: the fields are read again when the choice changes.
4. Test gaps (telling the contacts again, a key of another type, audit rows, the partial save). Left: the reviewer's probe showed the first three
   right, and the project keeps few tests.
