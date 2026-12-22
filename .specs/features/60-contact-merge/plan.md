# Merge duplicate contacts and correct a phone

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 and 2 carried by criteria 8 and 22, 3 by 23, 4 by 1 and 24, 5 by 25, 6 by the Contact data row - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** numbered 60 and AD-079 (59 and AD-077 landed first, AD-078 is taken by an open PR); a phone rewritten in the other form of the same number keeps the ids of criterion 22, it is still that number; a merge that moved deals also publishes `deal`, or the sales board keeps the old name
**Review:** sent at 8da5115
**Fix pass:** done - F1 the messages answer of a joined conversation also says where it went; F2 the hold a round-robin assignment keeps aside joins too; and the carried draft is used once (first note)
**Side effects check:** audit sentence, tenant isolation, access, error texts, realtime, migration, screen, copy, contact data, docs, decisions - fixed: the sales board was not told of moved deals; Contact data goes to the `lgpd` backlog item at the merge
**Docs check:** user-guide, architecture (data model), decisions, STATE, AGENTS.md of db, api, web, e2e - changed all but api and web (no entry file or rule of theirs changed); the user guide said the chat panel edits the name and phone, corrected
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 2, high: 3, all fixed - C1 a typed phone counted as proof of identity: only WhatsApp ids decide who may be merged, and a phone typed on a LID-only contact is never an address (4, 19, 21); C2 a LID-only contact merged with an imported one split again: the asserted phone becomes an id of the kept contact, unless WhatsApp contradicts it (8); H1 a typo could be neither corrected nor merged: a different typed phone warns and does not refuse (4); H2 the audit cut long values: full values are kept (10); H3 an attendant lost a conversation unseen: the dialog and the timeline name both, and the admin's pick decides (1, 6, 11)

## Problem

One customer shows up as two or three contacts. WhatsApp names a person by a phone id (JID) or by an
anonymous id (LID); when a message carries only one of them, `findOrCreateContact` cannot know it is
the same person. The same happens when a LID-only contact is later imported from a spreadsheet, and
when WhatsApp used both Brazilian forms of a mobile number (with and without the ninth digit). The
customer's messages, tags, fields and deals are then split, and the attendant answers without half
of the history. A phone typed wrong in a contact cannot be corrected either: only the name and the
fields can be edited. Evidence: backlog item `crmv2`, approved by Renato (2026-12-21), first of two
deliveries (the second, `61-crm-tools`, brings starting a conversation, CSV export, the inbox tag
filter, the contact photo and more field types).

When this ships, an admin sees the likely duplicates of the company, compares two contacts side by
side, picks which one stays and joins them: one contact with every conversation, deal, tag and
field, and new messages in either address land on it. Anyone in the company can correct a phone.

## Must never

| Must never                                                                                            | Mechanism                                                                                                                                                                                                                                                                                            | Criterion |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A message, note, deal, bot run or tag is lost in a merge                                              | everything is repointed before the row is deleted, in one transaction; both contacts and their conversations are locked `FOR UPDATE`, which waits for writers in flight; the delete is refused by an explicit count check if anything still points at the old rows (the cascade never does the work) | 5, 6, 12  |
| A message arriving during the merge is lost                                                           | the writer's foreign key to the removed row fails, its job is retried (AD-014, 8 attempts) and finds the kept contact                                                                                                                                                                                | 13        |
| The merged person splits again on the next message                                                    | every id that is not on the kept contact goes to `contact_wa_ids`, which `findOrCreateContact` reads after the contacts and before creating one; a phone the admin joined to a LID-only contact goes there too, `seen = false`                                                                       | 8         |
| Two different people become one                                                                       | refused when WhatsApp itself shows two accounts: different JIDs, or different LIDs without the same JID number on both; a typed phone proves nothing in either direction; suggestions never merge alone                                                                                              | 3, 4      |
| A phone typed by a member makes a stranger's messages, or a webhook's message, reach the wrong person | ingest and `contactOfPhone` ignore the phone of a contact known only by LID unless an admin's merge asserted it; an asserted id is ignored when the message brings a different LID                                                                                                                   | 8, 21     |
| A reply goes to an address that does not belong to the person                                         | consequence of the rule above: both addresses are the same account; the kept JID is the one the customer wrote from last                                                                                                                                                                             | 7         |
| A merge crosses companies, or an agent merges                                                         | both contacts read under RLS and compared by company; `assertCanManage`                                                                                                                                                                                                                              | 2, 3      |
| A person's typed data disappears unseen                                                               | the comparison names every value that will not stay before the confirmation, and the audit row keeps them whole                                                                                                                                                                                      | 1, 10     |
| A conversation someone is answering vanishes from their screen, with their draft                      | the old conversation id answers where it went (`merged_records`); the chat reopens there with the draft                                                                                                                                                                                              | 11        |

## External behavior

| Behavior relied on                                                                            | Verified by | Evidence                                                                           |
| --------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------- |
| A Brazilian mobile may appear in WhatsApp with or without the ninth digit, and is one account | doc         | same source as 08-crm: https://waha.devlike.pro/docs/apps/brazilian-phone-numbers/ |

Nothing new is sent to WhatsApp.

## Shape

Reuses `phoneVariants`, `endRun`, `cancelSays`, the audit log and the realtime kinds `contact` and
`conversation`. The rules live in `packages/db/src/contact-merge.ts` (new), tested against Postgres.

1. `GET /contacts/duplicates` -> `listDuplicates` - pairs of one company, strongest reason first:
   same phone (either form); seen in a WhatsApp group as one person (`wa_group_participants` holds the
   LID beside the phone); same full name, one side known only by LID and the other without a LID
2. `GET /contacts/:id/merge/:otherId` -> `previewMerge` - what stays, what is joined, what does not
   stay, or why it is refused; writes nothing
3. `POST /contacts/:id/merge` -> `mergeContacts` - locks the company's contact lock (as import and
   new contact do), the conversations by id, then the contacts by id; re-reads the conversations;
   joins, writes the audit row, deletes the other contact
4. For each number where both have a conversation, `joinConversations` keeps one and moves the
   other's rows into it; other conversations only change contact
5. After the commit: realtime `contact` for both ids, `conversation` for each touched one
6. `findOrCreateContact` (exists), `senderLabel` and `nameBook` (exist) also look in `contact_wa_ids`

```mermaid
sequenceDiagram
    participant W as Contacts screen
    participant A as crm-routes
    participant D as contact-merge
    participant I as findOrCreateContact
    W->>A: 1. duplicates
    A->>D: listDuplicates
    W->>A: 2. compare two
    A->>D: previewMerge
    W->>A: 3. merge
    A->>D: mergeContacts, 4. joinConversations
    A-->>W: 5. the kept contact, realtime
    I->>I: 6. senderLabel, nameBook read contact_wa_ids too
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a contact may answer to more WhatsApp ids than its `jid` and `lid`                                                                                                                      |
| stored data | additive; nothing is backfilled                                                                                                                                                         |
| readers     | the contact's activity also shows what happened to the contacts joined into it                                                                                                          |
| shared code | `findOrCreateContact` (callers `ingestInboundTx`, `startWebhookCall`), `contactOfPhone`, `senderLabel`, `nameBook`, `updateContact`, `contactActivity`, `getConversation`, `getContact` |

```mermaid
erDiagram
    contacts ||--o{ contact_wa_ids : "also answers to"
    contacts ||--o{ merged_records : "received"
    contacts ||--o{ contact_distinct : "is not"
```

New: `contact_wa_ids`, `merged_records`, `contact_distinct`.

States: none - statuses of a conversation do not change meaning.

## Surface

| Route                                         | In                                         | Out                                                     | Status                                                                              | Who                   |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------- |
| `GET /contacts/duplicates`                    | `companyId`                                | `{items: [{a, b, reason}], more}`                       | 200, 403, 404                                                                       | company admin, master |
| `POST /contacts/duplicates/dismiss`           | `a, b`                                     |                                                         | 204, 403, 404                                                                       | company admin, master |
| `GET /contacts/:id/merge/:otherId`            |                                            | `{keep, other, result, lost, joined, refusal, version}` | 200, 403, 404                                                                       | company admin, master |
| `POST /contacts/:id/merge`                    | `otherId`, `version` (from the comparison) | the contact                                             | 200, 400, 403, 404, 409 `different_people`, `contact_changed`                       | company admin, master |
| `PATCH /contacts/:id`                         | adds `phone`                               | the contact                                             | 409 `contact_exists {contactId}`, 409 `phone_of_whatsapp`, 422 `invalid_phone`, 404 | member                |
| `GET /contacts/:id`, `GET /conversations/:id` |                                            | adds `movedTo` to a 404 of a merged id                  | 404                                                                                 | member                |

## Landing

| One-way door               | Literal shape                                                                                                                                                      | Alternative rejected                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| 1. other ids of a person   | `contact_wa_ids(id, agency_id, company_id, contact_id, wa_id, seen boolean, created_at)`, unique `(company_id, wa_id)`, composite FK to contacts ON DELETE CASCADE | arrays on `contacts`: no uniqueness across contacts                                 |
| 2. where a merged row went | `merged_records(old_id pk, agency_id, company_id, kind 'contact' or 'conversation', new_id, created_at)`; a later merge of the kept row repoints its rows          | reading the audit log: it is history, not a lookup                                  |
| 3. "not the same person"   | `contact_distinct(contact_a, contact_b, agency_id, company_id, created_by, created_at)`, `a < b`, FKs ON DELETE CASCADE                                            | hiding in the browser: the next admin sees it again                                 |
| 4. a merge is not undone   | the other contact row is deleted; its values stay in the audit row `contact.merge`                                                                                 | keeping it as a hidden contact: every list, import and lookup would have to skip it |

## Criteria

### S1: Merge two contacts (P1)

**Acceptance Criteria**

1. WHEN an admin uses "Merge with another contact" on a contact's page and picks one from a search of the same company THEN a dialog SHALL show both side by side (name, phone, tags, conversations, deals), let them switch which one stays, list each value that will not stay, and say when two conversations become one and who stops being its owner. It SHALL warn that a merge cannot be undone, and the confirm button names the action.
2. IF the caller is not an admin of the company or a master THEN the api SHALL answer 403 and the controls SHALL not be shown.
3. IF the two are the same contact THEN the api SHALL answer 400; of different companies or invisible, 404.
4. IF both have a JID and the numbers are not the same in either Brazilian form, or both have a LID, the LIDs differ and the JIDs do not prove one number THEN the merge SHALL answer 409 `different_people` and the dialog SHALL say so without a confirm button. A different typed phone SHALL only be shown as a warning.
   - JIDs `5511987654321` and `551187654321` -> merges, also with two LIDs; `...4321` and `...4322` -> 409; LID-only and imported phone -> merges; two LIDs, one JID -> 409; imported with a typo and the WhatsApp contact -> merges, warned
5. The kept contact SHALL own every conversation, deal and tag of both; a field or name it has stays, one it lacks comes from the other; "Do not use bot" and "AI does not change this contact" stay on if either was on.
6. WHERE both have a conversation on the same number THEN one conversation SHALL remain with the messages, notes, bot runs, deals and webhook calls of both in time order, unread counts added. It keeps the owner, status and queue of the one that asks for more attention: owned by a person, then waiting, then with the bot, then resolved; between two owned by people, the conversation of the contact the admin keeps; any other tie goes to the latest message.
7. The kept contact SHALL use the JID and the LID the customer wrote from last, else its own; with a JID the phone is that number (its own form if it is the same number), else its own, else the other's.
8. WHEN a message arrives on any id either contact had THEN it SHALL land on the kept contact and its conversation, and create no contact. Only when neither has a JID, the phone that stays on the kept contact counts as an id too, unless the message brings a LID that is not the kept contact's.
   - LID `L1` merged with imported `X`: from `X` alone -> kept; from `X` with `L1` -> kept; from `X` with `L2` -> a new contact; a contact with JID `A` merged with an import typed `T`: from `T` -> a new contact
9. IF the bot serves the conversation that is joined into another THEN its run SHALL end and its planned messages SHALL not leave; a bot serving the one that remains keeps going unless a bot switch of either is off.
10. The merge SHALL write one audit row `contact.merge` with the names, the removed id and the values that did not stay (whole, never cut); the contact's activity SHALL show it and the earlier activity of both.
11. WHEN somebody has the joined conversation open, or opens an old link of it or of the removed contact THEN the panel SHALL go to the one that remained, keeping an unsent text; and the timeline SHALL have a line saying who joined the conversations, and who had the other one.
12. IF any step fails THEN nothing SHALL change and nothing SHALL be published.
13. WHEN a message for the removed contact is being stored at the same moment THEN it SHALL end on the kept contact, once.

### S2: Likely duplicates (P1)

**Acceptance Criteria**

14. WHEN an admin opens Contacts, tab "Duplicates" THEN it SHALL list up to 100 pairs of the chosen company with the reason (same phone, seen as one person in a group, same name), each pair once, none that criterion 4 refuses, and an empty state.
    - two contacts "Maria" -> not listed; "Maria Souza" LID-only and "maria souza" imported -> listed; "Maria Souza" twice with different phones -> not listed
15. "Compare" SHALL open the dialog of criterion 1; after a merge the list refreshes.
16. "Not the same person" SHALL take the pair off the list for everybody; merging by hand stays possible.

### S3: Correct a phone (P1)

**Acceptance Criteria**

17. WHEN a member edits the phone on the contact's page THEN it SHALL be normalised as in "New contact" and saved, with the old and new values in the activity.
18. IF another contact of the company has it, in either form THEN 409 `contact_exists` and the screen SHALL link to that contact, and offer the merge to an admin.
19. IF the contact's phone comes from its WhatsApp JID THEN only the other Brazilian form of the same number SHALL be accepted, else 409 `phone_of_whatsapp`; the screen says the number comes from WhatsApp.
20. IF the value is empty THEN it SHALL clear the phone only of a contact known by LID, else 422 `invalid_phone`.
21. WHERE a contact is known only by LID THEN a phone typed on it SHALL be shown and searched, and SHALL neither receive messages arriving from that number nor be used by a webhook to reach that contact, unless criterion 8 made it an id.

### S4: What a merge must keep true (P1)

**Acceptance Criteria**

22. WHEN the phone of a contact known only by LID changes or is cleared THEN the id criterion 8 took from its old phone SHALL be removed; ids seen from WhatsApp SHALL stay.
23. After a merge, group messages, the participant list and mentions under any former id SHALL show the kept contact's name and link.
24. IF what would stay or be lost changed since the comparison was shown THEN the merge SHALL answer 409 `contact_changed`, write nothing, and the dialog SHALL load the new comparison.
25. A merge SHALL queue nothing for WhatsApp, start no bot run and assign nothing by round-robin; a bot held or off in either joined conversation stays so in the remaining one.

## Out of scope

| Excluded                                                        | Why                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| merging two WhatsApp accounts of one person                     | replies of one conversation can go to only one of them; backlog idea if asked         |
| merging by itself, without a person                             | a wrong merge is not undone                                                           |
| undo                                                            | door 4; the audit row holds what did not stay                                         |
| starting a conversation, export, tag filter, photo, field types | delivery 2, `61-crm-tools`                                                            |
| contact data erasure                                            | paused by Renato; its backlog item gets the three new tables and `contact.merge` rows |

## Side effects

| Item              | Applies? | Where                                                      |
| ----------------- | -------- | ---------------------------------------------------------- |
| Audit sentence    | yes      | 10; `contact.merge`, `contact.not_duplicate`               |
| Tenant isolation  | yes      | three tables, `findRlsGaps`                                |
| Access            | yes      | 2, 3                                                       |
| Error texts       | yes      | `different_people`, `contact_changed`, `phone_of_whatsapp` |
| Realtime          | yes      | Shape 5; existing kinds                                    |
| Migration         | yes      | additive                                                   |
| Screen or control | yes      | 1, 11, 14-19, both sizes, e2e                              |
| Contact data      | yes      | backlog `lgpd`                                             |
| Logs              | yes      | none new                                                   |
| Decisions         | yes      | one AD                                                     |

## Assumptions

None left open: product answers are in `## Answers`.

**Open questions:** none

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 who merges: "company admins and masters" - criteria 2
- Q2 same field on both: "the kept contact's wins, the others are listed" - criteria 1, 5
- Q3 owner of the joined conversation: "as written" - criteria 6
- Q4 two WhatsApp accounts: "refused" - criteria 4
- Q5 no undo: "accepted with a warning; whole values in the audit row are an exception to the 200-character cut of 08-crm" - criteria 1, 10
- Q6 same-name suggestions: "full names with one side known only by LID" - criteria 14
- Q7 who edits a phone: "any member" - criteria 17
- Q8 what must never happen besides: "a mistyped phone becoming an address; the name lost in groups; the merge itself waking a bot" - criteria 22, 23, 25

## Differences from the source

None - the scope is split in two deliveries, nothing is dropped

## Sources

- backlog item `crmv2` with its Ingest note (2026-12-21) - binding - scope
