# CRM: every company keeps its customers as contacts with tags, custom fields, full history and CSV import

**Approved**: 2026-12-20 - product-owner proxy: "APROVO, com 4 condições." (1) `PATCH`/`DELETE /custom-fields/:id` by an agent answer `403 forbidden` and write nothing, with api tests (criteria 23, 25); (2) `contact.update` from/to cut at 200 characters (criterion 27a) and the LGPD backlog line in `.specs/STATE.md` includes erasing or anonymising, through the owner pool, the `audit_log` rows whose target is the contact; (3) criterion 33a gets a tested example of a field labelled "Telefone" against a CSV column "Telefone"; (4) criterion 39's test checks that a failed import writes no `audit_log` row and publishes no realtime event - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at 20b61b4
**Fix pass:** pending
**Break the plan:** round 1 - critical: 1 - high: 3 - C1 a unique `(company_id, phone)` index made the worker's existing jid/phone fill throw for a person first seen by LID and then imported, losing their messages after the retries: door 1 now has a plain (non-unique) lookup index, dedupe stays in code, new Must never row and criterion 45a; H1 the same index made a second message under the other 9-digit form throw `contact vanished`: gone with the unique index, criterion 45a covers it; H2 several phone columns (Telefone and Celular) had no defined winner: door 2 and criterion 33a give the order `whatsapp`, `celular`, `telefone`/`phone`, first valid cell wins, and the built-in headers win over a custom field with the same label; H3 a trunk `0` ("(011) 98765-4321") passed as an international number: criterion 33 now strips one leading `0` and accepts a number without `+`/`00` only as Brazilian (10-11 digits, or 12-13 starting with `55`)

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

| Must never                                                                                                                                | Mechanism                                                                                                                                                                                                                                                                                                                                          | Criterion           |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| A user sees or changes a contact, tag or field of a company they have no access to (another agency, another company, an archived company) | every new table is company-scoped with forced RLS and composite tenant FKs (AD-003); routes read through `withTenant` with the inbox's explicit company list (AD-018); a tag can be put only on a contact of its own company (composite FK `contact_tags` → `tags (id, agency_id, company_id)`)                                                    | 4, 5, 15, 41        |
| An attendant (role `agent`) creates, renames or deletes the company's tags or fields, or imports a CSV                                    | `canManageCrm(actor, companyId)` in `@superbaileys/db` (admin of that company or agency master) is checked by every definition and import route before writing                                                                                                                                                                                     | 14, 22, 32          |
| An import or a WhatsApp message creates a second contact for a person the company already has                                             | import dedupes on the phone and its Brazilian variant (with or without the mobile 9) against `phone` and the digits of `jid`; inbound matching falls back to a contact with no WhatsApp id whose phone is the sender's phone or its variant; the import reads the phone columns in a fixed order (door 2)                                          | 33a, 34, 35, 45, 46 |
| A customer's WhatsApp message is lost or its job fails because of a CRM rule (break C1, H1)                                               | no unique constraint on `contacts.phone` (door 1 keeps a plain index); the phone fallback in `findOrCreateContact` only reads and fills ids of a phone-only contact, and every existing path (fill of a missing form, insert of a new contact) keeps working when another contact has the same phone                                               | 45, 45a, 46         |
| An import wipes data a person typed (a name an attendant corrected, a field value)                                                        | an import only fills an empty name and sets the fields its cells hold; an empty cell never clears; a row that is invalid is skipped whole                                                                                                                                                                                                          | 36, 37              |
| A half-applied import (some rows written, then a failure)                                                                                 | the confirmed import runs in one transaction; a failure rolls back every row                                                                                                                                                                                                                                                                       | 39                  |
| An import sends anything to WhatsApp or to the customer                                                                                   | the import only writes Postgres rows; no queue is touched (no `enqueue*` call in the import path)                                                                                                                                                                                                                                                  | 40                  |
| Deleting a tag or a field silently erases customer data an admin did not mean to                                                          | delete is behind a confirmation that says how many contacts hold it; the api deletes the tag's links and removes the field's key from `contacts.custom_fields` in the same transaction                                                                                                                                                             | 17, 25              |
| The contact history shows a conversation or message of another company, or a note to someone who may not see it                           | history reads go through `withTenant` (RLS on conversations and messages); notes are shown only as the inbox already shows them to the same viewer (any member of the company)                                                                                                                                                                     | 28, 41              |
| Import or "Novo contato" reveals that a phone exists in another company or agency (PO Q10a)                                               | dedupe and `409 contact_exists` query only the chosen company inside `withTenant` scoped to it                                                                                                                                                                                                                                                     | 43a                 |
| The CSV file or custom field values are kept anywhere but the contact rows: disk, S3, api logs, `audit_log` (PO Q10b)                     | the import parses the request body in memory and never writes it; the api error handler logs only message and code (exists); `contacts.import` detail holds counts and the file name only; `contact.update` changes of a field hold the field label and its from/to values (the contact's own history, PO Q6 condition applies to the summary row) | 42, 42a             |
| A CRM edit or an import changes a conversation's owner, queue or status, triggers a bot or queues anything (PO Q10c)                      | CRM writes touch only `contacts`, `contact_tags`, `tags`, `custom_fields`, `audit_log`; no `enqueue*` call in `contacts.ts` or the CRM routes                                                                                                                                                                                                      | 40                  |
| A name, tag, label or field value typed by a user or read from a CSV is rendered as HTML (PO Q10d)                                        | the web renders them only as React text children, never `dangerouslySetInnerHTML`                                                                                                                                                                                                                                                                  | 49a                 |
| Deleting a contact loses messages or media (PO Q11)                                                                                       | `DELETE /contacts/:id` refuses (`409 contact_has_history`) a contact that has a conversation, a `jid` or a `lid`                                                                                                                                                                                                                                   | 51                  |
| A user's change goes unrecorded                                                                                                           | each contact, tag, field and import change writes one `audit_log` row in the same transaction (AD-025)                                                                                                                                                                                                                                             | 12, 20, 30          |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                            | Verified by | Evidence                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Brazilian mobile number can appear in its WhatsApp id with or without the ninth digit (`55` + area code + `9XXXXXXXX`, or + `XXXXXXXX` for accounts created before the 9 was added), so the phone a business has in its sheet may differ from the WhatsApp id by that digit | doc         | WAHA, "Brazilian Phone Numbers" https://waha.devlike.pro/docs/apps/brazilian-phone-numbers/ ; Gupshup, "inconsistencies for mobile numbers and their WhatsApp IDs in Brazil (digit 9)" https://support.gupshup.io/hc/en-us/articles/4407840924953 (read 2026-12-20). The plan matches both forms, so it does not depend on which one a given account uses |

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

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a contact was only "who wrote"; now it is the company's customer record, which may exist before any WhatsApp message (imported or created by hand, `jid` and `lid` null) - `postMessage`/`checkMediaPost` already refuse a contact with no `jid`/`lid` (`no_recipient`), and no conversation exists for such a contact, so the inbox never reaches one                                                                                                                                                                                                                                 |
| stored data | `contacts.custom_fields` starts `{}` for every existing row (column default); existing `phone` values are unique per company today (they come only from the unique `jid`), and the new index is a plain lookup index, so nothing to backfill and no write can collide on it                                                                                                                                                                                                                                                                                                            |
| readers     | inbox list and conversation header show `contacts.name`, which users can now edit (a refetch on the `contact` realtime event shows it); `GET /conversations/:id` unchanged; the Team audit list (`/account/audit`, master) shows the new `contact.*`, `tag.*`, `custom_field.*`, `contacts.import` actions (labels added to `apps/web/app/audit.tsx`)                                                                                                                                                                                                                                  |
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
`contacts.phone` stays not unique (break C1); `tags (company_id, lower(name))`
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

| Route                                                                          | In                                                                                                                                            | Out                                                                                                                                                                | Status                                                                                                                | Who                                   |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `GET /contacts`                                                                | `companyId?`, `q?` (≤ 100), `tagId?`, `page?` (≥ 1)                                                                                           | `{items: [{id, company, name, phone, onWhatsApp, tags}], total, page, pageSize: 50}`                                                                               | `200`, `400 invalid_request`, `401`                                                                                   | any member; only visible companies    |
| `POST /contacts`                                                               | `{companyId, name, phone}`                                                                                                                    | the contact                                                                                                                                                        | `201`, `400 invalid_request`, `422 invalid_phone`, `409 contact_exists {contactId}`, `404` company not visible, `401` | any member of the company             |
| `GET /contacts/:id`                                                            | -                                                                                                                                             | `{id, company, name, phone, onWhatsApp, tags, fields: {key: value}, definitions, conversations: [{id, number, status, owner, lastMessageAt, preview}], canManage}` | `200`, `404`, `401`                                                                                                   | any member                            |
| `PATCH /contacts/:id`                                                          | `{name?, fields?: {key: value or null}}`                                                                                                      | the contact                                                                                                                                                        | `200`, `400 invalid_request`, `422 invalid_field {key}`, `404`, `401`                                                 | any member                            |
| `PUT` / `DELETE /contacts/:id/tags/:tagId`                                     | -                                                                                                                                             | -                                                                                                                                                                  | `204`, `404` contact or tag not visible or of another company, `401`                                                  | any member                            |
| `GET /contacts/:id/activity`                                                   | `before?`                                                                                                                                     | `{items: [{id, action, actorName, detail, createdAt}], nextCursor}`                                                                                                | `200`, `404`, `401`                                                                                                   | any member                            |
| `GET /tags`, `GET /custom-fields`                                              | `companyId`                                                                                                                                   | list (with `contacts` count for tags)                                                                                                                              | `200`, `400`, `404`, `401`                                                                                            | any member                            |
| `POST /tags`, `PATCH /tags/:id`, `DELETE /tags/:id`                            | `{companyId, name, color}` / `{name?, color?}`                                                                                                | the tag / `204`                                                                                                                                                    | `201`/`200`/`204`, `400`, `409 tag_exists`, `422 limit_reached`, `403 forbidden`, `404`, `401`                        | company admin or master; agents `403` |
| `POST /custom-fields`, `PATCH /custom-fields/:id`, `DELETE /custom-fields/:id` | `{companyId, key, label, type, options?}` / `{label?, options?, move?: 'up' or 'down'}` (move swaps with the neighbour, settled in the build) | the field / `204`                                                                                                                                                  | `201`/`200`/`204`, `400`, `409 field_exists`, `422 limit_reached`, `403`, `404`, `401`                                | company admin or master               |
| `DELETE /contacts/:id`                                                         | -                                                                                                                                             | -                                                                                                                                                                  | `204`, `409 contact_has_history`, `403`, `404`, `401`                                                                 | company admin or master               |
| `POST /contacts/import`                                                        | query `companyId`, `dryRun?=1`; body: the CSV file (`text/csv`, ≤ 5 MiB)                                                                      | `{rows, created, updated, skipped: [{line, reason}] (≤ 100 listed), skippedCount, unknownColumns, newTags}`                                                        | `200`, `400 invalid_csv`, `413 too_large`, `422 too_many_rows`, `403`, `404`, `401`                                   | company admin or master               |

## Landing

| One-way door         | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Alternative rejected                                                                                                                                                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Stored CRM data   | migration `0010_crm.sql` (drizzle) + `0011_crm_rls.sql` (hand-written): `contacts.custom_fields jsonb not null default '{}'` keyed by field `key`, values JSON strings / numbers (`number`), `YYYY-MM-DD` strings (`date`); plain index `contacts_company_phone_idx (company_id, phone) where phone is not null` (not unique: a person first seen by LID and then imported holds the same phone as the import until a merge exists, break C1); `tags (id, agency_id, company_id, name, color, created_at)` unique `(company_id, lower(name))`; `contact_tags (contact_id, tag_id, agency_id, company_id, created_at, created_by)` pk `(contact_id, tag_id)`, FKs `(contact_id, agency_id, company_id)` → contacts and `(tag_id, agency_id, company_id)` → tags, cascade; `custom_fields (id, agency_id, company_id, key, label, type ('text','number','date','select'), options jsonb, position int, created_at)` unique `(company_id, key)`, `key` matching `^[a-z][a-z0-9_]{0,39}$` and immutable, `type` immutable; all with forced company RLS (AD-003) | a values table `contact_field_values (contact_id, field_id, value)`: more joins on every list and import for a light CRM, and the vision already names `campos personalizados (JSON)` on the contact; tags as a `text[]` on contacts: renaming or deleting a tag would rewrite every contact and nothing enforces that a tag exists in the company |
| 2. CSV contract      | UTF-8 (BOM accepted; a file that is not valid UTF-8 is read as Windows-1252), first line is the header, delimiter `,` `;` or tab detected from the header line, RFC 4180 quoting; headers matched ignoring case, accents and surrounding spaces: `nome`/`name`, phone columns `whatsapp`, `celular`, `telefone`/`phone` (read in that order per row, the first cell that gives a valid phone wins), `etiquetas`/`tags` (several separated by `,` or `\|`), and each custom field by its `key` or `label` (a built-in header wins over a field label with the same text; such a field is imported by its key); other columns reported as `unknownColumns` and ignored; at most 10,000 data rows                                                                                                                                                                                                                                                                                                                                                              | asking the user to map every column in a wizard: more screens for the same result when the header already names the columns; xlsx: needs a parser dependency and the vision asks for CSV                                                                                                                                                           |
| 3. Realtime contract | `realtimeEventSchema` kind `contact` with optional `contactId`, published after a contact, its tags or its fields change and once after an import (`{kind: 'contact', companyId}`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | reusing kind `conversation`: a contact without conversations has no conversation id, and the inbox would refetch the open conversation for every CRM edit                                                                                                                                                                                          |

- Nothing else in this change is hard to reverse

## Criteria

### S1: everyone in a company finds and opens the company's contacts and corrects a name (P1)

A user opens "Contatos", searches a customer, opens their page and fixes the name; the inbox shows
the new name.

**Acceptance Criteria**

1. WHEN a user who works in at least one company (`canWork`) opens the top bar THEN it SHALL show a "Contatos" link to `/contacts`, after "Conversas"; users with no company see no link and `/contacts` redirects them to `/`
2. WHEN a user opens `/contacts` THEN the page SHALL list the contacts of every company they can see, 50 per page, ordered by name A-Z ignoring case and accents (contacts with no name after the named ones, ordered by phone), ties by id, each row showing the name (or "Sem nome"), the formatted phone (or "Sem telefone" for a contact known only by its WhatsApp LID), the company name when the user sees more than one company, and the contact's tags
   - "ana", "Bruno", no name with phone 5511…, "álvaro" → "álvaro", "ana", "Bruno", then the unnamed one
3. WHEN the user types in the search box THEN the list SHALL show only contacts whose name contains the text ignoring case and accents, or whose phone contains the digits typed (at least 3 digits), and the total SHALL count only those
   - "silva" matches "Maria Silva Souza"; "98765" matches phone `5511987654321`; "ab" with no digits matches names only
4. IF the user sees more than one company THEN the page SHALL offer a company filter ("Todas as empresas" by default); IF a `companyId` is not visible to the caller THEN `GET /contacts` SHALL answer an empty list, never another company's rows
5. The contacts list and every contact route SHALL read only companies in the caller's tenant scope (AD-018): another agency's contact id, a company the user is not a member of, and an archived company's contact SHALL answer `404`
6. WHEN the company has no contacts (or the search finds none) THEN the page SHALL show "Nenhum contato ainda." (or "Nenhum contato encontrado.") instead of the table; WHILE loading it SHALL show a loading state; IF the load fails THEN it SHALL show the error line "Não foi possível carregar os contatos." with "Tentar de novo"
7. WHEN there are more than 50 matching contacts THEN the page SHALL show "Mostrando 1-50 de N" and "Anterior"/"Próxima" buttons that move one page and keep the search and filters
8. WHEN the user opens a contact (`/contacts/<id>`) THEN the page SHALL show its name, formatted phone, company, whether it is on WhatsApp ("No WhatsApp" when it has a `jid` or `lid`, else "Ainda não conversou pelo WhatsApp"), its tags and fields (S2, S3) and history (S4)
9. WHEN a user edits the name on the contact page and saves THEN `PATCH /contacts/:id {name}` SHALL store the trimmed name (1-120 characters) and the inbox list and conversation header SHALL show it after their next refresh; an empty name SHALL be stored as null ("Sem nome")
   - " Ana Paula " → "Ana Paula" trimmed at the ends; 121 characters → `400 invalid_request`
10. WHEN a contact's name was set by a user THEN a later WhatsApp push name SHALL NOT replace it (the worker only fills an empty name, as today)
11. WHEN a contact, its tags or its fields change THEN the api SHALL publish realtime `{kind: 'contact', companyId, contactId}` and the open contact page, the contacts list and the inbox SHALL refetch
12. WHEN a contact's name changes THEN the api SHALL write `audit_log` `contact.update` with `target_type = 'contact'`, the contact id and `detail.changes = [{field: 'name', from, to}]` (values cut at 200 characters) in the same transaction
13. WHEN a user opens a conversation in the inbox THEN the header SHALL offer "Ver contato", a link to `/contacts/<contactId>`

### S2: tags the admin defines and everyone applies (P1)

A company admin creates the company's tags; any member tags and untags a contact; the list filters
by tag.

**Acceptance Criteria**

14. WHEN a company admin or an agency master opens `/contacts` THEN it SHALL show the tabs "Contatos", "Etiquetas", "Campos"; an agent SHALL see only "Contatos", and `POST`/`PATCH`/`DELETE /tags` from an agent SHALL answer `403 forbidden`
15. WHEN an admin creates a tag with a name (1-40 characters, trimmed) and one of the 8 colours offered THEN it SHALL belong to the chosen company and appear in that company's tag list with its contact count; IF a tag with the same name ignoring case exists in the company THEN `409 tag_exists`; IF the company already has 100 tags (`TAG_LIMIT`) THEN `422 limit_reached` and the panel shows "Limite de 100 etiquetas por empresa atingido."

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

22. WHEN a company admin or master creates a field with a label (1-40 characters), a key (derived from the label: lower-case ASCII, accents removed, spaces to `_`, editable before saving, `^[a-z][a-z0-9_]{0,39}$`) and a type `Texto`, `Número`, `Data` or `Lista` (a list needs 1-50 options of 1-60 characters, no duplicates ignoring case) THEN it SHALL be added at the end of the company's fields; IF the key exists in the company THEN `409 field_exists`; IF the company has 50 fields (`FIELD_LIMIT`) THEN `422 limit_reached` and the panel shows "Limite de 50 campos por empresa atingido."; agents SHALL get `403`
    - label "Data de nascimento" → key `data_de_nascimento`; key "1cpf" → `400 invalid_request`
23. WHEN an admin changes a field's label, its list options or its position (move up / move down) THEN the change SHALL apply; the key and the type SHALL NOT be changeable (`400 invalid_request` if sent); IF an agent calls `PATCH /custom-fields/:id` THEN `403 forbidden` and nothing changes (approval condition 1)
24. IF an admin removes a list option that contacts hold THEN those contacts' value SHALL stay stored and show with the mark "(opção removida)" until someone changes it
25. WHEN an admin deletes a field THEN the panel SHALL first ask "Excluir o campo X? O valor dele será apagado de N contatos." and, once confirmed, the definition SHALL be deleted and its key removed from every contact's `custom_fields` of that company in the same transaction; IF an agent calls `DELETE /custom-fields/:id` THEN `403 forbidden` and nothing is deleted (approval condition 1)
26. WHEN any member saves field values on the contact page THEN `PATCH /contacts/:id {fields}` SHALL validate each value by its type and store it: text ≤ 500 characters, trimmed; number a decimal written with `.` or `,` (stored as a JSON number); date a real calendar date `YYYY-MM-DD` (the form uses a date input); list one of the field's options; `null` or an empty string removes the value
    - number "1.234,5" → `422 invalid_field {key}`; "1234,5" → 1234.5; date "2026-02-30" → 422; unknown key → `422 invalid_field`
27. The contact page SHALL show every field of the company in its position order, with the value or empty, and the edit form SHALL use an input that fits the type (text, number, date, select with the options)
    Criterion 27a follows 27.

27a. WHEN a field value changes THEN the api SHALL write `audit_log` `contact.update` with `detail.changes` = `[{field: <label>, from, to}]` (from/to cut at 200 characters, approval condition 2a) for the keys that changed only; saving with nothing changed SHALL write no row and publish nothing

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

32. WHEN a company admin or master uses "Importar CSV" on `/contacts`, picks the company (when they manage more than one) and a file THEN the panel SHALL first send it with `dryRun=1` and show the report ("N linhas: X novos, Y atualizados, Z ignorados", the first 100 ignored lines with their reason, columns ignored, tags to be created) with "Importar N contatos em <Empresa>" (the target company's name in the report title and on the button, PO Q10) and "Cancelar"; the import screen shows the fixed hint "Números de outros países precisam começar com + e o código do país." (PO Q2); "Importar" sends the same file without `dryRun` and shows the final counts; agents SHALL NOT see the button and the route SHALL answer them `403`
33. The CSV SHALL be read per door 2; a row needs a valid phone; `normalizePhone` SHALL: with a leading `+` or `00`, keep the digits after it as an international number of 8 to 15 digits; otherwise drop everything but digits, drop one leading `0` (trunk prefix), and accept 10 or 11 digits as Brazilian (`55` put in front) or 12 or 13 digits that start with `55` as they are; anything else skips the row with "telefone inválido"
    - "(11) 98765-4321" → `5511987654321`; "(011) 98765-4321" → `5511987654321`; "55 11 98765-4321" → `5511987654321`; "+351 912 345 678" → `351912345678`; "0044 7700 900123" → `447700900123`; "12025550123" (no `+`) → `5512025550123` read as Brazilian; "12345" → skipped

    Criterion 33a follows 33 (break H2).

33a. WHEN a file has more than one phone column THEN each row SHALL take its phone from the first of `whatsapp`, `celular`, `telefone`/`phone` whose cell gives a valid phone; the row is skipped with "telefone inválido" only when none does - Telefone "(11) 3456-7890", Celular "(11) 98765-4321" → `5511987654321`; Telefone "(11) 3456-7890", Celular empty → `551134567890` - a custom field labelled "Telefone" (key `telefone_fixo`) and a CSV column "Telefone" → the column is read as the phone; a column `telefone_fixo` fills the field (approval condition 3)
34. WHEN a row's phone, or its Brazilian variant (for `55` + 2-digit area code + 9 + 8 digits, the same without the 9; for `55` + area code + 8 digits starting with 6-9, the same with a 9 added), equals the `phone` or the digits of the `jid` of a contact of the company THEN the import SHALL update that contact instead of creating one - existing WhatsApp contact `551187654321@s.whatsapp.net`, CSV "11 98765-4321" → updated, not created; CSV "11 3456-7890" (landline, starts with 3) → no variant
35. IF two rows of the file have the same phone (or variant) THEN the later one SHALL be skipped with "telefone repetido (linha N)"
36. WHEN the import updates a contact THEN it SHALL set the name only if the contact has none, add the row's tags to the contact's tags (never remove one), and set each field the row has a non-empty cell for; empty cells SHALL change nothing - contact "Maria Souza", CSV name "Maria S." → name stays "Maria Souza" and the contact counts as updated (PO Q3); contact with no name → CSV name stored; cell empty for a field holding "Ouro" → stays "Ouro"
37. IF a cell of a custom field fails the field's validation (criterion 26) THEN the whole row SHALL be skipped with "valor inválido em <label>" and nothing of it written
38. WHEN a row names tags that do not exist in the company THEN the import SHALL create them (grey colour) and the report SHALL list them under tags to be created; IF that would pass 100 tags THEN the import SHALL answer `422 limit_reached` before writing anything, shown as "Limite de 100 etiquetas por empresa atingido."
39. WHEN the import is confirmed THEN every row SHALL be written in one transaction, so a failure (database error, timeout) writes nothing, no `audit_log` row and no realtime event (published only after the commit, approval condition 4), and the panel shows "A importação falhou. Nada foi gravado."; the dry run and the confirmed run SHALL give the same counts for the same file and data
40. The import and every CRM edit SHALL NOT send any message, read receipt or anything else to WhatsApp, SHALL NOT queue any job, and SHALL NOT create conversations or change a conversation's status, owner or queue (PO Q10c)
41. IF the file is over 5 MiB (`IMPORT_MAX_BYTES`) THEN the api SHALL answer `413 too_large` ("O arquivo passa de 5 MB."); over 10,000 data rows (`IMPORT_MAX_ROWS`) `422 too_many_rows` ("O arquivo tem mais de 10.000 linhas."); no phone column, an empty file or a header only `400 invalid_csv` with `reason` `no_phone_column` / `empty`, and the panel SHALL show the reason ("A planilha precisa de uma coluna telefone.") - a `;`-separated file saved by Excel in Windows-1252 with "João" → name "João"; a quoted cell with a `;` inside → one cell
42. WHEN an import is confirmed THEN the api SHALL write one `audit_log` `contacts.import` (target the company, `detail` = counts and file name only, never row content, PO Q6) and one `contact.import` per contact created or updated (`detail.created: true|false`), and publish one realtime `{kind: 'contact', companyId}`
Criterion 42a follows 42 (PO Q10b).

42a. The import SHALL NOT store the uploaded file (no disk, no S3) and SHALL NOT log its content or any cell value

43. WHEN any member uses "Novo contato" (which shows the same hint as criterion 32) with a company, a name and a phone THEN `POST /contacts` SHALL normalise the phone as in criterion 33 and create the contact; IF a contact of the company has that phone or its variant THEN `409 contact_exists` with its id and the panel SHALL offer "Abrir contato"
    Criterion 43a follows 43 (PO Q10a).

43a. The import dedupe and `POST /contacts` SHALL look only at contacts of the chosen company: a phone held by a contact of another company or agency SHALL be created normally, never answered `409`

44. WHEN a contact is created by hand THEN the api SHALL write `audit_log` `contact.create`
45. WHEN a customer writes from WhatsApp and no contact of the company has the message's `jid` or `lid`, but a contact with no `jid` and no `lid` has the sender's phone (the digits of the phone JID, primary or alternate) or its Brazilian variant THEN the worker SHALL use that contact, fill its `jid`/`lid` (and keep its `phone`), and create the conversation on it; the contact's name, tags and fields SHALL stay
    - imported `5511987654321`, message from `551187654321@s.whatsapp.net` → same contact, `jid` filled; imported contact that already has a `jid` → not taken over
      Criterion 45a follows 45 (break C1, H1).

45a. WHEN an inbound message's contact form (`jid` or `lid`) is filled or a new contact is inserted and another contact of the company already has the same `phone` THEN the worker SHALL still store the message (no unique violation, no `contact vanished` error) - contact L (`lid` only) and imported X (`phone` P), message `chatJid` L, `chatJidAlt` P@s.whatsapp.net → stored on L, L gets `jid` and `phone` P, X unchanged; X attached by 45 to `551187654321@s.whatsapp.net`, then a message from `5511987654321@s.whatsapp.net` → stored on a new contact, as before this feature

Criterion 46 follows 45a.

46. IF more than one phone-only contact matches (a phone and its variant both stored, e.g. by hand before this rule) THEN the worker SHALL pick the oldest and SHALL NOT fail the message

Criteria 50 and 51 follow 46 (PO Q11).

50. WHEN a company admin or master uses "Excluir contato" on a contact page whose contact has no conversation and no `jid` and no `lid` (imported or created by hand, never wrote) THEN the panel SHALL ask "Excluir o contato X? Esta ação não pode ser desfeita." and, once confirmed, `DELETE /contacts/:id` SHALL delete it and its tag links and write `audit_log` `contact.delete` (detail: name and phone) in the same transaction; agents SHALL NOT see the button and get `403` (PO Q11)
51. IF the contact has a conversation, a `jid` or a `lid` THEN the page SHALL NOT offer "Excluir contato" and `DELETE /contacts/:id` SHALL answer `409 contact_has_history` and delete nothing

### S6: the contact beside the conversation (P2)

The attendant sees and edits the customer's tags and fields without leaving the inbox.

**Acceptance Criteria**

47. WHEN a user opens a conversation THEN the header SHALL offer a "Contato" button that opens a side panel (a drawer over the timeline on narrow screens) with the contact's name, phone, tags (add/remove as criterion 18) and fields (edit as criterion 26), and "Ver contato" to the full page
48. WHEN the panel's contact changes elsewhere (realtime `contact` event for that contact) THEN the panel SHALL refetch, keeping an edit the user is typing only until they save or cancel
    Criterion 49a follows (PO Q10d).

49a. Names, tags, field labels and values SHALL be shown as text: an imported name `<script>alert(1)</script>` SHALL appear literally on the list, the contact page and the inbox, and run nothing

49. The contact page, the list and the panel SHALL work at 1280 px and 390 px wide: the list keeps name and phone visible and scrolls horizontally for the rest, the panel becomes a full-width drawer

## Out of scope

| Excluded                                                                                                                                                                                         | Why                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Merging two contacts of the same person (a `jid` contact and a `lid` contact, a person first seen by LID only and then imported, or both 9-digit forms seen; criterion 45a keeps their messages) | needs moving conversations that may collide on `(number, contact)`; backlog "CRM v2: contact merge"                                                                                  |
| Deleting a contact that has messages; opt-out                                                                                                                                                    | LGPD feature (PO Q4 of 03-inbox; PO Q11 of 08-crm recommends it right after the CRM), which also erases S3 media; only a never-contacted contact is deletable here (criteria 50, 51) |
| Starting a WhatsApp conversation from a contact (first message to an imported contact)                                                                                                           | outbound to people who never wrote raises ban risk (vision "Campanhas com envio controlado") and needs its own rules; backlog                                                        |
| CSV export                                                                                                                                                                                       | not in the vision's MVP line; backlog                                                                                                                                                |
| Inbox filter by tag, tags on inbox list rows                                                                                                                                                     | inbox v2 backlog (filters)                                                                                                                                                           |
| `bot_disabled` ("não usar bot") on the contact                                                                                                                                                   | belongs to the bot feature, which gives it meaning                                                                                                                                   |
| Editing a contact's phone                                                                                                                                                                        | the phone comes from WhatsApp or the import; a wrong one is a new contact; backlog                                                                                                   |
| Contact photo                                                                                                                                                                                    | the gateway does not fetch profile pictures yet (vision "contatos, nomes e fotos recebidos na conexão"); backlog                                                                     |
| Field types beyond text, number, date, list (multi-select, yes/no, link)                                                                                                                         | backlog                                                                                                                                                                              |

## Assumptions

| Assumption                             | Chosen default                                                                                                                   | Rationale                                                              | Confirmed?   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------ |
| Who edits contacts                     | every member of the company edits name, tags and field values; only company admins and masters define tags and fields and import | vision roles table                                                     | y (PO proxy) |
| Default country for phones without `+` | Brazil (`55` added to 10-11 digits)                                                                                              | product in Portuguese, companies default to `America/Sao_Paulo`        | y (PO proxy) |
| Import on an existing contact          | fill an empty name, add tags, set non-empty cells; never clear, never remove a tag                                               | protects what attendants typed                                         | y (PO proxy) |
| Invalid row                            | skipped whole and listed; the rest imported                                                                                      | a half-written row is worse than a skipped one                         | y (PO proxy) |
| New tags in a CSV                      | created automatically (grey)                                                                                                     | importers are admins, who may create tags                              | y (PO proxy) |
| Activity per imported contact          | one `contact.import` row per contact plus one summary row                                                                        | "histórico completo" per contact                                       | y (PO proxy) |
| "Novo contato" by hand                 | included, any member                                                                                                             | one-row case of the import rules; attendants register leads who called | y (PO proxy) |
| List order                             | name A-Z, unnamed last                                                                                                           | predictable for a customer list; recent activity lives in the inbox    | y (PO proxy) |
| History of messages                    | read-only timeline per conversation inside the contact page                                                                      | the inbox is where replies happen                                      | y (PO proxy) |

**Open questions:** none - all resolved by the product-owner proxy (Answers)

## Answers

Product-owner proxy (fresh sub-agent, under Renato's standing authorization of 2026-12-20), round of 2026-12-20:

- Q1 who edits contacts: "Aceito. Todo membro da empresa edita nome, etiquetas e valores de campos. Só o admin da empresa e o master criam, alteram e excluem etiquetas e campos e importam CSV. Isso segue a tabela de papéis do vision doc: o admin \"cria filas, etiquetas, campos e fluxos\" e o atendente \"edita contatos e negócios\". Condição: a checagem `canManageCrm` roda no servidor, em toda rota de definição e de importação. Esconder o botão na tela não basta como proteção." - criteria 14, 18, 22, 26, 32, 50; Must never row 2; Assumptions
- Q2 default country: "Aceito. O padrão é Brasil (55), com as regras do critério 33, inclusive tirar um `0` inicial e ler 12 ou 13 dígitos começando com `55` como estão. Condição: a tela \"Importar CSV\" e o formulário \"Novo contato\" mostram a dica fixa \"Números de outros países precisam começar com + e o código do país\". Assim o caso \"12025550123\" lido como brasileiro não pega ninguém de surpresa." - criteria 32, 33, 43; Assumptions
- Q3 import over an existing contact: "Aceito. Sobre um contato existente, a importação só preenche o nome se estiver vazio, só adiciona etiquetas e só grava as células não vazias. Ela nunca limpa um valor nem remove uma etiqueta. Condição: quando a célula de nome do CSV for diferente do nome já gravado, o nome fica como está e o contato conta como \"atualizado\". Isso precisa estar explícito num teste." - criterion 36; Assumptions
- Q4 invalid row: "Aceito. Uma linha inválida é ignorada inteira e aparece no relatório com número e motivo, e o resto é importado. A prévia (dryRun) e a importação confirmada têm de dar exatamente as mesmas contagens (critério 39)." - criteria 37, 39; Assumptions
- Q5 new tags in a CSV: "Aceito. Etiquetas novas vindas do CSV são criadas automaticamente na cor cinza. A prévia lista essas etiquetas antes do \"Importar\", e o limite de 100 é checado antes de gravar qualquer coisa (critério 38)." - criteria 32, 38; Assumptions
- Q6 activity per imported contact: "Aceito. Cada contato criado ou atualizado ganha uma linha `contact.import`, e a importação ganha uma linha de resumo `contacts.import`, tudo na mesma transação. É isso que entrega o \"histórico completo\" por contato. Condição: o `detail` do resumo guarda só contagens e o nome do arquivo, nunca o conteúdo das linhas." - criterion 42; Assumptions
- Q7 "Novo contato" by hand: "Aceito. \"Novo contato\" entra, para qualquer membro da empresa. Usa a mesma normalização de telefone e a mesma deduplicação da importação: devolve `409 contact_exists` com \"Abrir contato\", procurando só dentro da própria empresa." - criteria 43, 43a, 44; Assumptions
- Q8 list order: "Aceito. A lista sai por nome de A a Z, sem diferenciar maiúsculas e acentos, com os sem nome por último, ordenados por telefone, e o id desempata. A atividade recente fica na caixa de entrada." - criterion 2 (ignoring case and accents); Assumptions
- Q9 message history: "Aceito. A página do contato mostra a linha do tempo de cada conversa só para leitura, com \"Abrir na caixa de entrada\" levando a `/?c=<id>`. As notas internas aparecem como a caixa de entrada já mostra para qualquer membro da empresa. A página não tem campo de resposta." - criterion 29; Assumptions
- Q10 what must never happen: "Aceito a tabela \"Must never\" e acrescento quatro linhas, cada uma com mecanismo e critério testável: (a) Importação e \"Novo contato\" nunca revelam que um telefone existe em outra empresa ou agência. A deduplicação e o `409` olham só a empresa escolhida. (b) O arquivo CSV e os valores de campos personalizados nunca são guardados fora das linhas de contato. Isso vale para disco, S3, logs da api e `audit_log` (só contagens e nome do arquivo). (c) Editar contato, etiqueta ou campo, ou importar, nunca muda o dono, a fila ou o status de uma conversa, nunca aciona bot e nunca enfileira nada. (d) Nome, etiqueta, rótulo e valor de campo vindos do usuário ou do CSV são sempre exibidos como texto, nunca como HTML. Precisa de um teste com `<script>` num nome importado. E uma condição de produto: a prévia e o botão de confirmação mostram o nome da empresa de destino (\"Importar 230 contatos em <Empresa>\"), para evitar importar na empresa errada." - Must never rows (a)-(d); criteria 32, 40, 42, 42a, 43a, 49a. Note on (b): the per-contact history rows (`contact.update`, Q6's `contact.import`) are the contact's own record and live in its agency's `audit_log`; the summary row holds counts and file name only, as Q6's condition says
- Q11 out of scope: "Confirmo a tabela \"Out of scope\" com uma exceção que entra agora: \"Excluir contato\" restrito, para admin da empresa e master. Vale só para contato sem nenhuma conversa e sem `jid`/`lid`, ou seja, importado ou criado à mão que nunca escreveu. Pede confirmação, apaga os vínculos de etiqueta e grava `contact.delete` no `audit_log`. Motivo: sem isso, um CSV importado errado (empresa ou arquivo errado) não tem como ser desfeito pelo cliente, e esse contato não tem mensagens nem mídia. A exclusão completa com mensagens e mídia (LGPD/opt-out) continua fora desta feature. Ela fica registrada como próxima feature logo depois do CRM e antes do funil, porque o vision doc pede \"opt-out e LGPD desde o início\" e o STATE já diz que não deve ficar para o fim do MVP. Merge de contatos, iniciar conversa a partir do contato, exportar CSV, filtro por etiqueta na inbox, `bot_disabled`, editar telefone, foto e outros tipos de campo continuam fora." - criteria 50, 51; Out of scope; the feature order is reported to the coordinator (Renato's project instructions fix the milestone order; STATE backlog notes the recommendation)
- Q12 limits: "Confirmo os limites: 100 etiquetas e 50 campos por empresa, CSV de até 5 MiB e 10.000 linhas, 8 cores de etiqueta. Condição: os limites ficam em constantes únicas no `@superbaileys/db`, e cada um tem critério com a mensagem em português que a tela mostra." - criteria 15, 22, 38, 41

## Differences from the source

None - no binding capture; the vision doc gives outcomes, not screens

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding for scope: "Contatos (CRM leve): contato criado automaticamente pela conversa, com etiquetas, campos personalizados, histórico completo e importação de CSV."; data model rows `contacts` ("campos personalizados (JSON), etiquetas") and `tags, custom_fields` ("definições usadas no CRM e no chat"); roles table
- Coordinator's start of this feature, 2026-12-20, relaying Renato ("bora continuar a implementar as features?") - CRM is the next feature (AD-022)
