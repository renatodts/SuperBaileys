verified_sha: 17f74b0accdf60ff10f3f20cc4654f8548047c8a
fix_pass_sha: 5dbfa144b3e512309bc3bb7a95e450b0ab0afe12

# Review: start conversations, export, tag filter, photo and more field types

**Verdict: changes needed, one narrow problem.** The request and the quoted answers Q1-Q8 are met in the code read. One data-loss race was confirmed: correcting the phone, or deleting the contact, can erase a message an attendant is sending at that moment.

Checked by reading the whole diff against the request, criteria, answers and `## Must never`, plus three probes against throwaway test databases. No browser, no real WhatsApp and no test suite was run for this review.

## Findings

### F1. A message being sent is erased when the phone is corrected or the contact is deleted at the same time (criterion 5a; Must never "A mistyped phone ties a contact to a stranger")

- Where: `idsAreLoose` and `dropLooseIds` in `packages/db/src/start-conversation.ts`; `updateContact` and `deleteContact` in `packages/db/src/contacts.ts`.
- Why: both lock the contact, check that no message exists, then delete its conversations. `postMessage` locks the conversation, not the contact. An uncommitted message is invisible to the check; the delete then waits for the conversation's lock and, once the message commits, removes the conversation and the message by cascade.
- Effect: the api queues the send after its commit, so the text goes to the typed (possibly wrong) number while the panel keeps no conversation and no message. The edit or delete should have been refused, because a message exists.
- Probe: contact with phone `5511987654321`, conversation started with a stubbed lookup answer. `postMessage` ("Good morning") in a transaction held open 700 ms; meanwhile `updateContact` with phone `11 91111-2222`, and in a second run `deleteContact`.
- Returned, both runs: `postMessage` succeeded with a send to `551187654321@s.whatsapp.net`; the edit or delete answered done; afterwards 0 messages and 0 conversations.
- Likelihood: low. The real window is the length of one `postMessage` transaction; the probe widened it. An incoming customer message does not have the problem: the same probe with `ingestInboundTx` made the edit wait and answer `phone_of_whatsapp`, with the message kept.
- Direction: lock the contact's conversations before checking for messages, in the order the inbox and the merge use (conversations, then contact).

## Notes

Probed, no problem found:

- Export then import into the emptied company: 60 contacts with formula-like names, quotes, line breaks, tags with `,` `|` `"`, labels that collide with import columns, and all nine field types came back identical, none skipped.

Read in the code, not probed:

- `field-values.ts`, `choicesIn`: a choice whose whole name is a JSON list, such as `[1]`, is refused when it is the only one picked, because the text is parsed as a list and never read again as text.
- `contact-merge.ts`, `joinConversations`: if a just started, empty conversation is newer than the other one, the joined conversation takes its empty preview, so the inbox row shows no last message until the next one.
- `start-conversation.ts`, `saveFound`: when WhatsApp returns another number form (not the Brazilian ninth digit), the contact's phone is replaced without checking whether an imported contact without WhatsApp id already has that phone; two contacts could then share it.
- An internal note counts as a message, so a mistyped phone can no longer be corrected after a note, although criterion 5a says "no message was exchanged". The code comment shows it is deliberate and it protects the note.
- Correcting the phone also deletes the empty conversation, but the audit row names only the phone change.
- Photo stored by the gateway after the api stopped waiting (30 s): the object stays in S3 with `photo_key` null, so deleting the contact does not remove it. Relevant to the LGPD item.
- The LGPD backlog item is outside the repository, so whether the photo was added to it was not verified.
- The contact page disables "Start conversation" when no number is connected, even if a conversation exists that the api would open; the page's conversation list still leads to it.
- Two contacts already holding one number in both ninth-digit forms are two rows in the export; the import keeps the first and reports the second as repeated.
- Two people editing one field with several choices: the last save replaces the whole list, as for every other field type.
- Money fields refuse negative amounts; the spec does not say either way.
- Photo download and "hidden" answers rest on the installed Baileys code and stubs; self-hosting step 15 on a real phone is still open.
