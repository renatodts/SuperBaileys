# Tags suggested by the AI, and similar tags to join

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions 1 to 8" - 1 carried by criterion 13, 2 by 13, 3 by 5, 4 by 2, 5 by 6, 6 by 8, 7 by 8 and 9, 8 by 11 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 1, high: 7, medium: 4, all fixed in the plan - C1 the join locked contacts before runs, against every AI write: one explicit order (Shape 6); H2 apply against the CSV import: the tags lock is taken before contacts, suggestions have a lock of their own after them; H3 and M9 picks are deduplicated and `updated_at` is left alone, so agents stay savable and the builder's undo works (13); H4 a waiting tag write is by name: it is renamed too (13); H5 applied and joined names are remembered, so the AI does not suggest them again (5, 13, door 1); H6 the similarity rule is exact (11); H7 a flow saved from an editor opened before the join is refused (14); H8 digits are counted without separators (2); M10 the AI re-reads under the suggestions lock and applied rows are kept; M11 every copy of the tool list named (Shape 1); M12 what to do after applying, and a visible filter (8, 9)

## Problem

An AI agent may only put on a contact the tags an admin picked for it. When customers share a trait
no tag describes, nobody finds out. Letting the AI create tags was refused by Renato (2026-12-21
13:05 UTC): the AI suggests, a person decides. Companies also collect near-equal tags ("VIP",
"VIP client", "Vips") and nothing helps to join them; deleting one loses its contacts. Evidence:
backlog item `ai-new-tags`; `setTag` in `packages/db/src/ai-crm.ts` refuses any tag outside the
picks; there is no tag merge in `packages/db/src/contacts.ts`.

When this ships, an agent with the new tool writes a signed internal note with the suggested tag and
links the contact to it. An admin opens Contacts, tab "Suggested tags", sees each new name with its
contacts, and applies it (the tag is created and put on them) or discards it. The same tab lists
pairs of similar tags found by a daily job, to join or to keep apart.

## Must never

| Must never                                                       | Mechanism                                                                                                                                                   | Criterion |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| The AI creates a tag or puts a new one on a contact              | the tool writes only `tag_suggestions`, its contact link and an internal note; `tags` is written only by the admin's apply                                  | 1, 8      |
| A suggestion reaches the customer                                | the note is `direction = 'internal'` (AD-015); the tool's prompt line is in the internal section of the memory part                                         | 1         |
| The AI floods the timeline or the tab                            | one note per contact and name, 3 suggestions per run, 100 open names per company, discarded names stay quiet for 30 days                                    | 3, 4, 5   |
| Personal or sensitive data becomes a tag name                    | names with an address, a link, many digits or the contact's own name are refused; the tool's text forbids sensitive and judgmental labels; an admin decides | 2         |
| An attendant or another company reads suggestions                | the tab, the contacts filter and the export's filter ask for an admin of the suggestion's company                                                           | 8         |
| Opposite tags are offered as alike                               | negations and prefixes are never filler words; fixed table of pairs that never match                                                                        | 11        |
| A contact or company that switched auto-fill off gets suggested  | the tool is in `AUTOFILL_TOOLS`: not offered, and refused under the lock (AD-051)                                                                           | 6         |
| Joining tags loses a contact, a flow or an agent's pick          | links, flow JSON, agent picks, active runs and the builder's undo copy are repointed in one transaction before the old tag is deleted                       | 13        |
| Tags are joined without a person                                 | the job only stores pairs; joining is an admin action with a confirmation                                                                                   | 11, 12    |
| Two admins, or an admin and the AI, act at once and lose a write | one lock order for each action (Shape 3 and 6); what changed between two locks answers 409                                                                  | 9, 13     |

## External behavior

None new.

## Shape

1. Tool `sugerir_etiqueta` (`name`, optional `reason`) -> `runCrmTool` / deferred commit (exist) ->
   `suggestTag` (new, `packages/db/src/tag-suggestions.ts`). The id also goes in `SILENT`
   (`follow-up.ts`), `memoryPart`, the test chats' texts and the web's `CRM_TOOL_IDS`
2. `GET /tag-suggestions?companyId` -> `listTagSuggestions` (new): new names and similar pairs
3. `POST /tag-suggestions/:id/apply` -> `applyTagSuggestion` (new) - reuses the lock and limit of `createTag`.
   Locks: `tags:<company>`, contacts by id, `tag-suggestions:<company>`. The AI holds its contact and takes only the last
4. `GET /contacts` and `POST /contacts/export` take `suggestionId` (the list's filter)
5. Worker job `tag-similar`, daily -> `companies_with_tags()` -> `refreshSimilarTags` (new) with the
   pure rule `similarTags` (`packages/db/src/tag-similar.ts`)
6. `POST /tag-merges/:id/apply` -> `mergeTags` (new). Locks, in the order of the builder and of the
   AI's turn: builder copies, company, AI agents, flows, conversations of the runs, runs,
   `tags:<company>`, contacts, `tag-suggestions:<company>`, tags
7. `PATCH /bot-agents/:id` -> `assertFlowTags` (new) before `updateAgent`

**Changes underneath**

| Front       | What changes                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| stored data | three new tables; nothing existing changes shape                                                                                 |
| shared code | the note insert of `nota_interna` is shared; its limits do not count suggestion notes. `mergeContacts` repoints suggestion links |
| readers     | `contactFilter` learns `suggestionId`                                                                                            |

States of a suggestion and of a pair: `open` -> `applied` (a name keeps its row and the tag it became; a pair goes with its tag) or `dismissed` -> `open` again after
30 days (a name, when an AI suggests it again) or 90 days (a pair, by the job, while still similar).

## Surface

| Route                                    | In                  | Out                       | Status                                                      | Who                   |
| ---------------------------------------- | ------------------- | ------------------------- | ----------------------------------------------------------- | --------------------- |
| `GET /tag-suggestions`                   | `companyId`         | `{names, pairs}`          | 200, 401, 403, 404                                          | company admin, master |
| `POST /tag-suggestions/:id/apply`        | `name?`, `color?`   | `{tagId, name, contacts}` | 200, 400, 403, 404, 409 `tags_changed`, 422 `limit_reached` | company admin, master |
| `POST /tag-suggestions/:id/dismiss`      |                     |                           | 204, 403, 404                                               | company admin, master |
| `POST /tag-merges/:id/apply`             | `keepId`            | `{tagId, name, contacts}` | 200, 400, 403, 404, 409 `tags_changed`                      | company admin, master |
| `POST /tag-merges/:id/dismiss`           |                     |                           | 204, 403, 404                                               | company admin, master |
| `GET /contacts`, `POST /contacts/export` | adds `suggestionId` | as today                  | as today                                                    | as today              |

## Landing

| One-way door       | Literal shape                                                                                                                                                                                                                                                                                                          | Alternative rejected                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1. suggested names | `tag_suggestions(id, agency_id, company_id, name, name_key, status, dismissed_at, tag_id, created_at)`, unique `(company_id, name_key)`, `status` in `open`, `applied`, `dismissed`, `tag_id` set only when applied and cascading from `tags`; `tag_suggestion_contacts(suggestion_id, contact_id, ...)`, both cascade | a "suggested" flag on `tags`: every reader of tags would have to skip it        |
| 2. similar pairs   | `tag_merge_suggestions(id, agency_id, company_id, tag_a, tag_b, reason, status, dismissed_at, created_at)`, unique `(tag_a, tag_b)`, `tag_a < tag_b`, cascade from `tags`                                                                                                                                              | computing on each open of the tab: no memory of a "keep apart"                  |
| 3. tool id         | `sugerir_etiqueta` in the CRM group, off until an admin ticks it                                                                                                                                                                                                                                                       | widening `adicionar_etiqueta`: agents already in use would change behaviour     |
| 4. queue           | `tag-similar`, scheduler `sweep`, every 24 h, `{type: 'tag.similar'}`                                                                                                                                                                                                                                                  | a model call per company: spends the company's token budget without being asked |

## Criteria

### S1: The AI suggests (P1)

**Acceptance Criteria**

1. WHEN the AI calls the tool with a name no tag of the company has THEN an open suggestion with that name SHALL exist, linked to the conversation's contact, and one internal note signed with the agent and the flow SHALL say the name and the reason; `tags` and `contact_tags` SHALL not change.
2. IF the name is empty, over 40 characters, has control characters, an `@`, a link, 5 or more digits in a row or 8 or more in all (`123.456.789-00`, `11 9 8765 4321`), or is the contact's own name, or the reason is over 300 characters THEN the tool SHALL answer an error and write nothing. The tool's text SHALL ask for a category that fits many customers and forbid health, religion, politics, ethnicity, sexuality, and offensive or judgmental labels in both.
3. WHERE the contact is already linked to that name (a retried job included) THEN the tool SHALL answer done and write no second note. Names equal but for case, accents, punctuation or plural are the same name; the first spelling stays.
4. IF the run already made 3 suggestions, or the company has 100 open names and this is a new one, THEN the tool SHALL answer an error and write nothing. Suggestion notes do not use up the 3 notes of the internal note tool, nor the other way round.
5. IF an admin discarded the name less than 30 days ago THEN the tool SHALL answer that the team discarded it and write nothing; later it opens again with only the new contact. IF a tag with that name exists, or the name was applied or joined into one, THEN nothing is written: the tool SHALL say to use the add-tag tool where the agent may add that tag, else that a tag like it exists.
6. WHERE auto-fill is off for the contact or the company THEN the tool SHALL not be offered, and a switch turned off mid-turn SHALL refuse the write. The tool is never offered in groups and in both test chats it only says what it would do. An agent with this as its only CRM tool SHALL still be told to keep it internal, and a reply that announces an action after only a suggestion SHALL be asked again (AD-071).
7. WHEN the turn is planned ("simulate attendant") THEN the suggestion SHALL be written when the reply leaves, and dropped with a re-evaluated reply, as the other CRM writes. Merging two contacts SHALL keep the suggestions of both.

### S2: The tab (P1)

**Acceptance Criteria**

8. WHEN an admin opens the tab THEN it SHALL list the open names of the chosen company, those with more contacts first, each with its number of contacts, a way to see them (the contacts list filtered by the suggestion, which also exports), "Apply" and "Discard"; other people do not see the tab and get 403, also on the filter (404 for another company's or a closed suggestion). The filter shows the name and can be cleared, sets the company, and is named by the export dialog. A name without contacts is not listed and does not count for the 100; at 100 the tab says new suggestions wait.
9. WHEN the admin applies one THEN a dialog SHALL let them correct the name and pick the colour; the tag SHALL be created (or the existing one with that name used), put on every linked contact, and the suggestion SHALL go away; each contact's activity and the audit log SHALL say so. The dialog says when the name is of an existing tag, whose colour stays; the success text says where an agent is allowed to use the tag. At 100 tags it answers `limit_reached` and nothing changes; a second click answers 404 and nothing doubles.
10. WHEN the admin discards one THEN it SHALL leave the tab with its links to contacts, and no contact or tag changes.

### S3: Similar tags (P1)

**Acceptance Criteria**

11. The job SHALL, once a day, store for every active company the pairs of tags whose names are alike and drop open pairs that stopped being alike or lost a tag. Running it twice SHALL change nothing. Alike:
    - the same but for case, accents, punctuation, spaces or plural (-s, -res, -zes, -ns, -ais, -eis, -ois, -oes/-aes): `"Lead quente"` and `"leads-quentes"` (hot leads), `Reclamação` (complaint) and `Reclamações` (complaints)
    - the same words in another order, without the fillers `a, o, as, os, e, de, da, do, das, dos, em, no, na, nos, nas, para, cliente, contato` (a single letter that ends the name is no filler): `Cliente VIP` (VIP customer) and "VIP"
    - one word of 7 or more letters in both with one change (a letter changed, added, removed, or two neighbours swapped) and the same first letter, the rest equal: `"Orçamento"` and `"Orcamneto"` (quote, mistyped)
    - never when the numbers differ, and never: "Batch 1"/"Batch 2", "Active"/"Inactive", "With delivery"/"Without delivery", "Hot lead"/"Cold lead", "Bought"/"Did not buy", "Customer"/"Ex-customer", "New customer"/"Old customer", "June campaign"/"July campaign", "Class A"/"Class E". `"Contratado"/"Contatado"` (hired/contacted) is an accepted false pair: a person decides
12. WHEN an admin keeps a pair apart THEN it SHALL leave the tab and come back only after 90 days, while still alike; renaming one of the tags forgets the answer.
13. WHEN an admin joins a pair THEN they SHALL choose which stays (the one with more contacts first), confirm that it cannot be undone, and in one transaction every contact of the other SHALL have the one that stays, flows, AI agents' picks, active runs and the builder's undo copy SHALL point to it, and the other SHALL be deleted; the audit log says both names and how many contacts. The confirmation names the contacts that gain the tag and the flows and AI agents that use the one that goes. An agent that had both keeps one; a tag write waiting for a simulated reply is made with the tag that stays; the removed name counts as applied (5).
14. IF a flow is saved with a new or changed step whose tag does not exist THEN it SHALL be refused with 422 `invalid_flow`, `missing_tag` on the step.

## Out of scope

| Excluded                                    | Why                                                          |
| ------------------------------------------- | ------------------------------------------------------------ |
| asking a model which tags are alike         | spends tokens without a request; names cover the asked cases |
| joining any two tags from the tags tab      | the item asks for suggestions; the rule is ready for it      |
| suggesting to put an existing, unpicked tag | the admin picks what an agent uses (AD-038)                  |
| notifying admins of new suggestions         | not asked                                                    |
| contact data erasure                        | paused by Renato; its backlog item gets the new table        |

## Side effects

| Item              | Applies? | Where                                                                           |
| ----------------- | -------- | ------------------------------------------------------------------------------- |
| Audit sentence    | yes      | `tag.suggestion_apply`, `tag.suggestion_dismiss`, `tag.merge`, `tag.keep_apart` |
| Tenant isolation  | yes      | three tables, forced RLS, composite tenant keys                                 |
| Access            | yes      | 8, 9, 13                                                                        |
| Error texts       | yes      | `tags_changed`                                                                  |
| Queue or job      | yes      | door 4; idempotent (11)                                                         |
| Realtime          | yes      | existing `contact` kind, with and without contact                               |
| Migration         | yes      | additive                                                                        |
| Screen or control | yes      | S2, S3, both sizes, e2e                                                         |
| Contact data      | yes      | `tag_suggestion_contacts` and the note; backlog `lgpd`                          |
| Logs              | yes      | counts and company ids only                                                     |
| Decisions         | yes      | AD-083                                                                          |

**Side effects check:** all rows of the checklist against the diff: audit sentence, tenant isolation, access, error texts, queue, realtime, migration, screen, copy, contact data, logs, decisions applied - gaps found and fixed: lock order against planned turns and tag deletion, found by the review
**Docs check:** user guide, architecture (queues, data model), decisions, STATE, AGENTS of db, shared, bot-engine, worker, web and e2e - new entries for the tab, the tool, the job and AD-083; README, api AGENTS and patterns: nothing was false
**Review:** fresh sub-agent, 2026-12-22 - critical: 0, high: 0, medium: 5, low: 3 - see `review.md`
**Fix pass:** all 8 fixed, each database finding with a test

## Assumptions

**Open questions:** none

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 who decides: company admins and masters; attendants see the note - criteria 8
- Q2 quiet time: 30 days for a name, 90 for a pair - criteria 5, 12
- Q3 switch: separate, off by default - door 3
- Q4 similar tags: name rules only, no model call - criteria 11
- Q5 an existing tag: refused, or the add-tag tool where the agent may use it - criteria 5

## Differences from the source

None

## Sources

- backlog item `ai-new-tags` with Renato's decision and its Ingest note (2026-12-21) - binding - scope
- branch `claude/ai-new-tags-wip` - reference only (it lets the AI create tags)
