# apps/wa-gateway

Holds the Baileys WhatsApp sessions. It translates WhatsApp into the events of
`@superbaileys/shared` and those events back into WhatsApp: sends, read receipts, "typing" presence and media
downloads. It stores nothing about messages; every rule about what is stored lives in the worker.

## Entry files

- `src/main.ts` - boot, health server on `PORT` (3003)
- `src/manager.ts` - reconciles `wa_numbers.desired_state` with held sessions (AD-009)
- `src/session.ts` - one number: lock, socket, credentials, consumers of `wa-send-<numberId>`,
  `wa-media-<numberId>`, `wa-read-<numberId>`, `wa-history-<numberId>`, `wa-presence-<numberId>`,
  `wa-lookup-<numberId>` (is this phone on WhatsApp, AD-070), and the api's questions
  `wa-ask-<numberId>`, `wa-photo-<numberId>` (AD-080)
- `src/history.ts` - history sets to per-chat batches, on-demand answers, Redis pacing (AD-045) and why it waits (AD-047)
- `src/names.ts` - names and phones of synced contacts, from history sets and the phone's address book (AD-087)
- `src/online.ts` - online keeper for bot typing (AD-068) and typing watches; `src/typing.ts` - the chats watched for the customer typing (AD-075)
- `src/lock.ts` - Redis lock `wa:lock:<numberId>` and its renewal
- `src/socket.ts` - the only `baileys` import; tests swap in a fake
- `src/normalize.ts` - WhatsApp message to inbound event (one-to-one chats and groups, with the
  group author and mentions)
- `src/stanza.ts` - what Baileys drops from a message's stanza: the mark of an automatic reply (AD-086)
- `src/special.ts` - menus, codes, polls, events, contact cards to an equivalent text plus `special` (AD-081)
- `src/groups.ts` - group events to `wa.group.update`, the in-memory group cache (AD-043)
- `src/publisher.ts` - publishes `wa-session-status`, `wa-inbound`, `wa-group-inbound`,
  `wa-message-update`, `wa-group-update`, `wa-history-inbound`, `wa-contact-names`, and lookup answers to `bot-hooks`
- `src/auth-store.ts` - encrypted credentials in `wa_auth_keys` (AD-010)
- `src/photo.ts` - a contact's photo: only from `whatsapp.net`, size, time and type checked (AD-080)
- `src/media.ts`, `src/policy.ts` - media download to S3; reconnect policy

## Rules that bind it

- AD-012 - `baileys` pinned exactly and imported only here; real-phone check before go-live
- AD-009 - intent in the database, Redis pub/sub only nudges; one owner per number
- AD-148 - a logout of a linked number that is offline connects first, with no worker and no listener, beside the reconcile pass; 30 s, then the keys go anyway
- AD-010 - credentials encrypted per value; changing `APP_SECRET` means relinking
- AD-011 - event contracts, at-most-once sends, `emitOwnEvents: false`
- AD-019, AD-020 - media fetched here, stored at the AD-020 key layout
- AD-059, AD-068 - presence: chat states (`composing`, `paused`) to one chat; the number `available` only around bot typing or while somebody looks at one of its chats (`src/online.ts`, AD-142)
- AD-081 - every WhatsApp string stored passes `cleanText`; votes come from `messages.upsert`, never `messages.update`
- AD-043 - groups: author in `sender`, metadata never stored here, one fetch per group an hour
- AD-045 - history: never the full sync; on-demand requests paced per number in Redis
- AD-087 - the address book is read again once per link; a LID's phone comes from Baileys' store, never from a request
- 47-history-teardown - a history request cut by a teardown or a socket drop is handed back to its queue with the forms it asked (`asked` on the job), never published as `timeout`
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/wa-gateway test`; needs Postgres and Redis
- WhatsApp is unreachable from the sandbox: use the FakeSocket harness `test/harness.ts`
- A Baileys upgrade or any change to what reaches WhatsApp requires Renato to run
  the [real-phone check](../../docs/self-hosting.md#go-live-check-with-a-real-phone)

## Do not

- Do not import `baileys` anywhere else or bump it without the real-phone check
- Do not loosen the history pacing or turn on `syncFullHistory` (AD-045)
- Do not write conversation or message rows here
- Do not log message content, phone numbers in full, or credentials
