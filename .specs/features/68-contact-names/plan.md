# Names and phones of synced contacts

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions 1 to 4" - 1 carried by criterion 9, 2 by 9 and door 1, 3 by 10, 4 by the user guide - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 0, high: 5, medium: 6, all fixed in the plan - a name lost between two transactions: advisory lock (4); 3 and 4 contradicted: a name already there stays, whatever came first; Baileys hides a failed read: only a new stored version counts (6); a relink kept the old address book (10); pair and name in different rows: read again by the ids learned (3, 4); one short transaction per contact; version dropped under Baileys' lock; device suffix, repeated ids and typed-phone ids handled; a webhook's typed name stays first

## Problem

Renato, 2026-12-22: "Doesn't the history sync bring contacts? It says unnamed contact everywhere."
It does not. `messaging-history.set` carries `contacts` (chat names and, in the `PUSH_NAME` chunk,
the names people gave themselves) and the gateway passes only `messages` and `chats` on
(`apps/wa-gateway/src/session.ts`, `onHistory(set.messages, set.chats)`). The address book of the
phone arrives as `contacts.upsert` and has no listener. The label shows only when the phone is
missing too (`apps/web/lib/format.ts`): WhatsApp names those chats by an anonymous id (LID), and
Baileys drops `lidPnMappings` when it merges a first sync, so `altOf` finds no phone although
Baileys stored the pair in its own key store.

When this ships, a synced contact has the name saved on the phone, else the name the person uses on
WhatsApp, else its phone number. Contacts already stored are completed once, without a new QR code.

## Must never

| Must never                                                       | Mechanism                                                                                            | Criterion |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------- |
| A name typed or already shown in the panel is replaced           | a name is written only where `contacts.name` is null                                                 | 3         |
| The CRM fills with the whole address book                        | names go to `wa_contact_names`; no contact is created from them                                      | 2         |
| Two people become one contact, or a unique id clash fails        | an id another contact holds is never written; joining stays an admin's action (AD-079)               | 5         |
| Another company reads an address book                            | forced RLS, composite tenant keys; no route returns the table                                        | 2         |
| The address book outlives its link                               | rows go where the credentials are wiped, and cascade from `wa_numbers`                               | 10        |
| Names or phones reach a log or a realtime event                  | counts and ids only (AD-006, AD-016)                                                                 | 8         |
| A private note saved on the phone reaches the customer or the AI | `customerName` for every reader outside the panel                                                    | 9         |
| WhatsApp is asked over and over                                  | one address book read per number, marked in the database; LID pairs are read from the key store only | 6, 7      |

## External behavior

| Claim                                                                                                    | Source                                                              |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A history set brings `contacts` with `name` (chat) or `notify` (`PUSH_NAME` chunk)                       | baileys 7.2.4 `lib/Utils/history.js`                                |
| The merged first set has no `lidPnMappings`, but each pair is stored first                               | `lib/Utils/event-buffer.js` (flush), `lib/Utils/process-message.js` |
| `getPNForLID` reads the cache and key store, never the network                                           | `lib/Signal/lid-mapping.js` `_getPNsForLIDsImpl`                    |
| The address book is app state `critical_unblock_low`; with no stored version the server sends a snapshot | `lib/Socket/chats.js` `readAppState`, `syncAppStateCollection`      |
| `PUSH_NAME` comes only when a number is linked: it cannot be asked again                                 | no request for it in Baileys                                        |

Not verified with a real phone: the sandbox cannot reach WhatsApp. See `## Real-phone check`.

## Shape

1. `apps/wa-gateway/src/names.ts` (new, pure): Baileys contacts to entries `{waId, altId?, saved?, push?}`; one-to-one ids only, never the number itself
2. `session.ts`: `messaging-history.set` contacts and `contacts.upsert` -> names -> `Publisher.names`; a LID without a phone is completed by `sock.phonesOfLids`; the same for the chats of a history set
3. queue `wa-contact-names` -> worker `processWaContactNames` -> `applyContactNames` (new, `packages/db/src/contact-names.ts`): stores the entries, then completes the contacts they match
4. `findOrCreateContact` (exists) reads the directory when the contact it finds or creates has no name
5. A minute after a session opens: read the address book again if the number never did, then publish the pair of every LID-only contact of the number that the key store knows

`contacts.update` is left out: it repeats the name of each live message, which ingest already stores.

**Order of names**: saved on the phone, then the message's own name, then the stored own name.
A name made only of digits and phone punctuation is not a name.

## Landing

| One-way door | Literal shape                                                                                                                                                                                                    | Alternative rejected                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. directory | `wa_contact_names(number_id, wa_id, agency_id, company_id, alt_id, saved_name, push_name, updated_at)`, primary key `(number_id, wa_id)`, cascade from `wa_numbers`; `contacts.saved_name`, `contacts.push_name` | contacts for the whole address book: floods the CRM. Names only for contacts that exist: loses every name that arrives before its messages |
| 2. marker    | `wa_numbers.contacts_read_at`, `wa_numbers.names_forgotten_at`, both `timestamptz null`                                                                                                                          | Redis key: lost on a flush, asks WhatsApp again                                                                                            |
| 3. queue     | `wa-contact-names`, job `wa.contact.names` `{...tenant, at, entries: 1..200}`, `WA_EVENT_JOB_OPTIONS`                                                                                                            | a field on `wa.history.batch`: that lane is one chat per job                                                                               |

## Criteria

### S1: Names and phones arrive (P1)

1. WHEN a history set or an address book update arrives THEN the gateway SHALL publish the names of one-to-one contacts in batches of at most 200, without groups, broadcasts, the number itself or entries with nothing to say.
2. WHEN a batch is processed THEN each entry SHALL be stored for that number; a later entry replaces only the values it brings; no contact SHALL be created; processing it twice SHALL change nothing.
3. WHEN a stored contact without a name matches an entry by either id (ids kept by a merge included) THEN it SHALL get the name, saved before own; a contact with a name SHALL keep it.
4. WHEN a message creates or finds a contact without a name THEN it SHALL get the saved name, else the message's own name, else the stored own name, and no name SHALL be lost when the batch and the message are stored at the same moment. A name typed by somebody (a webhook's) comes first.
5. WHEN an entry or a history chat brings the phone of a LID-only contact THEN the contact SHALL get the phone id and the phone. IF another contact holds that phone id THEN the ids SHALL stay as they are and the contact SHALL only get the phone to show, so the duplicates tab offers the pair.

### S2: Contacts already stored (P1)

6. WHEN a session has been open for a minute and its number never read the address book THEN the gateway SHALL ask for it once and mark the number only after WhatsApp answered; a failure SHALL be tried again on the next session, not on each reconnect.
7. Then it SHALL publish the phone of every LID-only contact with a conversation on that number that the key store knows, with no request to WhatsApp.
8. WHEN a batch changed contacts THEN open inbox and contact screens SHALL refresh; logs carry counts only.

### S3: Privacy (P1)

9. WHERE a contact's name is the address book's THEN bot texts, HTTP steps, the AI's contact tool and `{{nome}}` in quick replies SHALL use the person's own WhatsApp name, else none; a name typed in the panel or given to a bot is used as today, also when it equals the address book's. The title a new deal starts with follows the same rule, because the AI reads titles. A live message SHALL keep the own name also for a contact that has a name.
10. WHEN the number is unlinked THEN its stored names SHALL be deleted and the next link SHALL read the address book; names already on contacts stay. A batch sent before the unlink and still queued SHALL store nothing.

## Side effects

| Item                        | Applies? | Where                                           |
| --------------------------- | -------- | ----------------------------------------------- |
| Tenant isolation, Migration | yes      | door 1, 2; criterion 2                          |
| Queue or job                | yes      | door 3; criterion 2                             |
| Realtime                    | yes      | criterion 8, kind `contact` without an id       |
| WhatsApp behaviour          | yes      | one app state read per number; Real-phone check |
| Contact data                | yes      | `wa_contact_names` noted for the LGPD item      |
| Logs, Docs, Decisions       | yes      | criterion 8; architecture, AD-087               |

**Side effects check:** tenant isolation, migration, queue, realtime, WhatsApp behaviour, contact data, logs, docs, decisions - the deal title (read by the AI) was missed, fixed after the review
**Docs check:** architecture, user guide, self-hosting, decisions, `AGENTS.md` of the gateway, db and shared - all updated; the self-hosting text on when the address book is read was corrected after the review

## Real-phone check

1. Link a number that has people in the phone's address book: the synced conversations show those names.
2. Deploy over a number already linked: about a minute after it connects, unnamed conversations get a name or a phone.

## Out of scope

Renaming a contact when the phone's address book changes later; joining duplicates by itself; asking WhatsApp for names it only sends at linking.
