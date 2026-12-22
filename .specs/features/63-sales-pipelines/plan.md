# Several sales funnels and richer deals

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions" - 1 carried by criterion 7, 2 by 4, 3 by 4a, 4 by 18, 5 by 9, 6 by 8, 7 by 9 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 0, high: 6, medium: 6, all fixed - H1 a bot deal lost when its funnel goes while it waits: one resolver in a loop that checks the lock (11, 15); H2 a deferred AI deal dropped after a rename: the funnel's id is kept (18a); H3 an old worker refuses a whole flow with the new key: two merges, readers first (Delivery); H4 which funnel an old step means: precedence written down (15, 16); H5 the AI moves the wrong deal of two with one title: refused, with a way to name it (18); H6 the AI undoes a colleague's move: the deal is read again under its lock (18b); M1 `stage_gone` against `invalid_stage` (Surface); M2 a funnel created before the default one (2); M3 a deal field deleted during a save (14); M4 gone funnel, late answers and the chat link (5, 5a); M5 whose day it is (9); M6 texts (13, side effects)

**Settled mid-build:** the panel's admin actions of Sales became a menu on a phone (guideline 10); creating a deal in another funnel than the one on screen opens that funnel; the flow editor of the first merge already lists the stages of every funnel, so a picked one always has its name - reversible, no criterion changes
**Side effects check:** audit sentences, tenant isolation, access, error texts, realtime, migration, screens, copy, contact data (`deals.custom_fields`, for `lgpd`), docs, decisions (AD-082) - gaps found and fixed: the audit test reads only literal actions, so `deal_field.*` got its own cases
**Delivery 2 review:** fresh sub-agent, no critical finding, 1 medium, 3 low, all fixed: [review.md](review.md)
**Docs check:** STATE AD-082, decisions, architecture data model, user guide, AGENTS of packages/db, packages/bot-engine and e2e - none left
**Review:** fresh sub-agent, no critical finding, 1 high, 5 medium, 4 low: [review.md](review.md)
**Fix pass:** all ten fixed. A deferred AI write keeps the deal's id, funnel and the stage it was seen in

## Problem

A company sells in more than one way (new sales, renewals, after-sales), but the panel has one
funnel, so different processes share the same stages. A new deal cannot be given to a colleague, has no
date it should close and holds only a title and a value. And when somebody deletes a stage at the moment
a colleague moves a deal into it, the api answers 500. Evidence: backlog item `vendasv2`, approved by
Renato (2026-12-21); review notes of `09-sales`.

When this ships, an admin creates funnels and picks the default one; everybody switches funnel on the
board, creates a deal in any of them (also from the chat) with an owner and an expected close date, moves
a deal between funnels and fills the company's own deal fields; bots and the AI choose the funnel.

## Must never

| Must never                                                                  | Mechanism                                                                                                                                            | Criterion |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Changing funnel changes the deal                                            | only the funnel and the stage are written; status, owner, value, date and fields stay                                                                | 6         |
| The AI moves a deal it could not identify                                   | two open deals that answer to the name: nothing is written, and each is listed with a name that is accepted next                                     | 18        |
| Making another funnel the default moves deals                               | only `is_default` changes; the confirmation says that bots with no funnel chosen follow the new one                                                  | 3         |
| A company with one funnel notices a change in its board, bots or AI         | an absent funnel means the default one; the funnel controls, names and the AI's funnel argument appear only with two or more                         | 1, 16, 18 |
| A deal disappears with its funnel or stage                                  | a funnel or stage with any deal (open, won or lost) is never deleted; the count is read under the stage's lock, and the foreign key stays `RESTRICT` | 4, 10     |
| A company is left without a funnel to receive deals                         | the default funnel cannot be deleted; there is always exactly one                                                                                    | 3, 4      |
| A deal points at a stage of one funnel and the row of another               | the funnel is always taken from the stage, in the same write; the composite foreign key refuses anything else                                        | 6         |
| A bot stops creating deals because somebody removed a funnel                | the deal goes to the default funnel's first stage, with a note in the history                                                                        | 15        |
| A deal field shows up in contacts, imports, flows or the AI's contact tools | deal fields live in their own table, not in `custom_fields`                                                                                          | 12        |
| A colleague's value is overwritten                                          | only changed values are sent, merged under the deal's lock                                                                                           | 13        |

## External behavior

None relied on.

## Shape

1. `pipelines` (exists) gets an order. `listPipelines`, `createPipeline`, `updatePipeline`,
   `deletePipeline` (new, `packages/db/src/pipelines.ts`) under one advisory lock per company
2. `getBoard` (exists) takes a funnel and also returns the company's funnels with their counts
3. `createDeal` / `updateDeal` (exist): a stage of any funnel of the company; the funnel follows it
4. `lockStage` (exists) says whether the stage is still there; `deleteStage` takes it before counting
5. `deal_fields` (new table) with the same rules as `custom_fields`: the functions of `contacts.ts`
   take which of the two they work on; values go through `parseFieldValue` (exists)
6. `pickPlace` (new, bot-engine): the one rule for where a bot's deal lands - the picked stage, wherever it is, else the named funnel, else the current default. The flow step and `criar_negocio` / `mover_negocio` name a funnel; `insertBotDeal` (exists), the test chat, the AI fill and the editor use it

```mermaid
flowchart LR
    P[Panel: board, chat, deal page] -->|2, 3| A[api sales-routes]
    P -->|1, 5| A
    A --> D[(pipelines, stages, deals, deal_fields)]
    F[Flow step] --> B[insertBotDeal]
    I[AI tools] --> B
    B -->|6, 4| D
```

**Changes underneath**

| Front       | What changes                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a deal can change funnel; the default funnel can change                                                                          |
| stored data | `pipelines.position`, `deals.expected_close_on`, `deals.custom_fields`, table `deal_fields`                                      |
| readers     | every reader that assumed the default funnel: stage list of the flow editor, builder catalog, test chat, AI deal tools           |
| shared code | `lockStage` (callers: createDeal, updateDeal, insertBotDeal, AI move), the custom field functions, `FieldsEditor`, `FieldsAdmin` |

## Surface

| Route                                  | In                                                        | Out                                                                                                                       | Status                                                                        | Who                   |
| -------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------- |
| `GET /companies/:id/pipelines`         |                                                           | `{pipelines: [{id, name, isDefault, stages: [{id, name}]}], canManage}`                                                   | 200, 404                                                                      | member                |
| `GET /pipelines/:id/usage`             |                                                           | `{deals: {open, won, lost}, flows: [name]}`                                                                               | 200, 403, 404                                                                 | company admin, master |
| `POST /pipelines`                      | `companyId`, `name`                                       | `{id}`                                                                                                                    | 201, 400, 403, 404, 409 `pipeline_exists`, 422 `limit_reached`                | company admin, master |
| `PATCH /pipelines/:id`                 | `name`, `after`, `isDefault: true`                        | `{id}`                                                                                                                    | 200, 400, 403, 404, 409 `pipeline_exists`, `order_changed`                    | company admin, master |
| `DELETE /pipelines/:id`                |                                                           |                                                                                                                           | 204, 403, 404, 409 `pipeline_not_empty {open, won, lost}`, `default_pipeline` | company admin, master |
| `GET /board`                           | adds `pipelineId`                                         | adds `pipelines: [{id, name, isDefault, count}]`                                                                          | 200, 404 `pipeline_not_found`                                                 | member                |
| `POST /deals`                          | adds `pipelineId`, `expectedCloseOn`                      | `{id}`                                                                                                                    | adds 409 `stage_gone`, 422 `invalid_pipeline`                                 | member                |
| `PATCH /deals/:id`                     | adds `expectedCloseOn`, `fields`; `stageId` of any funnel | `{id}`                                                                                                                    | adds 409 `stage_gone`, 422 `invalid_field {key}`                              | member                |
| `GET /deals`, `GET /deals/:id`         |                                                           | items add `pipeline {id, name, isDefault}`, `expectedCloseOn`, `late`; the page adds `pipelines`, `fields`, `definitions` | as today                                                                      | member                |
| `GET /deal-fields`                     | `companyId`                                               | the fields, with how many deals hold each                                                                                 | 200, 401                                                                      | member                |
| `POST`, `PATCH`, `DELETE /deal-fields` | as `/custom-fields`                                       | as `/custom-fields`                                                                                                       | as `/custom-fields`                                                           | company admin, master |

A stage the caller cannot see when it is read answers 422 `invalid_stage`; one that was there and is gone once
its lock is held answers 409 `stage_gone`. A `pipelineId` that is not the company's, or not the funnel of the
`stageId` sent with it, answers 422 `invalid_pipeline`. The screens reload the stages on all of them.

**Delivery:** two merges. The first has everything that reads a funnel in a flow step (schema, runs, test chat) and all
of S1 to S3 and the AI tools; the second, once the first is live, has what writes it: the editor's funnel control and the
bot builder. An old worker refuses a whole flow that has a key it does not know.

## Landing

| One-way door                 | Literal shape                                                                                                                                      | Alternative rejected                                                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. order and name of funnels | `pipelines.position integer not null default 0`; unique index on `(company_id, lower(name))`                                                       | order by creation: an admin cannot put the main funnel first                                                                                                                 |
| 2. deal columns              | `deals.expected_close_on date null`; `deals.custom_fields jsonb not null default '{}'`, keyed by `deal_fields.key`                                 | a timestamp: a day has no time zone, and would move by one for some people                                                                                                   |
| 3. definitions               | table `deal_fields`, same columns as `custom_fields`, unique `(company_id, key)`, forced RLS                                                       | a column on `custom_fields`: fifteen readers (import, export, flows, AI, merge) would each need the filter, and the release still serving would show deal fields in contacts |
| 4. flow step                 | optional `pipelineId` (uuid) in the `deal` step; absent = the company's default funnel; flow JSON stays version 2                                  | storing the default funnel's id in old flows: rewrites live flows for nothing                                                                                                |
| 5. AI tools                  | optional argument `funil` (funnel) in `criar_negocio` and `mover_negocio`, offered only when the company has two or more funnels, with their names | always offering it: changes the prompt of every agent                                                                                                                        |

## Criteria

### S1: Several funnels (P1)

**Acceptance Criteria**

1. WHERE a company has one funnel THEN the board, the deal forms, the chat, the flow step and the AI's tools SHALL show and do what they do today, plus the new owner, date and fields.
2. WHEN an admin creates a funnel THEN it SHALL come last, with the four default stages. At most 10 per company, else 422 `limit_reached`; names of 1 to 40 characters, unique in the company ignoring case, else 409 `pipeline_exists`. The default funnel is created first when there is none yet.
3. WHEN an admin renames, reorders or makes a funnel the default THEN the change SHALL be audited (`pipeline.update`) and other people's boards SHALL refresh; exactly one funnel is the default at any moment, also with two changes at once. Making one the default asks first and says that deals stay where they are and that bots with no funnel chosen start using it.
4. WHEN an admin deletes a funnel THEN it SHALL go with its stages only if it has no deal of any status, else 409 `pipeline_not_empty` with how many are open, won and lost, and the screen says so; the default funnel answers 409 `default_pipeline`. A deal created there at the same time either blocks the deletion or gets 409 `stage_gone`.
   4a. Before a funnel is deleted the confirmation SHALL name the flows whose deal step uses it or one of its stages.
5. The board SHALL show a funnel selector when there are two or more, each with how many deals match the current filters; the choice is remembered per person and company in the browser, a link may name it (`?pipeline=`), and when the api answers `pipeline_not_found` the screen forgets it and opens the default. An answer to an older request never replaces a newer one.
   5a. "See all in the funnel" of a contact SHALL open the funnel of the contact's first listed deal.
6. WHEN a deal gets a stage of another funnel of its company THEN it SHALL move there, on top of the stage, whatever its status, and its history SHALL name both funnels. A stage of another company answers 422 `invalid_stage`.
7. In the chat, the contact and the deal page, a deal SHALL show its funnel when the company has two or more, the default included, and its stage selector SHALL list the stages of every funnel, grouped by funnel when there are two or more.

### S2: Deal form, date and the race (P1)

**Acceptance Criteria**

8. The new deal form SHALL ask for the funnel (when there are two or more, starting with the one on screen, else the default), stage, owner (starting with the person) and expected close date; choosing a funnel lists its stages and keeps everything typed, as does an error.
9. WHERE a deal has an expected close date THEN the board card, the lists and the deal page SHALL show it; an open deal whose date has passed SHALL be marked as late, in words and not by colour only. The day is the company's, by its time zone, decided by the api. The date is optional, a real day, can be cleared, and its changes are in the history.
   - `2027-02-28` -> accepted; `2027-02-30` -> 400; today -> not late; yesterday -> late; yesterday on a won deal -> not late; Sao Paulo at 23:30 and 00:30 with the server in UTC -> the local day
10. IF a stage is deleted while a deal is being created in it or moved to it THEN one of the two SHALL win: the deal is saved and the deletion answers 409 `stage_not_empty`, or the stage goes and the deal answers 409 `stage_gone`; never 500. The screen says it and reloads the stages.
11. A bot's deal in the same race SHALL land in the funnel's first remaining stage, as today, or in the default funnel's first stage if the funnel went.

### S3: Deal fields (P1)

**Acceptance Criteria**

12. WHEN an admin opens the deal fields from Sales THEN they SHALL create, edit, order and delete fields with the nine types and rules of contact fields (50 per company, key and type fixed); the two sets are independent, also with the same key.
13. The deal page SHALL show the fields and edit them like a contact's; a value that does not fit answers 422 `invalid_field`; only what changed is sent, and each change is one line in the deal's history with the field's label, never mixed with the built-in ones, also for a key like `title`.
14. WHEN a deal field is deleted THEN its values SHALL leave every deal, after a confirmation that says how many; a save at the same moment neither leaves a value behind nor deadlocks.

### S4: Bots and AI (P1)

**Acceptance Criteria**

15. The flow's deal step SHALL offer the funnel when there are two or more; the stage (picked, written or by the AI) is of that funnel. IF the funnel or stage is gone at run time THEN the deal SHALL still be created, in the default funnel or in the first stage, with a note in the history. Saving a flow with a funnel or stage that does not exist, or a stage of another funnel than the one named, SHALL be refused as today for stages.
16. Flows saved before SHALL be read unchanged. A picked stage SHALL be found in whichever funnel it is, by the run, the test chat and the editor, also after another funnel becomes the default; a step without a picked stage or funnel follows the current default.
17. The "same open title" rule of bot deals SHALL count inside the target funnel, and the titles shown to the AI that fills a step are of that funnel. The limit of 3 deals per run stays.
18. WHERE the company has two or more funnels THEN `criar_negocio` and `mover_negocio` SHALL accept a funnel by name, with the names in the tool; without it, creation uses the default funnel and a move stays in the deal's funnel. An unknown funnel or stage is answered with the names that exist, and nothing is written. `ler_contato` names the funnel of each open deal. In a move the funnel is the destination. IF several open deals answer to the title THEN nothing SHALL be written and the answer lists each as "title (funnel, stage)", a form accepted as the name.
    18a. WHERE the write is deferred until the messages leave (AD-072) THEN the funnel's id SHALL be kept: renamed meanwhile, the write still goes there; deleted, a new deal goes to the default and a move is not applied, with the note the attendant gets today.
    18b. IF the deal changed stage or status, or the stage was deleted, while the AI's move waited THEN nothing SHALL be written and the answer says where the deal is.
19. The bot builder SHALL see every funnel with its stages, and propose and explain a step with a funnel; the test chat SHALL say in which funnel the deal would land.

## Out of scope

| Excluded                                                | Why                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------ |
| manual order of the cards                               | shipped in `48-screen-layout` (AD-064)                       |
| who may see each funnel                                 | not in the item; every member sees the company's sales today |
| required fields, fields per funnel, fields on the card  | not in the item                                              |
| owner, date and deal fields filled by bots and the AI   | not in the item; idea for the backlog                        |
| reminders of late deals, reports per funnel             | not in the item                                              |
| copying a funnel, moving every deal of a funnel at once | not in the item                                              |

## Side effects

| Item              | Applies? | Where                                                                                                               |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| Audit sentence    | yes      | `pipeline.create`, `pipeline.update`, `pipeline.delete`, `deal_field.*`; `deal.create` and `deal.move` name funnels |
| Tenant isolation  | yes      | 12: `deal_fields` RLS, tenant foreign key                                                                           |
| Access            | yes      | Surface: 403 for members, 404 for other companies                                                                   |
| Error texts       | yes      | `pipeline_exists`, `pipeline_not_empty`, `default_pipeline`, `stage_gone`, `invalid_field`, `limit_reached`         |
| Realtime          | yes      | existing kind `deal` without ids for funnels and fields                                                             |
| Migration         | yes      | additive; the unique name index is safe, since every company has at most one funnel today                           |
| Screen or control | yes      | all slices, both sizes, e2e                                                                                         |
| Copy              | yes      | Portuguese; the words the panel already uses                                                                        |
| Contact data      | yes      | `deals.custom_fields`: backlog `lgpd`                                                                               |
| Decisions         | yes      | one AD                                                                                                              |

## Assumptions

None left open.

**Open questions:** none

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 Who creates and changes funnels: company admins and masters, as with stages? - "yes; members only use funnels"
- Q2 Limit of 10 funnels per company, starting with the four default stages? - "yes, 10 with the four default stages"
- Q3 A funnel with closed deals (won, lost) cannot be deleted either. Right? - "right, never one with closed deals; say the counts"
- Q4 The new-deal form asks owner and date, and the custom fields are filled on the deal page. Enough, or also in the form? - "enough; fields stay on the deal page, keeping creation from the chat quick"
- Q5 A deal can move to another funnel, by any member, in any status? - "yes, any member, any status"
- Q6 The funnel name appears beside the stage only when it is not the default funnel. Right? - "no: always when there are two or more, because new funnels start with equal stage names"
- Q7 "Same open title" of bots counts per funnel, so a sale and its after-sale may share a title? - "yes, given the rule on unique identification"
- Q8 What must never happen besides the table above? - "never change status or lose data when changing funnel; never move a deal the AI could not identify; the default never moves deals"

## Differences from the source

None

## Sources

- backlog item `vendasv2` with its Ingest note (2026-12-21) - binding - scope
- `.specs/STATE.md` AD-029, AD-038, AD-064, AD-073, AD-080 - binding
