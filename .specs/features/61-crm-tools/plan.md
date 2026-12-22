# Start conversations, export, tag filter, photo and more field types

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 2, 2 by 3, 3 by 6, 4 by 10 and 11, 5 by 18, 6 by 17, 7 by 8 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:**

- The photo route answers at once and checks in the background: a request held for 30 s kept one of the browser's few connections busy and stalled other screens; the realtime event brings the picture (13).
- The import also takes dates as `DD/MM/YYYY`, the form a spreadsheet writes back (10).
- Several choices use the panel's `Switch`, as every on/off option (AD-062).

**Review:** sent at 17f74b0
**Fix pass:** done - correcting a phone or deleting a contact locks its conversations first, so a message being sent is kept and the change refused (finding 1); found by the full browser suite: every part of a screen opened its own `/events` stream and the tag filter took the last browser connection, so the page now shares one (`apps/web/lib/realtime.ts`)
**Side effects check:** audit sentence, access, error texts, queue or job, realtime, migration, screen or control, copy, WhatsApp behaviour, contact data, logs, docs, decisions - found and fixed: the photo request held a browser connection for up to 30 s and would have delayed a deploy's shutdown; choices were bare checkboxes
**Docs check:** user-guide, architecture, decisions, self-hosting (step 15), STATE, AGENTS.md of db, shared, bot-engine, wa-gateway, api, e2e
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 2, high: 5, all fixed - C1 a looked-up id from a mistyped phone could not be undone: it can be, until a real message exists (5, 5a, door 5); C2 the holder check missed the ids a merge kept and the LID, and the 12 s wait: all are checked under the lock after re-reading (5); H1 one text form for all readers would break flows or HTTP: two named forms, each reader assigned (18, Shape 6); H2 and H3 the file did not import back: unambiguous headers, quoted tags, stored removed options accepted, limits said (10, 11); H4 photos starved lookups: a queue each and old jobs dropped (4, door 4); H5 photo queries had no limit: only contacts with a WhatsApp id, 300 a day per number (13)

## Problem

The CRM knows the customer but cannot reach out: a contact created by hand or imported has no
button to start a conversation, so the attendant picks up a phone. Contacts cannot leave the
product, the inbox cannot be narrowed to one tag, every customer is two initials instead of a face,
and a field is only text, number, date or a list with one choice. Evidence: backlog item `crmv2`,
approved by Renato (2026-12-21), second of two deliveries (the first is `60-contact-merge`).

When this ships, an attendant opens a contact and starts the conversation from the panel; an admin
downloads the contacts as a spreadsheet that can be imported again; the inbox filters by tag; the
customer's WhatsApp photo shows beside the name; and a field can also be yes or no, several choices,
e-mail, link or money, for people, flows and the AI alike.

## Must never

| Must never                                                     | Mechanism                                                                                                                                                                                            | Criterion |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The panel becomes a tool for mass messages to strangers        | one contact at a time, by a person, no text is sent by the button; at most 50 unknown phones a day are looked up per number                                                                          | 6         |
| Starting a conversation takes a chat from a colleague or a bot | an existing conversation is opened as it is, never changed                                                                                                                                           | 2         |
| A phone looked up is saved on the wrong contact                | after the answer the contact is read again under the company's contact lock; phone changed -> nothing written; JID and LID are both looked for in `contacts` and in `contact_wa_ids` (AD-079)        | 5         |
| A mistyped phone ties a contact to a stranger for good         | an id that came from a typed phone is marked (`wa_id_asked`); until a message exists the phone can still be corrected and the contact deleted, and that takes the id and the empty conversation away | 5a        |
| WhatsApp bans the number for asking too much                   | daily limits per number for phones looked up and photos asked, only contacts with a WhatsApp id have a photo asked, old jobs are dropped                                                             | 6, 13     |
| An export silently leaves out or changes data                  | every contact is in the file; what the import cannot take back is said in the panel                                                                                                                  | 10, 11    |
| Contacts leak by export                                        | company admin or master, one company per file, an audit row with the count and filters, never the data                                                                                               | 8, 9      |
| A cell runs as a formula in a spreadsheet                      | text that starts like a formula gets a leading apostrophe, which the import removes                                                                                                                  | 10        |
| The server fetches an address somebody chose                   | the photo's address comes from WhatsApp; only `https` on `whatsapp.net` hosts, no redirect, 2 MB, 10 s, and only a real JPEG, PNG or WebP is stored                                                  | 15        |
| A photo is seen by who cannot see the contact                  | served by the api under the contact's access, never by a public address                                                                                                                              | 14        |
| A stored value stops working in a flow or in the AI            | the old types keep their stored form; the new types are stored as text or number, and several choices as a list that every reader shows as text                                                      | 17, 18    |

## External behavior

| Behavior relied on                                                                                         | Verified by | Evidence                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------- |
| `onWhatsApp(phone)` tells whether a phone has an account and its id                                        | production  | already in use in `lookupPhone` (51-http-integrations door 6, AD-070)       |
| `profilePictureUrl(jid, 'image')` gives a temporary address, or fails when the person has none or hides it | doc         | https://baileys.wiki/docs/socket/privacy/ and the installed `baileys` types |

## Shape

1. `POST /contacts/:id/conversations` -> `startConversation` (new) - opens the existing conversation
   of that number, or creates one owned by the caller
2. A contact without a WhatsApp id: the api asks the number's gateway (`askGateway` (new), queue
   `wa-ask-<numberId>`) and waits up to 12 s for the answer in Redis
3. `POST /contacts/export` -> `exportContacts` (new) - the CSV of one company, with the list's filters
4. `GET /conversations` (exists) takes `tagId`
5. `POST /contacts/:id/photo` -> the gateway (queue `wa-photo-<numberId>`) stores the picture in S3 and answers;
   `GET /contacts/:id/photo` serves it
6. `parseFieldValue` (exists) learns the new types. A value becomes text in two forms: stored, for
   HTTP variables, the AI and the CSV; shown, for messages and conditions (`display`, exists) and the panel

```mermaid
sequenceDiagram
    participant W as Panel
    participant A as api
    participant R as Redis
    participant G as wa-gateway
    participant S as S3
    W->>A: 1. start conversation
    A->>A: startConversation
    A->>R: 2. askGateway, wa-ask lookup
    R->>G: job
    G-->>R: id or none
    A-->>W: conversation id
    W->>A: 5. photo, when the contact is opened
    A->>R: wa-photo
    G->>S: store
    G-->>R: stored or none
    W->>A: 3. exportContacts, 4. filter
    A->>A: 6. parseFieldValue, display
```

**Changes underneath**

| Front       | What changes                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a conversation may exist before any message                                                                                                          |
| stored data | `contacts` gets two photo columns and `wa_id_asked`; the field type enum gets five values                                                            |
| readers     | each reader of a field value keeps the form it has today; both forms learn lists                                                                     |
| shared code | `parseFieldValue` (callers: contact page, import, flows, test chat, AI `saveField`), `privacyOf`, `readContact`, bot-engine `display` and conditions |

```mermaid
erDiagram
    contacts ||--o{ conversations : "started from"
    companies ||--o{ custom_fields : "more types"
```

New: `photo_key`, `photo_checked_at`, `wa_id_asked`.

States: none - a started conversation is `open` with its owner, as a taken one.

## Surface

| Route                              | In                                                            | Out             | Status                                                                                                                                | Who                   |
| ---------------------------------- | ------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `POST /contacts/:id/conversations` | `numberId`                                                    | `{id, created}` | 200, 404, 409 `number_off`, `not_on_whatsapp`, `lookup_failed`, `contact_exists {contactId}`, 429 `lookup_limit`, 422 `invalid_phone` | member                |
| `POST /contacts/export`            | `companyId`, `q`, `tagId`                                     | the CSV file    | 200, 403, 404, 422 `too_many_rows`                                                                                                    | company admin, master |
| `GET /conversations`               | adds `tagId`                                                  | the list        | 200, 400, 401                                                                                                                         | member                |
| `POST /contacts/:id/photo`         |                                                               | `{checking}`    | 200, 404                                                                                                                              | member                |
| `GET /contacts/:id/photo`          |                                                               | the image       | 200, 404                                                                                                                              | member                |
| `POST /custom-fields`              | `type` also `boolean`, `multiselect`, `email`, `url`, `money` | the field       | 201, 403                                                                                                                              | company admin, master |

## Landing

| One-way door                        | Literal shape                                                                                                                                                                                    | Alternative rejected                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 1. photo of a contact               | `contacts.photo_key text null`, `contacts.photo_checked_at timestamptz null`; object `contacts/<agency>/<company>/<contact id>` overwritten by the next photo                                    | a new object per photo: orphans, and no way to find them for an erasure                                 |
| 2. field types                      | `custom_field_type` adds `boolean`, `multiselect`, `email`, `url`, `money`                                                                                                                       | a separate table of types                                                                               |
| 3. stored form                      | yes or no as the texts the panel shows, several choices as a JSON list in the options' order, e-mail in lower case, link with `https://`, money as a number in reais with two decimals           | booleans and cents: every flow condition, template, AI prompt and export would need its own translation |
| 4. one-off questions to the gateway | queues `wa-ask-<numberId>` (a phone) and `wa-photo-<numberId>` (a photo), jobs with an `askId`, dropped when older than the api waits (12 s, 30 s); answer in Redis `wa:answer:<askId>` for 60 s | reusing `wa-lookup`, whose answer goes to a bot's webhook call                                          |
| 5. an id that was asked for         | `contacts.wa_id_asked boolean not null default false`, true when a started conversation filled the id                                                                                            | treating every contact without messages so: today's rule protects ids WhatsApp showed                   |

## Criteria

### S1: Start a conversation (P1)

**Acceptance Criteria**

1. WHEN a member uses "Start conversation" on a contact's page THEN the panel SHALL open the inbox on the conversation of the chosen number; with one usable number it asks nothing, with several it asks which.
2. WHERE the contact already has a conversation on that number THEN it SHALL open as it is: status, owner, queue and bot do not change. Two starts at once SHALL give one conversation, the first one's.
3. WHERE there is none THEN one SHALL be created, open and owned by the caller, with a line in the timeline saying who started it, and nothing SHALL be sent to the customer until the attendant writes. WHEN the customer first answers THEN it SHALL stay open with its owner: no bot run, no round-robin.
4. IF the contact has no WhatsApp id THEN the number's gateway SHALL be asked first; no account answers 409 `not_on_whatsapp`, no answer in 12 s or a failure answers 409 `lookup_failed`, and nothing is created.
5. WHEN the id is found THEN the contact SHALL be read again; IF its phone changed THEN 409 `contact_changed`; IF another contact answers to the JID or the LID, also through a merge, THEN 409 `contact_exists` with a link to it; else both are saved, the phone keeping its form if it is the same number.
   5a. WHERE the id came from a started conversation and no message was exchanged THEN correcting the phone to another number SHALL drop the id and the empty conversation, and the contact SHALL be deletable.
6. The lookup SHALL be limited to 50 phones a day per number, counted before asking, the same phone once; beyond it 429 `lookup_limit`, whose text says the limit is for the day and that known contacts still work.
7. IF the number is of another company, stopped or not connected THEN the api SHALL answer 409 `number_off` (404 when invisible); a contact without phone and WhatsApp id shows no button.

### S2: Export (P1)

**Acceptance Criteria**

8. WHEN an admin uses "Export" on the contacts list THEN the browser SHALL download a CSV with every contact of the chosen company that matches the search and tag of the list, in its order; other people do not see the button and get 403. A dialog SHALL first name the company, the number of contacts and whether a search or tag applies; with all companies selected it asks for one.
9. Each export SHALL write one audit row `contacts.export` with the count and whether a search or tag was used, never the searched text.
10. The file SHALL open in Excel in Portuguese (UTF-8 with BOM, `;`) and SHALL be accepted by the import, giving back the same names, phones, tags and field values for the rows with a phone. A field whose label is a column the import knows, or repeats, has the header `campo:<key>`, which the import reads; a tag with `,` or `|` is quoted inside its cell; a value whose option was removed is accepted for the contact that already has it.
    - `=1+1` as a name -> written with an apostrophe, imported as `=1+1`; phone `351912345678` -> imported as the same; name with `;`, quotes and a line break -> the same
11. A contact without a phone SHALL be in the file with an empty phone. Above 10 000 contacts the dialog SHALL say the file must be split to be imported. More than 50 000 -> 422 `too_many_rows`.

### S3: Filter the inbox by tag (P1)

**Acceptance Criteria**

12. WHEN a tag is chosen in the inbox THEN the list SHALL show only conversations of contacts with it, together with the view, company and queue filters and through paging; groups have no tag and do not appear. The tags offered are those of the chosen company, and the filter goes away when its company does.

### S4: Photo (P2)

**Acceptance Criteria**

13. WHEN somebody opens a contact that has a WhatsApp id, on its page or beside a chat, and the photo was not checked in the last 24 h THEN the panel SHALL ask for it in the background and show it when it arrives, in the page, the chat header and the list; without one the initials stay and nobody sees an error. At most 300 photos a day SHALL be asked per number. The list never asks for one.
14. The photo SHALL be served only to who sees the contact.
15. IF the address is not `https` on a `whatsapp.net` host, redirects, passes 2 MB or 10 s, or the file is not a JPEG, PNG or WebP THEN nothing SHALL be stored; WHERE WhatsApp says there is none THEN the stored one stops being shown.
16. WHEN two contacts are merged THEN the kept contact's photo SHALL stay and be checked again.

### S5: More field types (P1)

**Acceptance Criteria**

17. WHERE the company creates a field THEN the types SHALL also be yes or no, several choices, e-mail, link and money; each has its control on the contact page and refuses what does not fit with 422 `invalid_field`. A link opens in a new tab, `http` or `https` only, with no access to the panel; the product never fetches it.
    - e-mail `Ana@X.com` -> `ana@x.com`; `ana@` -> 422; link `loja.com/a` -> the same as an https address; `javascript:x` -> 422; money `R$ 1.234,56` and `1234.56` -> 1234.56; `1.234` -> 1234; `12,345` -> 422; several choices with an unknown one -> 422, except one the contact already has
18. Flows (save an answer, conditions, message texts, HTTP variables), the test chat, the AI field tools, the import and the export SHALL read and write the new types; several choices are read from text separated by comma, `;`, `|` or line, also when an option has a comma. What a flow or the AI saves replaces the list; the AI is told the current choices and that they are replaced.
19. Existing fields, values and flows SHALL behave as before.
20. The AI SHALL be told the options of a list and the format of the other types when it saves a field, so it does not guess.

## Out of scope

| Excluded                                    | Why                                                       |
| ------------------------------------------- | --------------------------------------------------------- |
| sending a first message to many contacts    | mass messages get numbers banned; not in the backlog item |
| photo of a group and of group participants  | the item is about the contact                             |
| filtering the inbox by several tags at once | one covers the request                                    |
| field types in deals                        | the "Vendas v2" item reuses these types                   |
| contact data erasure                        | paused by Renato; its backlog item gets the photo         |

## Side effects

| Item               | Applies? | Where                                                            |
| ------------------ | -------- | ---------------------------------------------------------------- |
| Audit sentence     | yes      | 3 `conversation.start`, 9 `contacts.export`                      |
| Tenant isolation   | yes      | no new table; the filters and the export read under RLS          |
| Access             | yes      | 7, 8, 14                                                         |
| Error texts        | yes      | `number_off`, `not_on_whatsapp`, `lookup_failed`, `lookup_limit` |
| Queue or job       | yes      | door 4                                                           |
| Realtime           | yes      | existing kinds                                                   |
| Migration          | yes      | additive                                                         |
| Screen or control  | yes      | all slices, both sizes, e2e                                      |
| WhatsApp behaviour | yes      | 4, 13; a real-phone step                                         |
| Contact data       | yes      | photo object and columns, export file; backlog `lgpd`            |
| Logs               | yes      | ids and codes only; never the photo's address                    |
| Decisions          | yes      | one AD                                                           |

## Assumptions

None left open: product answers are in `## Answers`.

**Open questions:** none

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 lookups: "keep 50 a day per number; the same phone must not count twice" - criteria 6
- Q2 owner: "agree" - criteria 2, 3
- Q3 export: "company admins and masters only, one company per file" - criteria 8
- Q4 types: "right set, nothing to add" - criteria 17
- Q5 photo: "once a day, on opening, in those three places; the list only shows photos already stored" - criteria 13
- Q6 one tag: "enough" - criteria 12
- Q7 who starts: "any member; the daily limit and audit row are the control" - criteria 1, 3
- Q8 what must never happen besides: "two conversations after a double click; a started conversation waking a bot or going to someone else; an export that silently leaves out or changes data; choices silently erased" - criteria 2, 3, 10, 11, 18

## Differences from the source

None

## Sources

- backlog item `crmv2` with its Ingest note (2026-12-21) - binding - scope
