# Sales funnel: every company moves its deals through stages on a kanban, linked to the contact and the conversation

**Approved**: 2026-12-20 - product-owner proxy: "APROVO, com 3 condições." (1) the api accepts only open→won, open→lost, won→open and lost→open, anything else (won→lost, a status equal to the current one) answers 422 `invalid_transition` and writes nothing, with api tests for won→lost and lost→won (criterion 21b); (2) `lostReason` is accepted only when the result is `status = lost`, else 400 `invalid_request`; trimmed, 1-200 characters, control characters refused with 400; "Reabrir" clears it (criteria 20, 20a, 21); (3) changing the stage of a won or lost deal is accepted, keeps the status and `closed_at` and writes `deal.move`, with an api test (criterion 21c) - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at 2368f81
**Fix pass:** done - fixed the 1 finding: the contact page reloads when a deal of that contact is created there or arrives by realtime, so "Excluir" disappears, and `contact_has_deals` has its own message ("Este contato tem negócios e não pode ser excluído."); the probe is a web test and was re-run in the browser. Notes not fixed: listed in review.md (a stage delete racing a move or create answers 500 instead of 409, no owner field in the new-deal form, small board refetch races)
**Break the plan:** round 1 - critical: 0 - high: 3 - H1 two admins deleting the last two stages at once (or adding the 20th) both passed a count check: every stage write now locks the pipeline row `FOR UPDATE` before counting (Must never row, criteria 28a, 29); H2 the inbox reloads its conversation list on every kind it does not know, so kind `deal` would refetch every open inbox: `inbox.tsx` ignores kind `deal` (shared code row, criterion 15a); H3 a deal whose owner left the company could not be edited without reassigning: the owner is validated only when it changes and the select keeps the current owner (criteria 9, 32)

## Problem

A company using SuperBaileys sells over WhatsApp, but nothing in the panel records a sale in
progress. When a customer asks for a quote, the attendant has no place to write "proposta de
R$ 1.800 enviada", no way to say who is following it up, and no view of how many sales are at
each step or how much money is on the table. The company keeps a parallel spreadsheet or another
CRM, copies the customer's name and phone into it by hand, and loses the link back to the chat
where the sale happened; nobody can tell which deals were won or lost. Evidence: the repository
at `5ed733e` (2026-12-20) has contacts, tags and custom fields (08-crm) and no deal, stage or
pipeline anywhere; the vision doc (https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV, "Recursos
do MVP"): "Funil de vendas: negócios em kanban por etapa, com valor, responsável e vínculo com o
contato e a conversa. Um negócio pode ser criado de dentro do chat."; data model: "`pipelines,
stages, deals` | empresa | funil, etapas em ordem, negócio com contato, conversa, valor em
centavos, responsável, status (aberto, ganho, perdido)"; roles: "Atendente: ... editar contatos e
negócios"; the coordinator's request: "Sales MVP funnel (deals in a kanban by stage, with value,
owner, status open/won/lost; each deal linked to contact and conversation; create a deal from
inside the chat)".

When this ships, everyone working in a company opens "Vendas" and sees the company's funnel as
columns (one per stage) holding its open deals, each card with title, contact, value and owner,
and each column with its count and total value. They create a deal from the board or from the
side panel of a conversation (contact and conversation already filled in), drag it to the next
stage or change the stage on its page, mark it won or lost, and see every change in its history.
The contact's page and the conversation's side panel list the contact's deals. A company admin
renames, adds, orders and removes stages.

## Must never

| Must never                                                                                                                                | Mechanism                                                                                                                                                                                                                                                                           | Criterion |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A user sees or changes a deal, stage or funnel of a company they have no access to (another agency, another company, an archived company) | new tables are company-scoped with forced RLS (AD-003) and composite tenant FKs to `contacts`, `conversations`, `pipelines` and `stages`; routes read through `withTenant` with the inbox's explicit company list (AD-018); an invisible id answers 404                             | 5, 33     |
| A deal points at a contact, conversation or stage of another company, or at a stage of another funnel                                     | composite FKs `deals (contact_id, agency_id, company_id)` → `contacts`, `(conversation_id, agency_id, company_id)` → `conversations`, `(stage_id, pipeline_id, agency_id, company_id)` → `stages`; `assertConversationOfContact` refuses a conversation of another contact with 422 | 10, 11    |
| An attendant (role `agent`) adds, renames, reorders or deletes stages, or deletes a deal                                                  | `assertCanManage(actor, companyId)` (exists, admin of that company or master) before each stage write and deal delete                                                                                                                                                               | 27, 31    |
| Deleting a stage loses deals                                                                                                              | `DELETE /stages/:id` refuses with `409 stage_not_empty` while any deal (open, won or lost) is in it; the FK from deals to stages is `ON DELETE RESTRICT`                                                                                                                            | 29        |
| A funnel ends up with no stage, or more than 20                                                                                           | every stage write locks the funnel's `pipelines` row `FOR UPDATE` before counting; `DELETE /stages/:id` refuses the last stage with `409 last_stage` (break H1)                                                                                                                     | 28a, 29   |
| Deleting a contact loses its deals                                                                                                        | `deleteContact` refuses a contact with a deal (`409 contact_has_deals`); the FK from deals to contacts is `ON DELETE RESTRICT`                                                                                                                                                      | 34        |
| A deal edit sends anything to WhatsApp or the customer, changes a conversation's owner or status, or triggers a bot                       | deal and stage writes touch only `pipelines`, `stages`, `deals`, `audit_log`; no `enqueue*` call in `deals.ts` or the sales routes                                                                                                                                                  | 35        |
| A deal's value is stored rounded or as a float                                                                                            | value is an integer number of cents (`bigint`) from 0 to 99 999 999 999; the api refuses a non-integer with 400                                                                                                                                                                     | 8         |
| A deal's owner is someone who cannot work in the deal's company                                                                           | `ownerUserId` must be among the company's assignees (company members and agency masters, the same list the inbox transfer uses) or 422 `invalid_owner`                                                                                                                              | 9         |
| A deal changes status by a path outside the state diagram (PO Q11)                                                                        | `setStatus` in `deals.ts` accepts only open→won, open→lost, won→open, lost→open; anything else 422 `invalid_transition`                                                                                                                                                             | 21b       |
| A lost reason stays on a deal that is not lost (PO Q11)                                                                                   | `lostReason` accepted only with a resulting status `lost`; reopening clears it                                                                                                                                                                                                      | 20a, 21   |
| A user's change goes unrecorded                                                                                                           | each deal and stage write inserts one `audit_log` row in the same transaction (AD-025)                                                                                                                                                                                              | 22, 30    |
| A title, stage name or lost reason typed by a user is rendered as HTML                                                                    | the web renders them only as React text children, never `dangerouslySetInnerHTML`                                                                                                                                                                                                   | 36        |

## External behavior

None - the funnel only reads and writes the product's own Postgres tables and publishes the
existing ids-only realtime events (AD-016); no WhatsApp call, no queue, no third party.

## Shape

This reuses the CRM's tenant scoping, role helpers (`assertMember`, `assertCanManage`), text
folding (`foldSql`), `audit()` and the realtime channel instead of adding new mechanisms; the
inbox's assignee list becomes a company-level function both use. Every rule that changes an
outcome (who may act, stage order, which deals a column holds and in what order, counts and
totals, search, the mine filter, value and owner validation) runs in `packages/db/src/deals.ts`
(new), reached by db and api tests.

1. browser `/sales` -> `apps/web` (exists) proxy `/api/*` (exists, AD-017) -> `apps/api` sales routes (new) - parse, scope with `withTenant` (exists)
2. `GET /board` -> `deals.ts` (new) `getBoard` - finds or creates the company's default funnel with its default stages (door 1), returns stages in order with count, total and the first 50 deals of each under the filters
3. `POST /deals`, `PATCH /deals/:id` -> `deals.ts` - validates contact, conversation, stage, owner, value; writes `deals` (door 1) and one `audit_log` row (exists)
4. stage routes -> `deals.ts` - admin only; writes `stages` and `audit_log`
5. after the commit -> `publishRealtime` (exists) kind `deal` (door 2) -> api SSE `/events` (exists) -> boards, deal pages, contact pages and side panels refetch
6. inbox side panel `ContactPanel` (exists) and contact page (exists) -> `GET /deals?contactId=` -> the contact's deals; "Novo negócio" -> `POST /deals` with the contact and conversation

```mermaid
flowchart LR
    B["1. apps/web /sales (exists app)"] --> W["1. proxy /api/* (exists)"]
    P["6. ContactPanel (exists)"] --> W
    W --> R["1. apps/api sales routes (new)"]
    R --> T["1. withTenant (exists)"]
    T --> D["2-4. deals.ts (new)"]
    D --> PG[("2-4. pipelines, stages, deals (door 1); audit_log (exists)")]
    R --> RT["5. publishRealtime kind deal (door 2)"]
    RT --> S["5. api SSE /events (exists)"]
    S --> B
    S --> P
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | nothing existing changes meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| stored data | new tables only; no backfill: a company's funnel is created on its first `GET /board` (door 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| readers     | the contact page and the inbox side panel show the contact's deals (criteria 23, 24); the top bar gains "Vendas" (criterion 1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| shared code | `listAssignees(tx, conversationId)` in `packages/db/src/inbox.ts` is split: the company part becomes `listCompanyAssignees(tx, companyId)` - callers (`grep -rn "listAssignees"`): `apps/api/src/routes.ts` (`GET /conversations/:id/assignees`), `transferConversation` in `inbox.ts`; both keep their behaviour (existing inbox tests). `deleteContact` in `contacts.ts` gains the deals check - caller: `DELETE /contacts/:id` (criterion 34). `realtimeEventSchema` in `packages/shared/src/realtime.ts` gains kind `deal` and `dealId` - publishers: api routes, worker; consumers: `useRealtime` in `apps/web/app/chrome.tsx`; the inbox's handler in `apps/web/app/inbox.tsx` reloads its list on every kind but `number`, so it must ignore `deal` (break H2, criterion 15a); the contacts list and panel act only on `contact` |

```mermaid
erDiagram
    companies ||--o{ pipelines : "has (one default)"
    pipelines ||--o{ stages : "ordered by position"
    stages ||--o{ deals : "holds"
    contacts ||--o{ deals : "is the customer of"
    conversations |o--o{ deals : "where it started"
    users |o--o{ deals : "owns"
```

New: `pipelines`, `stages`, `deals` and their relations. One-way constraints: one default
pipeline per company (unique partial index, door 1); deals to stages and to contacts
`ON DELETE RESTRICT`; deals to conversations `ON DELETE SET NULL (conversation_id)`; deals to
users (owner) `ON DELETE SET NULL`.

```mermaid
stateDiagram-v2
    [*] --> open : created (board or chat)
    open --> open : moved to another stage / edited
    open --> won : "Ganho"
    open --> lost : "Perdido" (optional reason)
    won --> open : "Reabrir"
    lost --> open : "Reabrir"
    won --> won : stage changed (keeps closed_at)
    lost --> lost : stage changed (keeps closed_at)
    open --> [*] : deleted (admin)
    won --> [*] : deleted (admin)
    lost --> [*] : deleted (admin)
```

## Surface

All routes need a session (401 otherwise) and `x-sb-csrf: 1` on writes (AD-017). An id of a
company, deal, stage, contact or conversation the caller cannot see answers 404; a visible one the
role may not act on answers 403. Bodies are strict: an unknown key answers 400 `invalid_request`.

| Route                          | In                                                                                                                                | Out                                                                                                             | Status                                                                        | Who                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /board`                   | `companyId?`, `status?` (`open` default, `won`, `lost`), `mine?` (`1`), `q?`                                                      | `{company, pipeline: {id, name}, stages: [{id, name, position, count, valueCents, items, hasMore}], canManage}` | 200, 404                                                                      | member of the company (default: the caller's first company by name) |
| `GET /deals`                   | `stageId` or `contactId`, `status?`, `mine?`, `q?`, `page?`                                                                       | `{items, total, page, pageSize}`                                                                                | 200, 400, 404                                                                 | member                                                              |
| `POST /deals`                  | `contactId`, `title`, `conversationId?`, `valueCents?`, `ownerUserId?` (default the caller), `stageId?` (default the first stage) | `{id}`                                                                                                          | 201, 400, 404, 422 `invalid_owner` / `invalid_conversation` / `invalid_stage` | member                                                              |
| `GET /deals/:id`               | -                                                                                                                                 | deal with contact, conversation, stage, owner, status, lost reason, dates, `canDelete`                          | 200, 404                                                                      | member                                                              |
| `PATCH /deals/:id`             | any of `title`, `valueCents` (or null), `ownerUserId` (or null), `stageId`, `status`, `lostReason`                                | `{id}`                                                                                                          | 200, 400, 404, 422                                                            | member                                                              |
| `DELETE /deals/:id`            | -                                                                                                                                 | -                                                                                                               | 204, 403, 404                                                                 | admin of the company or master                                      |
| `GET /deals/:id/activity`      | `before?`                                                                                                                         | `{items}` (audit rows of the deal, newest first, 50)                                                            | 200, 404                                                                      | member                                                              |
| `GET /companies/:id/assignees` | -                                                                                                                                 | `[{id, name}]`                                                                                                  | 200, 404                                                                      | member                                                              |
| `POST /stages`                 | `pipelineId`, `name`                                                                                                              | `{id}`                                                                                                          | 201, 403, 404, 409 `stage_exists`, 422 `limit_reached`                        | admin or master                                                     |
| `PATCH /stages/:id`            | `name?`, `move?` (`left`, `right`)                                                                                                | `{id}`                                                                                                          | 200, 403, 404, 409 `stage_exists`                                             | admin or master                                                     |
| `DELETE /stages/:id`           | -                                                                                                                                 | -                                                                                                               | 204, 403, 404, 409 `stage_not_empty` / `last_stage`                           | admin or master                                                     |

## Landing

| One-way door            | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Alternative rejected                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Funnel schema        | `pipelines (id, agency_id, company_id, name, is_default, created_at)` with unique `(company_id) where is_default`; `stages (id, agency_id, company_id, pipeline_id, name, position, created_at)`, unique `(pipeline_id, lower(name))`; `deal_status` enum `open, won, lost`; `deals (id, agency_id, company_id, pipeline_id, stage_id, contact_id, conversation_id null, title, value_cents bigint null check 0..99999999999, owner_user_id null, status, lost_reason null, closed_at null, created_by null, created_at, updated_at)`; forced RLS and composite tenant FKs in a hand-written migration; the default funnel "Funil de vendas" with stages "Novo", "Qualificação", "Proposta", "Negociação" is inserted on the company's first `GET /board` (`on conflict do nothing`) | a single funnel with no `pipelines` table: phase 2 (several funnels per company) would need a migration of every deal; a backfill at migration time plus a hook in company creation: two code paths for one rule |
| 2. Realtime kind `deal` | `{agencyId, companyId, kind: 'deal', dealId?, contactId?}` on `rt:events` after each commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | reusing kind `contact`: every contact list would refetch on each card move                                                                                                                                       |
| 3. Audit actions        | `deal.create`, `deal.update` (`changes: {field: {from, to}}`), `deal.move` (`from`, `to` stage names), `deal.status` (`from`, `to`, `reason?`), `deal.delete`, `stage.create`, `stage.update`, `stage.delete`; `target_type` `deal` or `stage`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | free-form text: the deal history could not render or filter it                                                                                                                                                   |

- Nothing else in this change is hard to reverse

## Criteria

### S1: everyone in a company opens the funnel and creates and moves a deal (P1)

The board with its default stages, a deal created from it, moved by drag or by its page.

**Acceptance Criteria**

1. WHERE the user can work in at least one company THEN the top bar SHALL show "Vendas" linking to `/sales`; a user with no company sees no link and `/sales` redirects to `/`
2. WHEN a member opens `/sales` for a company whose funnel does not exist yet THEN the system SHALL create one default funnel "Funil de vendas" with the stages "Novo", "Qualificação", "Proposta", "Negociação" in that order, and two concurrent first opens SHALL leave exactly one funnel with four stages
3. WHEN a member opens `/sales` THEN the board SHALL show one column per stage in `position` order, each with its name, the number of deals and the sum of their values in BRL (deals with no value count as 0), and the cards of its deals, newest change first (`updated_at` desc, ties by id)
   - three open deals of R$ 100,00, R$ 0,50 and no value → "3" and "R$ 100,50"
4. WHILE a column holds more than 50 deals under the filters the board SHALL show the first 50 and a "Carregar mais" button that appends the next 50 (`GET /deals?stageId=&page=`)
5. IF a member of company A asks for `/board?companyId=<B>` or any deal or stage of company B (another company of the agency they do not belong to, another agency, or an archived company) THEN the api SHALL answer 404 `not_found`
6. WHEN a user who works in more than one company opens `/sales` THEN the board SHALL show a company selector listing those companies by name, defaulting to the first by name, and switching it SHALL load that company's funnel
7. WHEN a member uses "Novo negócio" on the board, picks a contact of the company (search by name or phone, `GET /contacts?companyId=&q=`), types a title and saves THEN the system SHALL create an open deal in the first stage owned by that member, close the form and show the card at the top of the first column
8. IF `valueCents` is not an integer from 0 to 99 999 999 999 THEN the api SHALL answer 400 `invalid_request`; the web SHALL accept "1.234,56", "1234,56", "1234" and "R$ 1.234,56" as 123456 cents and refuse "12,345" and "-5" before sending
   - 0 → stored 0; 99999999999 → stored; 100000000000 → 400; 12.5 → 400
9. IF a create sets, or a PATCH changes, `ownerUserId` to someone who is not a member of the deal's company nor a master of its agency THEN the api SHALL answer 422 `invalid_owner`; an unchanged owner is never re-validated (break H3)
   - PATCH `{title}` on a deal whose owner left the company → 200, owner kept; PATCH `ownerUserId` = that same former member → 200 (no change); PATCH `ownerUserId` = another former member → 422
10. IF `contactId` is not a contact the caller can see THEN `POST /deals` SHALL answer 404; IF `stageId` is not a stage of the company's funnel THEN it SHALL answer 422 `invalid_stage`
11. IF `conversationId` is not a conversation of the same contact THEN `POST /deals` and `PATCH /deals/:id` SHALL answer 422 `invalid_conversation`
12. IF `title` is empty after trimming, longer than 120 characters or holds control characters THEN the api SHALL answer 400 `invalid_request`; the stored title is trimmed
13. WHEN a member drags a card to another column THEN the system SHALL `PATCH` its `stageId`, show the card at the top of the new column at once, update both columns' counts and totals, and put the card back with the message "Não foi possível mover o negócio." if the api refuses
14. WHEN a member opens a card THEN the system SHALL show the deal page `/sales/<id>` with title, contact (linked to its contact page), conversation (linked to the inbox at that conversation, when set), stage, value, owner, status and dates; changing the stage there (a select of the funnel's stages) SHALL move it, so the board can be used without drag (keyboard, touch)
15. WHEN a deal changes (created, edited, moved, won, lost, reopened, deleted) THEN the api SHALL publish one realtime event kind `deal` with `dealId` and `contactId` after the commit, and every open board, deal page, contact page and side panel of that company SHALL refetch

Criterion 15a follows 15.

15a. WHEN a realtime event of kind `deal` arrives THEN the inbox SHALL not reload its conversation list
16. WHILE the board is loading it SHALL show "Carregando…"; IF loading fails THEN it SHALL show "Não foi possível carregar o funil." with "Tentar de novo"; a column with no deal SHALL show "Nenhum negócio"
17. The board SHALL be usable at 1280 px and 390 px wide: columns keep a fixed width and the board scrolls sideways; the column header stays visible while its cards scroll

### S2: edit, win, lose and reopen a deal, with its history (P1)

**Acceptance Criteria**

18. WHEN a member edits the title, the value (or clears it), or the owner (a select of the company's assignees, plus "Sem responsável") on the deal page and saves THEN the system SHALL store only the changed fields and show them
19. WHEN a member uses "Ganho" on an open deal THEN its status SHALL become `won` with `closed_at` now, and the board's default view (open) SHALL no longer show it
20. WHEN a member uses "Perdido" on an open deal, optionally types a reason (up to 200 characters) and confirms THEN its status SHALL become `lost` with that reason and `closed_at` now

Criterion 20a follows 20.

20a. IF `lostReason` is sent while the resulting status is not `lost`, is empty after trimming, longer than 200 characters or holds control characters THEN the api SHALL answer 400 `invalid_request` and write nothing
21. WHEN a member uses "Reabrir" on a won or lost deal THEN its status SHALL become `open`, `closed_at` and the lost reason SHALL be cleared, and it SHALL stay in its stage

Criterion 21a follows 21.

21a. WHEN a member picks "Ganhos" or "Perdidos" in the board's status filter THEN the board SHALL show the deals of that status in the stages they were in, with the counts and totals of that status

Criterion 21b follows 21a.

21b. IF a PATCH asks a status transition other than open→won, open→lost, won→open or lost→open (won→lost, lost→won, a status equal to the current one) THEN the api SHALL answer 422 `invalid_transition` and write nothing

Criterion 21c follows 21b.

21c. WHEN the stage of a won or lost deal changes (PATCH `stageId`, or a drag in the "Ganhos" or "Perdidos" view) THEN the system SHALL keep its status and `closed_at` and write `deal.move`
22. WHEN a deal is created, edited, moved, or its status changes THEN the system SHALL write one `audit_log` row (`deal.create`, `deal.update`, `deal.move`, `deal.status`) in the same transaction, and the deal page SHALL list them under "Histórico", newest first, as Portuguese sentences ("Ana moveu de Novo para Proposta", "Ana marcou como perdido: preço"), 50 at a time with "Carregar mais" - a PATCH that changes nothing writes no row and publishes nothing

Criterion 22a follows 22.

22a. WHEN a member uses "Meus negócios" on the board THEN it SHALL show only deals owned by the caller; WHEN they type in the search box THEN it SHALL show deals whose title or contact name contains the text ignoring case and accents, or whose contact phone contains it when it has 3 or more digits

### S3: deals inside the chat and on the contact (P1)

**Acceptance Criteria**

23. WHEN a member opens the contact side panel of a conversation THEN it SHALL show a "Negócios" section listing the contact's deals (open first, then newest change) with title, stage, value and status, each linked to its deal page, or "Nenhum negócio" when there is none
24. WHEN a member opens a contact's page THEN it SHALL show the same "Negócios" list
25. WHEN a member uses "Novo negócio" in the side panel THEN the form SHALL come filled with the contact, the conversation, the contact's name (or phone) as title and the member as owner, with a value field and a stage select (default the first stage); saving SHALL create the deal linked to both and list it in the panel without leaving the conversation
26. IF the conversation's contact belongs to a company whose funnel does not exist yet THEN creating a deal from the chat SHALL create the default funnel first (criterion 2)

### S4: the admin shapes the funnel's stages (P2)

**Acceptance Criteria**

27. WHERE the caller is admin of the company or master THEN the board SHALL show "Editar etapas"; an agent SHALL see no stage controls and the stage routes SHALL answer 403 `forbidden` to an agent and write nothing
28. WHEN an admin adds a stage (name 1-40 characters, unique in the funnel ignoring case) THEN it SHALL appear as the last column; renaming or moving it left or right SHALL change the board for everyone at once (realtime kind `deal`)
    - "proposta" when "Proposta" exists → 409 `stage_exists`; the 21st stage → 422 `limit_reached`

Criterion 28a follows 28.

28a. IF two stage writes of one funnel run at once THEN they SHALL run one after the other (funnel row lock), so two deletes of the last two empty stages leave one stage and the second answers 409 `last_stage`, and two adds at 19 stages leave 20 and the second answers 422 `limit_reached`

29. WHEN an admin deletes a stage THEN the system SHALL ask for confirmation and delete it only when it holds no deal; IF it holds any deal (open, won or lost) THEN the api SHALL answer 409 `stage_not_empty` with the count and the board SHALL say "Mova os N negócios desta etapa antes de excluí-la."; IF it is the last stage THEN 409 `last_stage`
30. WHEN a stage is created, renamed, moved or deleted THEN the system SHALL write one `audit_log` row (`stage.create`, `stage.update`, `stage.delete`)
31. WHERE the caller is admin or master THEN the deal page SHALL show "Excluir", which asks for confirmation, deletes the deal, writes `deal.delete` and returns to the board; an agent sees no "Excluir" and `DELETE /deals/:id` answers 403

### Cross-cutting

32. WHEN a deal's owner is removed from the company later THEN the deal SHALL keep showing their name until someone changes the owner; the owner select lists current assignees plus the current owner (marked "(sem acesso)"), so saving another field keeps the owner
33. The `rls-coverage` test SHALL cover `pipelines`, `stages` and `deals`, and a db test SHALL show that a tenant scoped to company A reads no row of company B in each table
34. IF a contact has any deal THEN `DELETE /contacts/:id` SHALL answer 409 `contact_has_deals` and delete nothing; the contact page SHALL not offer "Excluir" for it
35. No deal or stage route or `deals.ts` function SHALL add a job to any queue or change a conversation (test: the queues are empty and the conversation row is unchanged after a deal created from a conversation, moved, won and deleted)
36. Titles, stage names, lost reasons and contact names SHALL be rendered only as text (a title `<img src=x onerror=alert(1)>` shows literally)

## Out of scope

| Excluded                                                                      | Why                                                                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Several funnels per company and funnel settings                               | the vision asks for "negócios em kanban por etapa"; door 1 keeps room for it (phase 2)          |
| Manual order of cards inside a column                                         | newest change first is enough for the MVP; needs a position per deal                            |
| Products, quantities, orders, payments, catalogue                             | vision: "Ficam de fora do MVP: catálogo, pedidos e pagamentos"                                  |
| Dashboard ("negócios ganhos no mês")                                          | vision item "Painel básico" is its own feature                                                  |
| Currency other than BRL                                                       | the agencies are Brazilian; `value_cents` is currency-free, so a currency column can come later |
| Deal custom fields, tags on deals, expected close date, probability per stage | not in the vision's MVP                                                                         |
| A history line inside the conversation when a deal is created or moved        | keeps the chat for messages; the deal page has the history                                      |
| Bot creating deals                                                            | the bot feature (vision "ferramentas ... criar um negócio") will call `deals.ts`                |
| CSV import or export of deals                                                 | not in the vision's MVP                                                                         |
| LGPD erasure of a contact's deals                                             | the LGPD backlog item gains deals                                                               |

## Assumptions

| Assumption                                  | Chosen default                                                                                                                     | Rationale                                              | Confirmed? |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------- |
| Q1 how many funnels                         | one default funnel per company, created on first use with "Novo", "Qualificação", "Proposta", "Negociação"                         | vision "kanban por etapa"; door 1 allows more later    | y          |
| Q2 who shapes stages                        | company admins and masters; agents only use the stages                                                                             | 08-crm: admins define tags and fields (`canManageCrm`) | y          |
| Q3 who edits deals                          | every member of the company creates, edits, moves, wins, loses and reopens any deal of the company; only admins and masters delete | vision "Atendente: ... editar contatos e negócios"     | y          |
| Q4 won and lost                             | a status beside the stage; the board shows open deals by default with a status filter; a lost reason is optional free text         | vision "status (aberto, ganho, perdido)"               | y          |
| Q5 value                                    | optional, BRL, integer cents, 0 to R$ 999.999.999,99                                                                               | vision "valor em centavos"                             | y          |
| Q6 owner                                    | defaults to the creator; any assignee of the company or "Sem responsável"                                                          | vision "responsável"; same list as inbox transfer      | y          |
| Q7 required links                           | contact required; conversation optional, filled when created from the chat; several deals per contact allowed                      | vision "vínculo com o contato e a conversa"            | y          |
| Q8 order inside a column                    | newest change first, 50 per page with "Carregar mais"                                                                              | no manual order in the MVP                             | y          |
| Q9 deleting a stage or a contact with deals | refused until the deals are moved; contact deletion refused while it has deals                                                     | never lose a deal                                      | y          |
| Q10 history                                 | audit rows shown on the deal page; nothing posted in the conversation                                                              | AD-025; keeps the chat for messages                    | y          |
| Q11 what must never happen                  | the `## Must never` table above                                                                                                    | recommendation                                         | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 how many funnels: "Aceito. Cada empresa tem um funil padrão, criado no primeiro uso com as etapas \"Novo\", \"Qualificação\", \"Proposta\" e \"Negociação\". A visão pede \"kanban por etapa\", e a tabela `pipelines` deixa espaço para vários funis na fase 2 sem migração." - criteria 2, 26 / door 1
- Q2 who shapes stages: "Aceito. Só admins da empresa e masters criam, renomeiam, reordenam e excluem etapas. Atendentes apenas usam as etapas, como já acontece com etiquetas e campos no 08-crm." - criteria 27-30
- Q3 who edits deals: "Aceito. Todo membro da empresa cria, edita, move, ganha, perde e reabre qualquer negócio dela (\"Atendente: ... editar contatos e negócios\"). Excluir fica só para admin e master, porque apaga histórico comercial." - criteria 7, 13, 18-21, 31
- Q4 won and lost: "Aceito. Ganho e perdido são um status ao lado da etapa, não etapas. O quadro mostra os abertos por padrão e tem filtro de status. O motivo da perda é opcional. É exatamente o \"status (aberto, ganho, perdido)\" da visão." - criteria 19-21c
- Q5 value: "Aceito. O valor é opcional, em BRL, em centavos inteiros, de 0 a R$ 999.999.999,99. A visão diz \"valor em centavos\" e o mercado é brasileiro." - criteria 3, 8, 18
- Q6 owner: "Aceito. O responsável é, por padrão, quem cria o negócio. Pode ser qualquer pessoa que atende a empresa ou \"Sem responsável\", com a mesma lista da transferência do inbox." - criteria 7, 9, 18, 32
- Q7 required links: "Aceito. O contato é obrigatório. A conversa é opcional e vem preenchida quando o negócio nasce no chat. Um contato pode ter vários negócios." - criteria 10, 11, 23, 25
- Q8 order inside a column: "Aceito. Dentro da coluna, os negócios aparecem da alteração mais recente para a mais antiga, 50 por vez, com \"Carregar mais\". Ordem manual dos cartões fica fora do MVP." - criteria 3, 4 / Out of scope
- Q9 deleting a stage or contact with deals: "Aceito. Uma etapa com negócios não pode ser excluída. Um contato com negócios também não. A regra é nunca perder um negócio, e o apagamento LGPD entra no item do backlog." - criteria 29, 34 / STATE.md backlog
- Q10 history: "Aceito. O histórico do negócio sai do `audit_log` e aparece na página do negócio. Nada é postado na conversa: o chat fica só para mensagens (AD-025)." - criteria 22, 35
- Q11 what must never happen: "Confirmo a tabela Must never e acrescento dois itens: Um negócio nunca muda de status por um caminho fora do diagrama de estados. Um motivo de perda nunca fica gravado em negócio que não está perdido." - Must never rows, criteria 20a, 21b
- Approval: "APROVO, com 3 condições." - criteria 20a, 21b, 21c

## Differences from the source

None - no capture binds; the screens follow the Glass UI already on `main` (`8bd2773`).

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding - "Funil de vendas", data model row `pipelines, stages, deals`, roles
- Coordinator's request (2026-12-20) - binding - "Sales MVP funnel (deals in a kanban by stage, with value, owner, status open/won/lost; each deal linked to contact and conversation; create a deal from inside the chat)"
- Glass UI redesign on `main` (`8bd2773`, Renato) - non-binding for layout - the look the new screens follow
