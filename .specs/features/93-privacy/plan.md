# 93-privacy

What the LGPD (Brazil) and the GDPR (Europe) ask of a system like this one, built: erase a person, give a person their data, keep nothing
longer than the company chose, register the requests, and say who receives data. Then documents and the README, which claim only that.
Three deliveries, merged as one pull request so that main publishes once: A (S1 to S3, erasure), B (S4 and S5, copy and requests), C (S6 to S8, retention, records, documents).

**Approved**: 2026-12-23, by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with 12 conditions, all
taken in below.

**Break the plan:** round 1 - critical: 5, high: 7. What changed:

1. Critical: an e-mail or phone two people share stripped the other one's orders. Keys that a living contact holds are not written, and a living
   contact is looked for first (4, 12).
2. Critical: an idle contact erased by retention lost messages waiting on the phone. Only a `request` writes keys (10 to 12).
3. Critical: retention wiped imported contacts without saying so. The setting names them, counts them, and "activity" is defined (23 to 26).
4. Critical: names survived in audit rows of deleted deals, joined conversations and "not the same person". All are reached (8).
5. Critical: the README must say what Renato asked. It does, with one sentence on the operator (34).
6. High: a new `APP_SECRET` forgets the keys. Accepted: a key in the database would be in the same backup; the document warns (32).
7. High: group member lists brought the phone back. They skip an erased person until they write again (11).
8. High: messages under the person's other WhatsApp id were missed. Ids are resolved first, from every table that pairs them (4).
9. High: a message being stored during the erasure survived. Both sides take `erase:<company>`, shared and exclusive (10).
10. High: deleting a user could lock a company or freeze chats. It goes through the existing removals (31).
11. High: erasing somebody who is paying ends the sale in the store. The dialog says how many (2).
12. High: "Don't use bot" would silently stop transcription. A switch of its own instead (30).

## The request

Renato, 2026-12-22 07:34 UTC: "OK. Put it back at the end of the queue. And yes, anonymise it!" (translated) (the audit log keeps the action, the date and who
of the team did it, without the contact's data). 07:35 UTC: "Good, along with the task, say to put in the README.md that it is compliant with GDPR (Europe), LGPD (Brazil), etc. And make it really so. add the necessary resources. Sort this out." (translated)

## Problem

A person asks a company to delete their data and nobody can: "Delete contact" refuses whoever has a conversation or a deal, and leaves name
and phone in the audit log. Nobody can hand a person a copy of what is stored, conversations are kept forever, and nothing says which
AI provider or store received data. The company answers for that before the ANPD or a European authority, and the README says nothing.

When this ships, an admin erases or exports a person from the contact's page, chooses for how long messages are kept, sees each
request with its legal deadline, and downloads a record of processing. The documents say what the software does and what is left to who operates it.

## What the laws ask, and what answers it

| Duty                                              | LGPD         | GDPR          | Today                                     | This plan                                  |
| ------------------------------------------------- | ------------ | ------------- | ----------------------------------------- | ------------------------------------------ |
| Access, and a copy                                | 18 I-II, 19  | 15            | CSV of names and phones                   | S4                                         |
| Portability, in a readable format                 | 18 V         | 20            | no                                        | S4 (JSON and the files)                    |
| Correction                                        | 18 III       | 16            | the contact's page, phone correction      | registered in S5                           |
| Erasure                                           | 16, 18 IV/VI | 17            | only who never wrote                      | S1 to S3                                   |
| Tell who received the data                        | 18 §6        | 19            | the store, when a contact is deleted      | S1 (store), S7 (the list, for the others)  |
| Objection and restriction                         | 18 §2, 20    | 18, 21, 22    | "Don't use bot", "AI doesn't change"      | S7: "Don't send to AI"                     |
| Keep only while needed                            | 15, 16       | 5(1)(e)       | kept forever                              | S6                                         |
| Deadlines: 15 days (LGPD), one month (GDPR)       | 19 II        | 12(3)         | no                                        | S5                                         |
| Record of processing                              | 37           | 30            | no                                        | S7                                         |
| Security                                          | 46           | 25, 32        | RLS, encrypted secrets, logs without data | S8 (documented)                            |
| Processor deletes when the contract ends          | 16, 39       | 28(3)(g)      | archive only                              | S8 (operator command)                      |
| Contract, incident notice (3 business days, 72 h) | 39, 48       | 28, 33, 34    | no                                        | S8 (model and runbook)                     |
| Legal basis, privacy notice, DPO                  | 7, 9, 41     | 6, 13, 14, 37 | outside the software                      | S7 keeps who answers; S8 says it is theirs |

Sources read 2026-12-23: Law 13.709 compiled (planalto.gov.br), Resolution CD/ANPD 15/2024, GDPR chapter III and IV. The EU "digital omnibus"
(96 h, for example) is only a Council position of 2026-10-21, so the 72 h stand.

## Must never

| Must never                                                      | Mechanism                                                                                                                                                                        | Criterion |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Somebody without the right erases a person                      | admin of the company or master (`assertCanManage`), typed confirmation, counts shown first                                                                                       | 1, 2      |
| Another person's data goes with it                              | ids of this contact only; no key that a living contact holds; one company only                                                                                                   | 4, 5      |
| The audit log loses who did what, or is used to hide something  | rows stay with action, date and actor; the only writer is a SQL function that refuses while the contact exists or without a row in `erasures`, which the runtime can only insert | 8, 9      |
| Erased data comes back by WhatsApp history or the store's check | `erasures.person_keys`: keyed hashes; messages, names and orders from before the erasure are dropped                                                                             | 10 to 12  |
| A file stays in storage after its row is gone                   | `file_deletions` is written in the same transaction; a sweep deletes, twice, an hour apart                                                                                       | 13        |
| Retention deletes by surprise                                   | off by default; starts 24 h after it is turned on; the screen says how much it will take                                                                                         | 24, 25    |
| A copy goes to who should not have it                           | same right as erasing; logged; never stored on the server                                                                                                                        | 16        |
| The README promises what is not true                            | each claim links the document that names the code; what is the operator's is said                                                                                                | 34        |

## External behavior

| Behavior relied on                                                        | Verified by | Evidence                                                                          |
| ------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------- |
| History sync and reconnections bring old messages with their own time     | test        | `history.ts`, 26-history-sync; the message's `timestamp` is WhatsApp's            |
| Deleting a missing object of S3 is not an error                           | test        | `MediaStore.delete`, 61-crm-tools                                                 |
| The store takes `contact.deleted` and a sale that ended                   | doc         | `docs/store-contract.md`, "Contacts" and "Sales"; the triggers that send it exist |
| WhatsApp keeps its own copy, on the phones and in the group's member list | doc         | said in the document: the software cannot erase it                                |

## Shape

Reuses the merge's reach over a contact (AD-079), the store's triggers (AD-089, AD-092) and the sweeps of the worker. Every rule is in
`packages/db/src`: `erasure.ts`, `person-keys.ts`, `person-data.ts`, `privacy.ts`, `retention.ts`.

1. `GET /contacts/:id/erasure` -> `previewErasure`: what will go, counted.
2. `POST /contacts/:id/erasure` -> `eraseContact`, one transaction: locks (`erase:<company>`, `contacts:<company>`, deal fields, conversations,
   contact), collects ids, files and pending sends, deletes, writes `erasures`, then `anonymize_audit(...)`.
3. The locks come first on both sides: ingest, names, group updates and orders take `erase:<company>` shared. After the commit the api removes the pending sends from Redis, publishes ids, and hints the sweep.
4. `privacy` queue, every minute: `file_deletions` due; once a day per company: retention (S6).
5. Ingest (`ingestInboundTx`), names (`applyContactNames`) and orders (`receiveOrder`) ask `erasedBefore(...)`.

What an erasure does with each place:

| Place                                                                                       | What happens                                                                                                                                                           |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contacts`, `contact_wa_ids`, `contact_tags`, `contact_distinct`, `tag_suggestion_contacts` | deleted (cascade)                                                                                                                                                      |
| `conversations`, `messages` (notes, transcripts, votes, cards), `bot_runs`, one to one      | deleted                                                                                                                                                                |
| `deals`, `deal_items`                                                                       | deleted; the store hears it as today; `deal_sales` loses its link                                                                                                      |
| Messages the person wrote in groups, and their files                                        | deleted; the group's preview is made again                                                                                                                             |
| Messages of others in groups                                                                | lose the mention, the quoted text and author, the reaction and the vote of the person                                                                                  |
| `wa_group_participants`, `wa_groups.bot_participants`, group `bot_runs`                     | deleted, removed from the list, deleted                                                                                                                                |
| `wa_contact_names`, `merged_records`, pending `bot_webhook_calls`                           | deleted                                                                                                                                                                |
| `store_orders`                                                                              | the order stays (money and tax records, LGPD 16 I, GDPR 17(3)(b)) without buyer, contact or tracking; `contact_via = 'erased'`                                         |
| `audit_log`                                                                                 | `detail` becomes `{"erased": true}` in the rows of the contact, of who was merged into it, of its deals and conversations, and of deleted contacts with the same phone |
| S3                                                                                          | `file_deletions`                                                                                                                                                       |
| `store_contacts`, `store_messages`, `store_requests`, `store_events`                        | hold ids, codes and the store's staff, no contact data; stay                                                                                                           |
| Redis                                                                                       | pending sends removed; failed jobs expire alone, within 7 days                                                                                                         |
| `wa_auth_keys`                                                                              | encrypted session keys of WhatsApp, needed by the number; go when it is unlinked                                                                                       |
| Backups, logs                                                                               | the operator's: how long backups are kept is in the document                                                                                                           |

## Landing

| One-way door | Literal shape                                                                                                                                                                                         | Alternative rejected                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1            | `erasures(id, agency_id, company_id, contact_id, kind 'request' \| 'delete' \| 'retention', person_keys text[], counts jsonb, erased_by, erased_by_name, erased_at)`; runtime: SELECT and INSERT only | flags on `contacts`: the row must go                                                      |
| 2            | `person_keys` = HMAC-SHA256 with a key from `APP_SECRET` (HKDF `erasures/v1`) of company and WhatsApp id or e-mail                                                                                    | a plain hash: a phone is guessed in minutes; nothing at all: the history brings them back |
| 3            | `anonymize_audit(company, contacts[], deals[], conversations[], phones[], names[])`, SECURITY DEFINER                                                                                                 | UPDATE for the runtime on `audit_log`: it would end the append-only rule (AD-025)         |
| 4            | `file_deletions(key pk, agency_id, company_id, due_at, passes)`                                                                                                                                       | deleting in the request: a failure leaves the file with nobody who knows it               |
| 5            | `privacy_requests(id, agency_id, company_id, contact_id, kind, received_on, due_on, status, outcome, closed_at, closed_by, created_by)`, no free text                                                 | notes: they would hold the data again                                                     |
| 6            | `companies.retention_months`, `retention_from`; `companies.privacy` jsonb `{controller, contactEmail, basis, law}`                                                                                    | a table of settings with one row                                                          |
| 7            | the copy's format, `superbaileys-person/v1`: `data.json` and `files/` in a ZIP                                                                                                                        | CSV: conversations do not fit                                                             |

## Criteria

### S1 - Erase a person (A)

1. An admin or master sees "Erase data" on the contact's page, or "Delete contact" where that is allowed (never both); an agent does not, and the api answers 403, or 404 for a contact they cannot see.
2. The dialog has the counts (conversations, messages, files, deals, won ones, sales still going on in the store, messages in groups, orders that
   stay without the person), "cannot be undone", one line about a copy the law may ask to keep, and the word to type. A 409
   `contact_changed` when the contact has another name or phone than the one shown.
3. After it, the contact, its conversations and deals answer 404, and no list, board, search or report shows them. Open screens refresh.
4. No table holds the person's name, phone, WhatsApp ids, e-mail, texts or field values: a test seeds every place of the table above, erases, and
   searches every text and jsonb column of the database for them.
5. The same person in another company, and other people in the same groups, keep everything.
6. A bot run in progress ends; nothing planned or pending is sent after it.
   Ids are the contact's, of who was merged into it, and their pairs in `wa_group_participants` and `wa_contact_names`, read before anything is deleted.
7. An erased order keeps number, items, totals and state, later versions of it too, never with the buyer.

### S2 - The log and the record (A)

8. In every audit row of the person `action`, date and actor stay and `detail` is `{"erased": true}`; the panel says the action and "a contact whose
   data was erased". Rows of others do not change;
   in "not the same person" only the erased side goes. Reached too: conversations joined by a merge, and deals deleted before (by `contactId`, which
   `deal.create` and `deal.delete` keep from now on, and by the name or phone in older rows of deals that no longer exist). The erasure writes `contact.erase` with counts only.
9. `anonymize_audit` refuses a contact that exists, a company that the caller cannot see, and a contact without a row in `erasures`. The runtime
   still cannot UPDATE or DELETE `audit_log`, nor `erasures`.
   "Delete contact" (who never wrote) leaves no name or phone in the log either.

### S3 - It stays erased (A)

10. A message of the person, or in a chat with them, dated up to the erasure is dropped on every path (live, history, groups) when the
    erasure was a `request`; one written later makes a new contact. After a `delete` or `retention` a late message is stored as usual.
11. A name from the phone's address book for an erased id is not stored until the person is a contact again, and group
    member lists leave them out until they write there.
12. An order placed before the erasure, by phone, e-mail or contact, is stored without the buyer and makes no contact,
    unless a living contact is its buyer.
13. Files are deleted by the sweep, again an hour later for a download in progress; a failure is tried again, and the row is only removed when done.

### S4 - Copy of a person's data (B)

14. "Download data" on the contact's page (admin, master) gives a ZIP: `data.json` (contact and fields with their labels, tags, conversations and
    messages with time and direction, transcripts, notes, their messages in groups, deals, orders, requests, who received data) and `files/`.
15. Colleagues appear as "team", other people of a group not at all; no secrets, internal ids of WhatsApp keys or other contacts.
16. Streamed, never stored; audited as `contact.data_export`; 5 a minute per person. A missing file is listed as missing. Above 2 GB the other files are
    listed and left out.

### S5 - Requests (B)

17. Settings → Privacy, for admins, is one list: requests (with how many are open), how long to keep, who receives data, company details; each
    opens its panel. Requests come open first, with kind, contact, received date, deadline and late ones marked. It is a category of its
    own in the menu, with no tabs (2026-12-23: as the third tab of Service, Renato looked for it twice and did not find it).
18. "Register request": kind (access, copy, correction, erasure, objection, other), contact, received on. Deadline by the company's law: 15 days
    (LGPD) or one month (GDPR); LGPD by default.
19. Closing says done or refused, with a reason from a list (legal duty to keep, identity not proven, repeated request).
20. Exporting or erasing closes the open request of that kind for the contact, or registers one already done.
21. After an erasure the request stays, with "erased contact" in place of the name.
22. (cut by the product owner)

### S6 - Retention (C)

23. In Privacy: keep messages, files and contacts without activity "forever" (default), or 3, 6, 12, 24, 36 or 60 months.
24. Choosing a shorter time shows how many messages, files and idle contacts would go, asks to confirm, and starts 24 h later; until then it can be undone.
25. Each day messages older than that are deleted with their files, in batches; a conversation left empty goes too. Open conversations and pending
    messages lose only what is older. History older than it is not stored.
26. A contact without activity in that time is erased as in S1, of kind `retention`. Activity: a message, also in groups; a deal; an order; an open
    request; or a row of the audit log about them, or `updated_at`, newer than the limit.

### S7 - Who receives data, and the record of processing (C)

27. Privacy lists what the company has on now: AI connections of its agents and of transcription (provider and host), the online store, HTTP and MCP
    hosts, global MCP servers and the web search provider its agents use. Nothing is typed by hand.
28. Controller, privacy contact e-mail, law and legal basis are fields of it.
29. "Download record" gives a Markdown record of processing (LGPD 37, GDPR 30) made of 23, 27 and 28 and the kinds of data stored.
30. A new switch on the contact, "Don't send to AI", off by default: no AI step or agent, no transcription (automatic or asked) and no AI filling of
    fields for them. "Don't use bot" stays as it is.

### S8 - Operator and documents (C)

31. `pnpm accounts company erase` deletes an archived company with everything, files included, after typing its name; it refuses an active one
    and leaves one instance row in the audit log.
    `pnpm accounts user erase` deletes a person's account through the existing removals (last admin and last master refused, chats released); the audit log keeps the name of who acted.
32. `docs/privacy.md`: each duty, the article, the feature and the file that does it, what it does not do (WhatsApp's copies, backups, providers,
    session keys), and what the operator owes. Also: a restored backup
    brings people back, so erasures are repeated; a new `APP_SECRET` forgets them; names typed in notes about others or in documents are not found.
33. `docs/privacy/` has a model of data processing agreement (GDPR 28(3), LGPD 39) and an incident runbook with both deadlines, marked as models to be
    checked by a lawyer.
34. The README has "GDPR and LGPD compliance": SuperBaileys has the features to comply with both, each linked, and one sentence that who operates it
    answers for its own compliance. No other law, certification or legal review is claimed.
35. The side-effects row "Contact data" is guarded by the test of criterion 4, which fails when a new column holds the person.

## Side effects

| Item               | Applies? | Where                                                                       |
| ------------------ | -------- | --------------------------------------------------------------------------- |
| Audit sentence     | yes      | 8, 16: `contact.erase`, `contact.data_export`, `privacy.*`, and erased rows |
| Tenant isolation   | yes      | doors 1, 4, 5: RLS, tenant keys                                             |
| Access             | yes      | 1, 14, 17                                                                   |
| Error texts        | yes      | both catalogs                                                               |
| Queue or job       | yes      | `privacy`                                                                   |
| Realtime           | yes      | 3: `contact`, `conversation`, `deal`, `order`                               |
| Migration          | yes      | only adds; the CHECK of `contact_via` grows                                 |
| Screen or control  | yes      | contact's page, Settings                                                    |
| WhatsApp behaviour | yes      | 6: nothing is sent; nothing new reaches WhatsApp                            |
| Contact data       | yes      | the whole plan                                                              |
| Logs               | yes      | ids and counts                                                              |
| Paid service       | no       |                                                                             |
| Decisions          | yes      | AD-113                                                                      |

## Out of scope

| Excluded                                      | Why                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| A form where the person asks by themselves    | identity must be proven; requests arrive by WhatsApp or e-mail and an admin registers them |
| Erasing from WhatsApp, or from an AI provider | no such call exists; the document says who to ask                                          |
| Consent campaigns and cookie banners          | the panel has no marketing sends and only cookies for the session and the language         |
| Other laws (CCPA and others)                  | the same features serve them, but nobody checked each one: not claimed                     |

## Assumptions

| Assumption                               | Chosen default                               | Rationale                                            | Confirmed? |
| ---------------------------------------- | -------------------------------------------- | ---------------------------------------------------- | ---------- |
| Won deals                                | erased too, with the number shown before     | Renato's scope says deals; the store keeps its order | y (PO)     |
| Orders of the store                      | stay without the person                      | records of money that the law makes a company keep   | y (PO)     |
| A message sent before and arriving after | dropped                                      | it is data from before the erasure                   | y (PO)     |
| Where Privacy lives                      | its own category in Settings                 | a tab of Service at first; Renato did not find it    | changed    |
| Retention erases idle contacts           | yes, only without messages, deals and orders | a phone book without purpose is what art. 15 ends    | y (PO)     |

## Checks

**Docs check (A):** user guide, architecture (queue, data model), decisions, side-effects, the AGENTS files of db, shared, worker, api and web -
"Erase data", the `privacy` queue, two tables, AD-113 and the "Contact data" row added; the store's contract stays true.
**Side effects check (A):** audit sentence, tenant isolation, access, error texts, queue, realtime, migration, screen, copy, contact data, logs,
decisions - the RLS check had to learn that `erasures` is append only; the button for who has only orders or groups was missing (fixed).

**Review (A), fresh reviewer, one fix pass:** 9 findings (2 high, 4 medium, 3 low), all fixed, each with a test unless said:

1. An admin could blank older rows of deals by naming a contact after them, and a living namesake lost theirs. A name now reaches a row only
   when no living contact has it and the contact had it before the row was written; "Delete contact" looks for no names.
2. The search in groups ran with every other message of the instance waiting (6 s in a company with 500,000 group messages in one group). It
   runs before the locks; under them only what was written meanwhile is read (2.3 s there, measured by hand; most of it a scan for new rows).
3. The rewrite of others' group messages lost a file stored at the same moment. The rows are locked.
4. Contact cards kept the name and phone. They lose the person's card, in groups and in the conversations of others.
5. A file uploaded while its customer was erased stayed in storage. The api deletes it (no test: it needs the exact moment).
6. A reaction or vote that arrived late put the number back. It is dropped.
7. "Delete contact" was offered while an order without a contact held the phone. The same search as the erasure's decides.
8. A picture stored after the api stopped waiting was left. Its key is always in the list of files.
9. Group conversations are locked before their messages, as everywhere else (no test: a deadlock was not reproduced).

**Docs check (B):** user guide (copy, Privacy tab, the Service row), architecture (data model), AD-113, the AGENTS files of db, api and web.
**Side effects check (B):** audit sentence, tenant isolation, access, error texts, migration, screen, copy, dependency (`fflate`), contact data,
logs, decisions - the browser test found that "today" was refused where the day is ahead of the company's (fixed).

**Review (B), fresh reviewer, one fix pass:** 13 findings (4 medium, 9 low), all fixed:

1. The copy had no places, votes or reactions. It has the person's own, also those left on messages of others in groups.
2. Joining or erasing the contact during a download gave a ZIP with a part missing that looked whole. The download fails.
3. Orders were copied as the store sent them, with the address of its panel and a buyer who may be somebody else. Fields are named one by one.
4. Groups where the person never wrote and answers to bots were missing. Added; a bot's variables and a waiting webhook are left out, as the code says.
5. The list of who receives data had tools the agency hid, and lacked the pages an AI opens. It asks the rules that a turn uses.
6. Contact cards showed other people. Only the person's own card stays, the others are counted.
7. Smaller: the closing day in UTC, an error that stayed on the requests, a failure to register the copy that nobody saw, a year 0000, the wrong
   reason for a file past the limit of files, ids of ours in the file.

**Docs check (C):** user guide (new section Privacy), self-hosting (erasing a company or an account), architecture (data model), AD-113, docs map, README,
the AGENTS files of db, worker and web - new: `docs/privacy.md` and its two models. The contact's page text moved out of "CRM and sales".
**Side effects check (C):** audit sentence, tenant isolation, access, error texts, queue, migration, screen, copy, logs, contact data, decisions - a company
with deals could not be deleted (a deal holds its contact and stage), found by the test that looks for a row in every table.

**Review (C), fresh reviewer, one fix pass:** 13 findings (1 high, 4 medium, 8 low), all fixed:

1. High: the idle-contact query read the log again for each contact (82 s for 5,000). Read once and hashed; a test times 4,000 contacts. Files of
   erased people now go before retention in each sweep.
2. Retention forgot who objected to AI or to the bot: these contacts stay.
3. Retention changed a group's members and bot list: only an erasure that was asked for does.
4. "Don't send to AI" missed a group's other id and the other form of a Brazilian mobile: every id is looked up, for agents and transcription alike.
5. Missing tests added: the worker's sweep, pending messages, orders, the log, the deal step, a merge, deleting files by prefix.
6. A deal step ended the flow for who is out of the AI: the deal is made without what the AI would fill.
7. An order that only carries the person's phone keeps the contact too.
8. The record said orders go; 9. the document said one cookie; both corrected. 10. Names are escaped in the record.
9. Erasing a default company makes another one default. 12. The company stays locked while its files go.
10. History that was too old can be asked of the phone again when more is kept.
