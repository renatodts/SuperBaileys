# Bots and AI fill the owner, the close date and the deal fields

## Problem

A deal created by a flow or by the AI has a title, a value and a stage, and nothing else: nobody owns it, it has no expected close date
and the company's own deal fields are empty, although the customer often said all of it in the conversation. A person opens each deal and
types it again. Evidence: left out of 63-sales-pipelines, queued by Renato (backlog item `negocio-ia-campos`, 2026-12-22).

When this ships, an admin says in the Deal block who owns the deal, when it should close and what goes in each deal field, written, taken
from the flow's variables and received data, or found by the AI; and picks, on each AI agent, which of these data its deal tools may fill.

## Must never

| Must never                                                              | Mechanism                                                                                                                                                                  | Criterion |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A deal is lost, or the customer gets no answer, because of a bad datum  | in the step each datum is read apart: what does not fit is left out with a note in the history, and the deal and the flow go on                                            | 4         |
| A deal goes to someone outside the company                              | the owner is read from `listCompanyAssignees` of the run's company, at the save of the flow and again when the deal is written                                             | 3, 5      |
| The AI takes a deal from a colleague                                    | `mover_negocio` refuses an owner on a deal that has another one; nothing is written                                                                                        | 11        |
| The AI writes over what a person wrote without having read it           | a filled date or field changes only when it still is what the AI read in this turn, compared under the deal's lock; else the tool answers what is there                    | 11, 13    |
| A deal's data reach the web search provider                             | the values of the contact's open deals join `privacyOf`'s list, which `buscar_na_web` refuses                                                                              | 12        |
| People's e-mails reach the model or another attendant                   | the match by e-mail is a query of `readDealData` alone; `listCompanyAssignees` keeps giving names                                                                          | 4, 6      |
| An agent of today starts to write, or to read, more than it did         | nothing is picked by default: with no pick, the two tools and `ler_contato` are byte for byte the same                                                                     | 8         |
| The purchase link of a sale reaches the model through a deal field      | `hideSaleLinks` on every deal value `ler_contato` answers; the run's actions and the history name fields, never their values                                               | 12        |
| A value of a deleted field stays in a deal, or a save deadlocks with it | every path that writes fields holds the company's lock of deal fields, tried for up to a second and never waited for in line; without it the fields stay out with the note | 14        |
| An old worker refuses a whole flow                                      | the api refuses to save a step with the new keys until the worker running says it reads them                                                                               | 17        |

## External behavior

None - no third party is touched; the model is called as today.

## Shape

Reuses the effect `createDeal`, `insertBotDeal`, the AI fill and `mover_negocio`; field values go through `parseFieldValue`, owners through
`listCompanyAssignees`, days through `checkDay`'s rule. Rules run in `packages/bot-engine` (pure) and `packages/db`.

1. `packages/bot-engine/src/flow.ts` (exists): the `deal` step takes `owner`, `closeOn`, `fields` (door 1)
2. `deal.ts` (exists): the effect carries what was written, unread; the fill's tool gets one argument for each datum left to the AI
3. `packages/db/src/bot-deal-data.ts` (new): `readDealData`, the one reading of owner, day and fields against the company, for the step, the
   test chat and the AI tools. It says what fits and what was left out
4. `bot-deal.ts` (exists): `insertBotDeal` stores it; history event and actions name it
5. `tools.ts`, `ai-tools.ts`, `ai-crm.ts` (exist): the agent's picks (door 2) become arguments of the two deal tools
6. web: the Deal block's panel, the agent's page, the test chat, the history line; the bot builder's catalog, proposal and preview

```mermaid
flowchart LR
    F[Deal block] -->|1, 2| E[createDeal effect]
    M[AI fill] -->|2| E
    E --> R[readDealData]
    T[criar_negocio, mover_negocio] -->|5| R
    R -->|3| B[insertBotDeal / data of an open deal]
    B -->|4| D[(deals)]
```

**Changes underneath**

| Front       | What changes                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| domain      | a bot's deal may have an owner (AD-073 said none)                                                                                                      |
| stored data | flow JSON and `ai_agents.crm`, both additive; no migration                                                                                             |
| readers     | history line, test chat, deal history, `ler_contato`                                                                                                   |
| shared code | `insertBotDeal` (step, AI tool), `dealToolSpec`, `toolArgs`, `livePicks`, `checkAgentTools`, `lockForWrites`, `deleteField`, builder catalog and draft |

## Surface

| Route                    | In                                                       | Out                                                              | Status                                                                        | Who           |
| ------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------- |
| `POST`, `PATCH` of flows | the `deal` step's new keys                               |                                                                  | 422 `invalid_flow` with `missing_owner`, `missing_field`, `invalid_deal_step` | company admin |
| `PATCH /ai-agents/:id`   | `crm.dealFields?: string[]`; absent keeps what is stored | `crm.dealFields`                                                 | 400 `invalid_crm`                                                             | company admin |
| `POST` simulate routes   |                                                          | `deals[]` adds `owner?`, `closeOn?`, `fields?: [{label, value}]` | as today                                                                      | company admin |

## Landing

| One-way door      | Literal shape                                                                                                                                           | Alternative rejected                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1. Step           | `owner?: {from:'user', id} \| Fill`, `closeOn?: {from:'days', days} \| Fill`, `fields?: {key, fill: Fill}[]`, `Fill` as in AD-073; flow version stays 2 | a version 3: every reader would branch, and nothing written before changes |
| 2. Agent's picks  | `ai_agents.crm.dealFields: string[]`: `$owner`, `$closeOn` or a key of `deal_fields` (a key never starts with `$`)                                      | a new column: a migration for what `crm` already holds                     |
| 3. Tool arguments | `responsavel`, `previsao`, `campo_<key>` in `criar_negocio`, `mover_negocio` and the fill's tool                                                        | a nested object: `toolArgs` and the pending turn hold texts                |

## Delivery

One merge. AD-082 (8) asks for writers in a later release because the new api runs for some minutes beside the old worker, which would refuse the whole flow.
Here the worker announces in Redis, for 90 seconds and again every 30, the step keys it reads; the api checks it before it saves a flow that has them (criterion 17).

## Criteria

### S1: the step (P1)

1. The Deal block SHALL offer owner (nobody, a person of the company, text or variable, AI), expected close date (none, in N days, text or variable, AI)
   and, for each deal field of the company added to the block, text or variable, or AI with an optional hint. A field is added once; the inputs of a datum
   show only after a choice, and "Add field" only when the company has deal fields. A field with options offers them in a list.
2. Flows saved before SHALL be read and run unchanged. A step without the new keys creates a deal with no owner, date or field.
3. A save SHALL refuse a person who is not of the company (`missing_owner`), a field that is not one of its deal fields (`missing_field`), a repeated field, days
   outside 0 to 3650, a text over 500 or a hint over 200 characters (`invalid_deal_step`), and an AI datum without an agent (`missing_agent`).
4. WHEN the deal is created THEN each datum SHALL be read apart, and one that does not fit SHALL be left out, with a note in the history that
   names it; a blank one is left out with no note.
   - owner by text: name or e-mail of one person, ignoring case and accents; two people with the name -> left out; the deal's owner never changes the conversation's
   - day: `2027-01-31` or `31/01/2027`; `2027-02-30` -> left out; a day before today -> left out; today -> kept. Today and "in N days" are of the company's time zone, counted when the deal is created
   - field: the rules of its type; a day also as `31/01/2027`. What the AI gives keeps its form: `12345` in a text stays `12345`, `true` is a yes, a list is its choices
5. IF the person left the company, or the field was deleted, after the flow was saved THEN the deal SHALL be created without it, with the note.
6. WHERE a datum is left to the AI THEN the fill's tool SHALL have it as an argument with its hint, what the field accepts, the names of the people for the owner and today's date for a day;
   what it does not find stays out.
7. The history line SHALL say the owner, the date and the names of the fields filled; the test chat SHALL say them with the values, and create nothing.

### S2: the AI's tools (P1)

8. The agent's page SHALL have, while a deal tool is on, "Deal data": owner, expected close date and the company's deal fields; none picked at first. With none
   picked the tools do what they do today.
9. A pick that is not of the company answers 400 `invalid_crm`; one deleted since leaves by itself, and a deleted field leaves every agent. A panel that does not send the picks keeps them.
10. WHERE data are picked THEN `criar_negocio` and `mover_negocio` SHALL accept them, and only them. A person who does not exist, a day that is not one or has passed, and a value
    that does not fit SHALL answer an error that names the datum, says what is accepted and that the call may be repeated without it, and nothing is written.
11. `mover_negocio` SHALL fill the data of the open deal, with or without a stage. An owner is given only to a deal that has none; on one that has another, the answer says so and nothing is written.
    A date or a field already filled is replaced only if the AI read its present value in this turn; else the answer gives the value, and the call repeated replaces it.
    Each change is in the deal's history as a person's is.
12. `ler_contato` SHALL show the picked data of each open deal, with a purchase link hidden; the web search SHALL refuse a query with one of these values.
13. WHERE the write waits for the messages (AD-072) THEN the person's id is kept; IF a person changed one of these data of the deal meanwhile THEN nothing is written; IF the person or
    the field is gone by then THEN the rest is written. In both cases the internal note of today says what was not.
14. A deal field deleted at the same moment SHALL leave no value behind, on every path.
15. Boards, contacts and chats open SHALL refresh after an AI tool creates, moves or fills a deal.

### S3: the bot builder (P1)

16. The builder SHALL see the company's people and deal fields, propose the block and the agent's picks with them, refuse what does not exist, and show each in the preview. It gets names, never e-mails.

### S4: the deploy (P1)

17. WHILE the worker running does not announce that it reads the new keys, or Redis does not answer, THE api SHALL answer 503 `updating` to every save of a flow that has them (create, edit, copy, the builder's apply and its undo), and the panel keeps the edits and says to try again in a minute. A clean stop of the worker removes the announcement. A flow
    without them saves as always.

## Out of scope

| Excluded                                               | Why                                                   |
| ------------------------------------------------------ | ----------------------------------------------------- |
| choosing funnel or stage                               | exists (AD-082)                                       |
| a block that changes an existing deal                  | not in the item                                       |
| round-robin of owners, products of the store on a deal | not in the item                                       |
| the deal page                                          | another thread is rebuilding it                       |
| emptying a datum by a bot or the AI                    | the contact's fields are never emptied by them either |

## Side effects

| Item              | Applies? | Where                                                                                  |
| ----------------- | -------- | -------------------------------------------------------------------------------------- |
| Audit sentence    | existing | `deal.create` with `fields`, `deal.update`                                             |
| Tenant isolation  | yes      | 3, 5, 9: another company's person and field                                            |
| Access            | existing | the editor and the agent's page are for admins                                         |
| Error texts       | yes      | `missing_owner`; `missing_field` exists                                                |
| Realtime          | yes      | 15                                                                                     |
| Migration         | no       | additive JSON                                                                          |
| Screen or control | yes      | 1, 7, 8 at both sizes                                                                  |
| Copy              | yes      | both catalogs; what the model reads is Portuguese                                      |
| Contact data      | yes      | `deals.custom_fields` already in the `lgpd` item; the event holds names of fields only |
| Logs              | no       | nothing new is logged                                                                  |
| Decisions         | yes      | one AD                                                                                 |

## Assumptions

None left open.

**Open questions:** none.

## Answers

Approved by proxy under Renato's standing authorization of 2026-12-20, by a fresh product-owner agent on 2026-12-22, with conditions, all written above. A second one approved the single merge and criterion 17
the same day, asking that every path that stores a flow is covered, that no answer from Redis counts as no announcement, that a clean stop removes it, that the AD tells how to undo this version, and that a call
with one datum read and another not is refused whole.

- Q1 "in N days" besides text or variable: yes, flows run for months; a fixed day can still be typed as text.
- Q2 a day that has passed: left out by the step, refused to the AI.
- Q3 the AI gives an owner only to a deal without one.
- Q4 `mover_negocio` fills data without moving: yes.
- Q5 the AI may change a date or a field, with from and to in the history; after the break round, only one it has read.
- Q6 names of people go to the AI only where the owner is left to it, picked, or in the builder; never e-mails.
- Q7 never: the deal's owner changing who owns the conversation; one company's people or fields in another's prompt, error or preview.
- Conditions: the error lets the AI repeat without the datum (10); lean block and lists for options (1); the agent's section is "Deal data", with no paragraph (8); a dropped write is in the note (13).

**Break the plan:** 2026-12-22, a fresh agent. Two critical, four high, all taken: the deploy window (17), blind overwriting (11, 13), choices lost in a multiselect (11), deal data in the web search (12), values bent by the fill's reader (4), e-mail
matching with no source (4).

## Sources

- backlog item `negocio-ia-campos` with its Ingest note (2026-12-22) - binding - scope
- `.specs/STATE.md` AD-029, AD-038, AD-072, AD-073, AD-082, AD-089, AD-104 - binding

**Review:** sent at 667c326, back with three findings.

**Fix pass:** done - the run's actions name the data and never a person or a date; data alone follow a deal moved to another funnel; the search refuses the owner and the date too. Also a worker's stop never waits for Redis, and the line under "Deal data" says "the deal's value".

**Docs check:** user guide, architecture, decisions, AGENTS of api, bot-engine, db, shared and e2e - the block, "Deal data", the reading of a deal's data and the worker's announcement added; README and self-hosting had nothing false.
