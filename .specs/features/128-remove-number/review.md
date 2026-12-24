verified_sha: ad40d812ece090b3bbe713ac9b1956a7e9f6b934
fix_pass_sha: faf20cc8ec6f1ffcef736148dc3c1925c43795b7

# Review: remove a WhatsApp number

**Verdict: pass after the fix pass.** One fresh reader of the code and one of the screens (real screenshots, 1280x800 and 390x844, light and dark).
Neither found anything critical or high. The feature was 126 and migration 0090 then; these numbers went to others on `main`.

## Findings of the code

1. **Medium. What the number left in Redis was cleaned after its row was deleted**, so a failure in between left it there for good. Fixed: it is
   cleaned in the transaction that deletes the row, and once more after it. A failure keeps the row and the next sweep repeats.
2. **Medium. Few tests of the refusals, of the dialog's lists and of an open conversation that goes.** Fixed: one table of refusals in
   `packages/db/test/number-removal.test.ts`, `apps/web/test/number-removal.test.ts`, and the last steps of `e2e/tests/number-bot.spec.ts`.
3. Low. Some reads and locks by id did not look at `removing_at` (a conversation's lock, viewing, typing, a file asked again, the bot of a turn).
   Fixed.
4. Low. A sweep that stopped halfway forgot which messages surely never left. Fixed: they are marked right after they are taken out (`failUnsent`).
5. Low. Choosing a number's bot read the number again without the filter. Fixed.
6. Low. A store's default number chosen at the very moment of the removal may stay until the row goes, when the foreign key clears it. Left as it
   is: a lock there could deadlock with the removal.
7. Low. The search hid a contact whose only conversation was going. Fixed.
8. Low. The counts were read while the locks were held. Fixed: before them.

## Findings of the screens

1. **Must.** The label was stuck to its field and the focus ring cut it. Fixed, in the dialog that erases a contact too.
2. **Must.** "Contacts and deals stay" and the warning were one paragraph. Fixed: two, with the warning just above the word to type.
3. Should. Headings, spacing and the indent of the lists. Fixed.
4. Should. After a refusal the focus was lost. Fixed on a computer; on a phone the keyboard would cover the message.
5. Should. The page of a conversation that is gone was a bare line. Fixed: the empty state of the other screens, with the way back on a phone.
6. Should. A preview that could not be read had no way to try again. Fixed.
7. Should. The note for a number that is offline did not say what to do. Fixed; this changes a text the plan had approved, with the same meaning.

The button keeps its own words while it works (rule 19). The states that changed were captured and looked at again after the fixes: pass.

## Open

- A real phone was not used: step 17 of `docs/self-hosting.md`, with a test number.
