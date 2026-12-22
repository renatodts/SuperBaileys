verified_sha: 75fd6a6e9b986a956603e03fe3e09d53a01e7b4d
fix_pass_sha: 71819ecb8858f4b55dcdcee9a890c964fd4809ff

# Review: merge duplicate contacts and correct a phone

**Verdict: changes needed.** The merge itself (repointing, refusals, ids, audit, tenant isolation, access, phone correction) does what the request and the answers ask. Two problems were confirmed: the open chat or old link usually does not follow a joined conversation, and a bot hold can be lost after a merge.

## Findings

### F1. An old or open conversation usually shows "not found" instead of going to the one that remained (criterion 11; Must never, last row)

- Where: `apps/web/app/inbox.tsx`, `refresh()`, and `packages/db/src/inbox.ts`, `listMessages`.
- Why: `refresh()` asks for `/conversations/:id` and `/conversations/:id/messages` in one `Promise.all`. Only the first 404 carries `movedTo`; `listMessages` throws a plain `not_found`. The first rejection wins, and the messages 404 is usually faster because it does not look up `merged_records`. The chat then shows an error and stays on the removed id, so the draft cannot be sent.
- Effect: an old link gets one attempt when it opens. A chat open during the merge gets a few, one per realtime event, and each one is a separate race. That can hide the problem in a browser test.
- Probe: two contacts with a conversation each on one number, merged; the real api listening on localhost; the same `Promise.all` of the two GETs on the removed conversation id, 100 times.
- Returned: 91 times `404 {"error":"not_found"}` without `movedTo`, 9 times 404 with `movedTo`. The web proxy and a browser were not in the path, so the rate there may differ.

### F2. A bot held in the joined conversation comes back after a round-robin take-back (criterion 25, answer Q8)

- Where: `packages/db/src/contact-merge.ts`, `joinConversations`.
- Why: it sets `bot_hold` on the remaining conversation but leaves `auto_assigned_hold` as it was. When nobody opens an auto-assigned conversation, `takeBack` in `queues.ts` restores the hold from `auto_assigned_hold`. Existing code keeps the two together (`bot.ts`, a phone message while auto-assigned).
- Probe: remaining conversation open, given to a person by round-robin and not opened (`bot_hold` true, `auto_assigned_hold` false); the other one waiting with `bot_hold` true, as after a bot handoff. Merge, then one `distributeAgency` sweep past the unopened limit.
- Returned: after the merge `bot_hold` true, `auto_assigned_hold` false; after the sweep the conversation is `waiting` with `bot_hold` false. Nothing then holds the bot off the customer's next message.

## Notes

Read in the code, not probed.

- `apps/web/app/inbox.tsx`: the carried draft (`draft.current`) is never cleared, and `Chat` remounts per conversation; after sending it, leaving and coming back fills the box with the already sent text again. Worth fixing with F1.
- `apps/web/app/inbox.tsx`: only the text and the note mode follow the move; a chosen file or a reply target is dropped.
- Criterion 7: `lastWroteFrom` compares only `payload.chatJid`; when the customer writes through LIDs, the latest LID is chosen but the JID falls back to the kept contact's. Both are the same account.
- `findOrCreateContact`: when WhatsApp first shows the number of a LID-only contact, a different typed phone is replaced with no activity row holding the old value.
- `nameBook` and `senderLabel` also use ids with `seen = false`, without the LID check ingest makes, so a wrong phone asserted in a merge could name another person in a group.
- Criterion 8: merging again and keeping another typed phone drops the id asserted by the earlier merge; criterion 22 supports this, but "any id either contact had" reads the other way.
- Locks: the merge takes conversations then contacts, while ingest may update the contact before its conversation; a deadlock would roll one back, and an aborted merge would show a generic error.
