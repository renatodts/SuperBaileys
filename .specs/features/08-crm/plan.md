# CRM: every company keeps its customers as contacts with tags, custom fields, full history and CSV import

**Approved**: pending
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** pending

## Problem

A company using SuperBaileys has no record of its customers outside the chat. A contact row is
created when a customer first writes (`findOrCreateContact` in `packages/db/src/inbox.ts`), but it
holds only the WhatsApp push name, the phone and the WhatsApp ids: nobody can open a list of the
company's customers, search one, correct a name, tag a customer as "VIP" or "Lead quente", keep a
company-specific fact such as "CPF" or "Plano", or see every conversation a customer ever had
across the company's numbers. The customers a business already has (a spreadsheet, another CRM)
cannot be brought in, so the panel only knows people who happened to write since the number was
connected. Attendants keep that knowledge in their heads or in a parallel sheet, and it is lost
when they leave or the conversation moves to a colleague. Evidence: the repository at `5f17e1c`
(2026-12-20) has no contacts screen, no tags, no custom fields and no import; the vision doc
(https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV, "Recursos do MVP"): "Contatos (CRM leve):
contato criado automaticamente pela conversa, com etiquetas, campos personalizados, histórico
completo e importação de CSV." and, for roles, "Admin da empresa: ... criar filas, etiquetas,
campos e fluxos" and "Atendente: ... editar contatos e negócios".

When this ships, everyone working in a company opens "Contatos", finds any customer by name or
phone, filters by tag, opens the customer's page with their tags, custom fields, every
conversation (with its messages) and a log of who changed what; edits the name, tags and fields
there or from the side panel of an open conversation. A company admin defines the company's tags
and fields and imports a CSV of existing customers, who are matched to the right person when they
later write on WhatsApp.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| A user sees or changes a contact, tag or field of a company they have no access to (another agency, another company, an archived company) | every new table is company-scoped with forced RLS and composite tenant FKs (AD-003); routes read through `withTenant` with the inbox's explicit company list (AD-018); a tag can be put only on a contact of its own company (composite FK `contact_tags` → `tags (id, agency_id, company_id)`) | 4, 5, 15, 41 |
| An attendant (role `agent`) creates, renames or deletes the company's tags or fields, or imports a CSV | `canManageCrm(actor, companyId)` in `@superbaileys/db` (admin of that company or agency master) is checked by every definition and import route before writing | 14, 22, 32 |
| An import or a WhatsApp message creates a second contact for a person the company already has | import dedupes on the phone and its Brazilian variant (with or without the mobile 9) against `phone` and the digits of `jid`; inbound matching falls back to a contact with no WhatsApp id whose phone is the sender's phone or its variant; partial unique index on `(company_id, phone)` (door 1) | 34, 35, 45, 46 |
| An import wipes data a person typed (a name an attendant corrected, a field value) | an import only fills an empty name and sets the fields its cells hold; an empty cell never clears; a row that is invalid is skipped whole | 36, 37 |
| A half-applied import (some rows written, then a failure) | the confirmed import runs in one transaction; a failure rolls back every row | 39 |
| An import sends anything to WhatsApp or to the customer | the import only writes Postgres rows; no queue is touched (no `enqueue*` call in the import path) | 40 |
| Deleting a tag or a field silently erases customer data an admin did not mean to | delete is behind a confirmation that says how many contacts hold it; the api deletes the tag's links and removes the field's key from `contacts.custom_fields` in the same transaction | 17, 25 |
| The contact history shows a conversation or message of another company, or a note to someone who may not see it | history reads go through `withTenant` (RLS on conversations and messages); notes are shown only as the inbox already shows them to the same viewer (any member of the company) | 28, 41 |
| A user's change goes unrecorded | each contact, tag, field and import change writes one `audit_log` row in the same transaction (AD-025) | 12, 20, 30 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| A Brazilian mobile number can appear in its WhatsApp id with or without the ninth digit (`55` + area code + `9XXXXXXXX`, or + `XXXXXXXX` for accounts created before the 9 was added), so the phone a business has in its sheet may differ from the WhatsApp id by that digit | doc | WAHA, "Brazilian Phone Numbers" https://waha.devlike.pro/docs/apps/brazilian-phone-numbers/ ; Gupshup, "inconsistencies for mobile numbers and their WhatsApp IDs in Brazil (digit 9)" https://support.gupshup.io/hc/en-us/articles/4407840924953 (read 2026-12-20). The plan matches both forms, so it does not depend on which one a given account uses |

## Shape

This reuses the existing `contacts` rows the worker already creates (no second contact store),
the inbox's tenant scope (`withTenant` with the explicit company list, AD-018), the inbox's
message timeline (`listMessages`, `GET /conversations/:id/messages`) for the history, `audit_log`
(AD-025) for the activity log and the realtime bus (AD-016) for live refreshes. Every rule that
changes an outcome (who may change what, search, tag filter, ordering, phone normalisation and the
Brazilian variant, CSV parsing, header mapping, value validation, import dedupe and merge,
inbound matching) runs in `@superbaileys/db` (`contacts.ts`, `contacts-csv.ts`) and the api routes,
driven by Vitest against real Postgres; the web only renders and calls the api.

1. user -> `apps/web` `/contacts` (new) - list with search, company and tag filters; `GET /contacts` (new) -> `listContacts` (new, `@superbaileys/db`)
2. user -> `apps/web` `/contacts/[id]` (new) - `GET /contacts/:id` returns the contact with tags, field values, field definitions and conversations; edits go to `PATCH /contacts/:id`, `PUT|DELETE /contacts/:id/tags/:tagId` -> `@superbaileys/db` writes `contacts` / `contact_tags` (door 1) and one `audit_log` row; the api publishes realtime `contact` (door 3)
3. `/contacts/[id]` - history: the conversation list from step 2 and, for the chosen conversation, `GET /conversations/:id/messages` (exists); activity from `GET /contacts/:id/activity` (new) reading `audit_log` (exists)
4. company admin / master -> `/contacts` "Etiquetas" and "Campos" tabs (new) - `/tags`, `/custom-fields` routes (new) -> `tags`, `custom_fields` (door 1)
5. company admin / master -> `/contacts` "Importar CSV" (new) - `POST /contacts/import?companyId=&dryRun=1` with the file returns a report; the same call without `dryRun` writes it in one transaction -> `contacts`, `contact_tags`, `tags`, `audit_log`
6. worker `ingestInbound` (exists, changes) - `findOrCreateContact` falls back to a contact of the company with no `jid` and no `lid` whose phone matches the sender (or its Brazilian variant) and fills its WhatsApp ids
7. attendant -> `apps/web` inbox conversation (exists, changes) - a "Contato" side panel shows and edits the contact's name, tags and fields through the same routes, with a link to `/contacts/[id]`, and opens a conversation named in its address (`c` query) from the history

```mermaid
flowchart LR
    U[user] --> L["1. /contacts, new"]
    U --> P["2-3. /contacts/[id], new"]
    U --> I["7. inbox panel, exists"]
    A[admin / master] --> D["4. tags and fields tabs, new"]
    A --> CSV["5. Importar CSV, new"]
    L -->|"1. GET /contacts"| API[apps/api, exists]
    P -->|"2. GET, PATCH /contacts/:id, tags"| API
    P -->|"3. GET /conversations/:id/messages, /contacts/:id/activity"| API
    I -->|"7. same routes"| API
    D -->|"4. /tags, /custom-fields"| API
    CSV -->|"5. POST /contacts/import"| API
    API -->|"@superbaileys/db contacts.ts, door 1"| DB[(Postgres, exists)]
    API -->|"2. rt:events kind contact, door 3"| R[[Redis pub/sub, exists]]
    W["6. worker ingestInbound, exists"] -->|"6. match phone-only contact"| DB
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | a contact was only "who wrote"; now it is the company's customer record, which may exist before any WhatsApp message (imported or created by hand, `jid` and `lid` null) - `postMessage`/`checkMediaPost` already refuse a contact with no `jid`/`lid` (`no_recipient`), and no conversation exists for such a contact, so the inbox never reaches one |
| stored data | `contacts.custom_fields` starts `{}` for every existing row (column default); existing `phone` values are unique per company today (they come only from the unique `jid`), so the new unique index builds on current data; nothing to backfill |
| readers | inbox list and conversation header show `contacts.name`, which users can now edit (a refetch on the `contact` realtime event shows it); `GET /conversations/:id` unchanged; the Team audit list (`/account/audit`, master) shows the new `contact.*`, `tag.*`, `custom_field.*`, `contacts.import` actions (labels added to `apps/web/app/audit.tsx`) |
| shared code | `findOrCreateContact` (`packages/db/src/inbox.ts`) gains the phone fallback - callers: `ingestInbound` (worker `wa-inbound` consumer), `packages/db/test/inbox.test.ts`, `apps/worker/test`; `realtimeEventSchema` (`packages/shared/src/realtime.ts`) gains kind `contact` and optional `contactId` - producers: api routes, worker; consumers: `apps/api/src/realtime.ts` (filters by company, unchanged), `apps/web/app/chrome.tsx` `useRealtime` (type), inbox; `TopBar` `current` gains `'contacts'` - callers: every page using `TopBar`; `apps/web/app/audit.tsx` action labels |

```mermaid
erDiagram
    companies ||--o{ contacts : "has"
    companies ||--o{ tags : "defines"
    companies ||--o{ custom_fields : "defines"
    contacts ||--o{ contact_tags : "tagged"
    tags ||--o{ contact_tags : "on"
    contacts ||--o{ conversations : "has (per number)"
    conversations ||--o{ messages : "has"
    contacts ||--o{ audit_log : "activity (target_id)"
```

New: `tags`, `contact_tags`, `custom_fields`, `contacts.custom_fields`. One-way constraints (door 1):
`contacts (company_id, phone)` unique where phone is not null; `tags (company_id, lower(name))`
unique; `custom_fields (company_id, key)` unique; `contact_tags` primary key `(contact_id, tag_id)`
with composite tenant FKs to both sides.

```mermaid
stateDiagram-v2
    [*] --> NoWhatsApp : imported or created by hand (phone only)
    [*] --> OnWhatsApp : first inbound message (worker creates it, exists)
    NoWhatsApp --> OnWhatsApp : the person writes from that phone or its 9-digit variant (jid filled)
    OnWhatsApp --> OnWhatsApp : name, tags, fields edited; re-imported (fills only)
```

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `GET /contacts` | `companyId?`, `q?` (≤ 100), `tagId?`, `page?` (≥ 1) | `{items: [{id, company, name, phone, onWhatsApp, tags}], total, page, pageSize: 50}` | `200`, `400 invalid_request`, `401` | any member; only visible companies |
| `POST /contacts` | `{companyId, name, phone}` | the contact | `201`, `400 invalid_request`, `422 invalid_phone`, `409 contact_exists {contactId}`, `404` company not visible, `401` | any member of the company |
| `GET /contacts/:id` | - | `{id, company, name, phone, onWhatsApp, tags, fields: {key: value}, definitions, conversations: [{id, number, status, owner, lastMessageAt, preview}], canManage}` | `200`, `404`, `401` | any member |
| `PATCH /contacts/:id` | `{name?, fields?: {key: value or null}}` | the contact | `200`, `400 invalid_request`, `422 invalid_field {key}`, `404`, `401` | any member |
| `PUT` / `DELETE /contacts/:id/tags/:tagId` | - | - | `204`, `404` contact or tag not visible or of another company, `401` | any member |
| `GET /contacts/:id/activity` | `before?` | `{items: [{id, action, actorName, detail, createdAt}], nextCursor}` | `200`, `404`, `401` | any member |
| `GET /tags`, `GET /custom-fields` | `companyId` | list (with `contacts` count for tags) | `200`, `400`, `404`, `401` | any member |
| `POST /tags`, `PATCH /tags/:id`, `DELETE /tags/:id` | `{companyId, name, color}` / `{name?, color?}` | the tag / `204` | `201`/`200`/`204`, `400`, `409 tag_exists`, `422 limit_reached`, `403 forbidden`, `404`, `401` | company admin or master; agents `403` |
| `POST /custom-fields`, `PATCH /custom-fields/:id`, `DELETE /custom-fields/:id` | `{companyId, key, label, type, options?}` / `{label?, options?, position?}` | the field / `204` | `201`/`200`/`204`, `400`, `409 field_exists`, `422 limit_reached`, `403`, `404`, `401` | company admin or master |
| `POST /contacts/import` | query `companyId`, `dryRun?=1`; body: the CSV file (`text/csv`, ≤ 5 MiB) | `{rows, created, updated, skipped: [{line, reason}] (≤ 100 listed), skippedCount, unknownColumns, newTags}` | `200`, `400 invalid_csv`, `413 too_large`, `422 too_many_rows`, `403`, `404`, `401` | company admin or master |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. Stored CRM data | migration `0010_crm.sql` (drizzle) + `0011_crm_rls.sql` (hand-written): `contacts.custom_fields jsonb not null default '{}'` keyed by field `key`, values JSON strings / numbers (`number`), `YYYY-MM-DD` strings (`date`); partial unique index `contacts_company_phone_key (company_id, phone) where phone is not null`; `tags (id, agency_id, company_id, name, color, created_at)` unique `(company_id, lower(name))`; `contact_tags (contact_id, tag_id, agency_id, company_id, created_at, created_by)` pk `(contact_id, tag_id)`, FKs `(contact_id, agency_id, company_id)` → contacts and `(tag_id, agency_id, company_id)` → tags, cascade; `custom_fields (id, agency_id, company_id, key, label, type ('text','number','date','select'), options jsonb, position int, created_at)` unique `(company_id, key)`, `key` matching `^[a-z][a-z0-9_]{0,39}$` and immutable, `type` immutable; all with forced company RLS (AD-003) | a values table `contact_field_values (contact_id, field_id, value)`: more joins on every list and import for a light CRM, and the vision already names `campos personalizados (JSON)` on the contact; tags as a `text[]` on contacts: renaming or deleting a tag would rewrite every contact and nothing enforces that a tag exists in the company |
| 2. CSV contract | UTF-8 (BOM accepted; a file that is not valid UTF-8 is read as Windows-1252), first line is the header, delimiter `,` `;` or tab detected from the header line, RFC 4180 quoting; headers matched ignoring case and accents: `nome`/`name`, `telefone`/`phone`/`celular`/`whatsapp`, `etiquetas`/`tags` (several separated by `,` or `\|`), and each custom field by its `key` or `label`; other columns reported as `unknownColumns` and ignored; at most 10,000 data rows | asking the user to map every column in a wizard: more screens for the same result when the header already names the columns; xlsx: needs a parser dependency and the vision asks for CSV |
| 3. Realtime contract | `realtimeEventSchema` kind `contact` with optional `contactId`, published after a contact, its tags or its fields change and once after an import (`{kind: 'contact', companyId}`) | reusing kind `conversation`: a contact without conversations has no conversation id, and the inbox would refetch the open conversation for every CRM edit |

- Nothing else in this change is hard to reverse

## Criteria

### S1: everyone in a company finds and opens the company's contacts and corrects a name (P1)

A user opens "Contatos", searches a customer, opens their page and fixes the name; the inbox shows
the new name.

**Acceptance Criteria**

1. WHEN a user who works in at least one company (`canWork`) opens the top bar THEN it SHALL show a "Contatos" link to `/contacts`, after "Conversas"; users with no company see no link and `/contacts` redirects them to `/`
2. WHEN a user opens `/contacts` THEN the page SHALL list the contacts of every company they can see, 50 per page, ordered by name A-Z ignoring case (contacts with no name after the named ones, ordered by phone), ties by id, each row showing the name (or "Sem nome"), the formatted phone (or "Sem telefone" for a contact known only by its WhatsApp LID), the company name when the user sees more than one company, and the contact's tags
   - "ana", "Bruno", no name with phone 5511…, "álvaro" → "álvaro", "ana", "Bruno", then the unnamed one
3. WHEN the user types in the search box THEN the list SHALL show only contacts whose name contains the text ignoring case, or whose phone contains the digits typed (at least 3 digits), and the total SHALL count only those
   - "silva" matches "Maria Silva Souza"; "98765" matches phone `5511987654321`; "ab" with no digits matches names only
4. IF the user sees more than one company THEN the page SHALL offer a company filter ("Todas as empresas" by default); IF a `companyId` is not visible to the caller THEN `GET /contacts` SHALL answer an empty list, never another company's rows
5. The contacts list and every contact route SHALL read only companies in the caller's tenant scope (AD-018): another agency's contact id, a company the user is not a member of, and an archived company's contact SHALL answer `404`
6. WHEN the company has no contacts (or the search finds none) THEN the page SHALL show "Nenhum contato ainda." (or "Nenhum contato encontrado.") instead of the table; WHILE loading it SHALL show a loading state; IF the load fails THEN it SHALL show the error line "Não foi possível carregar os contatos." with "Tentar de novo"
7. WHEN there are more than 50 matching contacts THEN the page SHALL show "Mostrando 1-50 de N" and "Anterior"/"Próxima" buttons that move one page and keep the search and filters
8. WHEN the user opens a contact (`/contacts/<id>`) THEN the page SHALL show its name, formatted phone, company, whether it is on WhatsApp ("No WhatsApp" when it has a `jid` or `lid`, else "Ainda não conversou pelo WhatsApp"), its tags and fields (S2, S3) and history (S4)
9. WHEN a user edits the name on the contact page and saves THEN `PATCH /contacts/:id {name}` SHALL store the trimmed name (1-120 characters) and the inbox list and conversation header SHALL show it after their next refresh; an empty name SHALL be stored as null ("Sem nome")
   - " Ana  Paula " → "Ana  Paula" trimmed at the ends; 121 characters → `400 invalid_request`
10. WHEN a contact's name was set by a user THEN a later WhatsApp push name SHALL NOT replace it (the worker only fills an empty name, as today)
11. WHEN a contact, its tags or its fields change THEN the api SHALL publish realtime `{kind: 'contact', companyId, contactId}` and the open contact page, the contacts list and the inbox SHALL refetch
12. WHEN a contact's name changes THEN the api SHALL write `audit_log` `contact.update` with `target_type = 'contact'`, the contact id and `detail.changes = [{field: 'name', from, to}]` (values cut at 200 characters) in the same transaction
13. WHEN a user opens a conversation in the inbox THEN the header SHALL offer "Ver contato", a link to `/contacts/<contactId>`

### S2: tags the admin defines and everyone applies (P1)

A company admin creates the company's tags; any member tags and untags a contact; the list filters
by tag.

**Acceptance Criteria**

14. WHEN a company admin or an agency master opens `/contacts` THEN it SHALL show the tabs "Contatos", "Etiquetas", "Campos"; an agent SHALL see only "Contatos", and `POST`/`PATCH`/`DELETE /tags` from an agent SHALL answer `403 forbidden`
15. WHEN an admin creates a tag with a name (1-40 characters, trimmed) and one of the 8 colours offered THEN it SHALL belong to the chosen company and appear in that company's tag list with its contact count; IF a tag with the same name ignoring case exists in the company THEN `409 tag_exists`; IF the company already has 100 tags THEN `422 limit_reached`
   - "VIP" then "vip" in the same company → 409; "VIP" in two companies → both allowed
16. WHEN an admin renames a tag or changes its colour THEN every contact carrying it SHALL show the new name and colour
17. WHEN an admin deletes a tag THEN the panel SHALL first ask "Excluir a etiqueta X? Ela será removida de N contatos." and, once confirmed, the tag and all its links SHALL be gone; the contacts themselves SHALL stay
18. WHEN any member of the company adds a tag to a contact (picker of the company's tags on the contact page) THEN `PUT /contacts/:id/tags/:tagId` SHALL link it (adding it twice is a no-op `204`) and the chip SHALL show; WHEN they remove a chip THEN `DELETE` SHALL unlink it (removing an absent one is a no-op `204`)
19. IF the tag belongs to another company than the contact THEN `PUT /contacts/:id/tags/:tagId` SHALL answer `404` and link nothing
20. WHEN a tag is added to or removed from a contact THEN the api SHALL write `audit_log` `contact.tag_add` / `contact.tag_remove` with `detail.tag` = the tag's name; WHEN a tag is created, changed or deleted THEN `tag.create` / `tag.update` / `tag.delete` with `target_type = 'tag'`
21. WHEN the user picks a tag in the contacts list filter THEN the list SHALL show only contacts carrying that tag, and the total SHALL count only those; the filter offers the tags of the companies in view

### S3: custom fields the admin defines and everyone fills (P1)

A company admin defines fields such as "CPF" or "Plano"; any member fills them on the contact.

**Acceptance Criteria**

22. WHEN a company admin or master creates a field with a label (1-40 characters), a key (derived from the label: lower-case ASCII, accents removed, spaces to `_`, editable before saving, `^[a-z][a-z0-9_]{0,39}$`) and a type `Texto`, `Número`, `Data` or `Lista` (a list needs 1-50 options of 1-60 characters, no duplicates ignoring case) THEN it SHALL be added at the end of the company's fields; IF the key exists in the company THEN `409 field_exists`; IF the company has 50 fields THEN `422 limit_reached`; agents SHALL get `403`
    - label "Data de nascimento" → key `data_de_nascimento`; key "1cpf" → `400 invalid_request`
23. WHEN an admin changes a field's label, its list options or its position (move up / move down) THEN the change SHALL apply; the key and the type SHALL NOT be changeable (`400 invalid_request` if sent)
24. IF an admin removes a list option that contacts hold THEN those contacts' value SHALL stay stored and show with the mark "(opção removida)" until someone changes it
25. WHEN an admin deletes a field THEN the panel SHALL first ask "Excluir o campo X? O valor dele será apagado de N contatos." and, once confirmed, the definition SHALL be deleted and its key removed from every contact's `custom_fields` of that company in the same transaction
26. WHEN any member saves field values on the contact page THEN `PATCH /contacts/:id {fields}` SHALL validate each value by its type and store it: text ≤ 500 characters, trimmed; number a decimal written with `.` or `,` (stored as a JSON number); date a real calendar date `YYYY-MM-DD` (the form uses a date input); list one of the field's options; `null` or an empty string removes the value
    - number "1.234,5" → `422 invalid_field {key}`; "1234,5" → 1234.5; date "2026-02-30" → 422; unknown key → `422 invalid_field`
27. The contact page SHALL show every field of the company in its position order, with the value or empty, and the edit form SHALL use an input that fits the type (text, number, date, select with the options)
    Criterion 27a follows 27.

27a. WHEN a field value changes THEN the api SHALL write `audit_log` `contact.update` with `detail.changes` = `[{field: <label>, from, to}]` for the keys that changed only; saving with nothing changed SHALL write no row and publish nothing

### S4: the full history of a contact (P1)

Anyone in the company sees every conversation the contact had, on every number, with its messages,
and who changed the contact.

**Acceptance Criteria**

28. WHEN a user opens a contact page THEN it SHALL list the contact's conversations, one per number of the company the contact wrote to, newest activity first, each with the number label, the status ("Aguardando", "Em atendimento por X", "Resolvida"), the last message preview and time
29. WHEN the user picks a conversation in that list THEN the page SHALL show its messages read-only, newest at the bottom, loading older ones with "Carregar anteriores", as the inbox timeline shows them (media, notes, history events included), with "Abrir na caixa de entrada" linking to `/?c=<conversationId>`; WHEN the inbox opens with `?c=<id>` of a visible conversation THEN it SHALL open that conversation
30. WHEN the user opens the "Atividade" section THEN it SHALL list the `audit_log` rows whose target is the contact, newest first, 50 at a time, as sentences ("Ana mudou Nome de 'Maria' para 'Maria Souza'", "Ana adicionou a etiqueta VIP", "Ana importou o contato por CSV"), with date and time
31. WHEN a contact has no conversation THEN the history SHALL show "Nenhuma conversa ainda."

### S5: CSV import and new contacts, matched when the person later writes (P1)

A company admin imports existing customers from a CSV; any member adds one contact by hand;
neither duplicates a person, and the imported contact becomes the WhatsApp contact when that
person writes.

**Acceptance Criteria**

32. WHEN a company admin or master uses "Importar CSV" on `/contacts`, picks the company (when they manage more than one) and a file THEN the panel SHALL first send it with `dryRun=1` and show the report ("N linhas: X novos, Y atualizados, Z ignorados", the first 100 ignored lines with their reason, columns ignored, tags to be created) with "Importar" and "Cancelar"; "Importar" sends the same file without `dryRun` and shows the final counts; agents SHALL NOT see the button and the route SHALL answer them `403`
33. The CSV SHALL be read per door 2; a row needs a valid phone; the phone is normalised by: drop everything but digits (a leading `+` or `00` marks an international number kept as is, without the `00`); else 10 or 11 digits are a Brazilian number and get `55` in front; the result must have 12 to 15 digits, else the row is skipped with "telefone inválido"
    - "(11) 98765-4321" → `5511987654321`; "+351 912 345 678" → `351912345678`; "0044 7700 900123" → `447700900123`; "12345" → skipped
34. WHEN a row's phone, or its Brazilian variant (for `55` + 2-digit area code + 9 + 8 digits, the same without the 9; for `55` + area code + 8 digits starting with 6-9, the same with a 9 added), equals the `phone` or the digits of the `jid` of a contact of the company THEN the import SHALL update that contact instead of creating one
    - existing WhatsApp contact `551187654321@s.whatsapp.net`, CSV "11 98765-4321" → updated, not created; CSV "11 3456-7890" (landline, starts with 3) → no variant
35. IF two rows of the file have the same phone (or variant) THEN the later one SHALL be skipped with "telefone repetido (linha N)"
36. WHEN the import updates a contact THEN it SHALL set the name only if the contact has none, add the row's tags to the contact's tags (never remove one), and set each field the row has a non-empty cell for; empty cells SHALL change nothing
37. IF a cell of a custom field fails the field's validation (criterion 26) THEN the whole row SHALL be skipped with "valor inválido em <label>" and nothing of it written
38. WHEN a row names tags that do not exist in the company THEN the import SHALL create them (grey colour) and the report SHALL list them under tags to be created; IF that would pass 100 tags THEN the import SHALL answer `422 limit_reached` before writing anything
39. WHEN the import is confirmed THEN every row SHALL be written in one transaction, so a failure (database error, timeout) writes nothing and the panel shows "A importação falhou. Nada foi gravado."; the dry run and the confirmed run SHALL give the same counts for the same file and data
40. The import SHALL NOT send any message, read receipt or anything else to WhatsApp, and SHALL NOT create conversations
41. IF the file is over 5 MiB THEN the api SHALL answer `413 too_large`; over 10,000 data rows `422 too_many_rows`; no phone column, an empty file or a header only `400 invalid_csv`, and the panel SHALL show the reason ("A planilha precisa de uma coluna telefone.")
    - a `;`-separated file saved by Excel in Windows-1252 with "João" → name "João"; a quoted cell with a `;` inside → one cell
42. WHEN an import is confirmed THEN the api SHALL write one `audit_log` `contacts.import` (target the company, `detail` = counts and file name) and one `contact.import` per contact created or updated (`detail.created: true|false`), and publish one realtime `{kind: 'contact', companyId}`
43. WHEN any member uses "Novo contato" with a company, a name and a phone THEN `POST /contacts` SHALL normalise the phone as in criterion 33 and create the contact; IF a contact of the company has that phone or its variant THEN `409 contact_exists` with its id and the panel SHALL offer "Abrir contato"
44. WHEN a contact is created by hand THEN the api SHALL write `audit_log` `contact.create`
45. WHEN a customer writes from WhatsApp and no contact of the company has the message's `jid` or `lid`, but a contact with no `jid` and no `lid` has the sender's phone (the digits of the phone JID, primary or alternate) or its Brazilian variant THEN the worker SHALL use that contact, fill its `jid`/`lid` (and keep its `phone`), and create the conversation on it; the contact's name, tags and fields SHALL stay
    - imported `5511987654321`, message from `551187654321@s.whatsapp.net` → same contact, `jid` filled; imported contact that already has a `jid` → not taken over
46. IF more than one phone-only contact matches (a phone and its variant both stored, e.g. by hand before this rule) THEN the worker SHALL pick the oldest and SHALL NOT fail the message

### S6: the contact beside the conversation (P2)

The attendant sees and edits the customer's tags and fields without leaving the inbox.

**Acceptance Criteria**

47. WHEN a user opens a conversation THEN the header SHALL offer a "Contato" button that opens a side panel (a drawer over the timeline on narrow screens) with the contact's name, phone, tags (add/remove as criterion 18) and fields (edit as criterion 26), and "Ver contato" to the full page
48. WHEN the panel's contact changes elsewhere (realtime `contact` event for that contact) THEN the panel SHALL refetch, keeping an edit the user is typing only until they save or cancel
49. The contact page, the list and the panel SHALL work at 1280 px and 390 px wide: the list keeps name and phone visible and scrolls horizontally for the rest, the panel becomes a full-width drawer

## Out of scope

| Excluded | Why |
| --- | --- |
| Merging two contacts of the same person (a `jid` contact and a `lid` contact, or a duplicate imported before the person wrote) | needs moving conversations that may collide on `(number, contact)`; backlog "CRM v2: contact merge" |
| Deleting a contact and its messages; opt-out | LGPD feature in the backlog (PO Q4 of 03-inbox), which also erases S3 media |
| Starting a WhatsApp conversation from a contact (first message to an imported contact) | outbound to people who never wrote raises ban risk (vision "Campanhas com envio controlado") and needs its own rules; backlog |
| CSV export | not in the vision's MVP line; backlog |
| Inbox filter by tag, tags on inbox list rows | inbox v2 backlog (filters) |
| `bot_disabled` ("não usar bot") on the contact | belongs to the bot feature, which gives it meaning |
| Editing a contact's phone | the phone comes from WhatsApp or the import; a wrong one is a new contact; backlog |
| Contact photo | the gateway does not fetch profile pictures yet (vision "contatos, nomes e fotos recebidos na conexão"); backlog |
| Field types beyond text, number, date, list (multi-select, yes/no, link) | backlog |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| Who edits contacts | every member of the company edits name, tags and field values; only company admins and masters define tags and fields and import | vision roles table | n |
| Default country for phones without `+` | Brazil (`55` added to 10-11 digits) | product in Portuguese, companies default to `America/Sao_Paulo` | n |
| Import on an existing contact | fill an empty name, add tags, set non-empty cells; never clear, never remove a tag | protects what attendants typed | n |
| Invalid row | skipped whole and listed; the rest imported | a half-written row is worse than a skipped one | n |
| New tags in a CSV | created automatically (grey) | importers are admins, who may create tags | n |
| Activity per imported contact | one `contact.import` row per contact plus one summary row | "histórico completo" per contact | n |
| "Novo contato" by hand | included, any member | one-row case of the import rules; attendants register leads who called | n |
| List order | name A-Z, unnamed last | predictable for a customer list; recent activity lives in the inbox | n |
| History of messages | read-only timeline per conversation inside the contact page | the inbox is where replies happen | n |

**Open questions:** all Assumptions rows (n) go to the product-owner proxy with the defaults above as recommendations; plus "what must never happen" (recommendation: the `## Must never` table).

## Answers

none - no question was asked yet

## Differences from the source

None - no binding capture; the vision doc gives outcomes, not screens

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding for scope: "Contatos (CRM leve): contato criado automaticamente pela conversa, com etiquetas, campos personalizados, histórico completo e importação de CSV."; data model rows `contacts` ("campos personalizados (JSON), etiquetas") and `tags, custom_fields` ("definições usadas no CRM e no chat"); roles table
- Coordinator's start of this feature, 2026-12-20, relaying Renato ("bora continuar a implementar as features?") - CRM is the next feature (AD-022)
