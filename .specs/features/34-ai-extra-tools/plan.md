# AI agent extra tools: signed internal notes, transcripts, auto-fill switches

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions 1. The timeline's author.name and author.flow for AI notes come from the payload snapshot; a missing snapshot falls back to Bot, never a live lookup. 2. When the company switch is off, the contact switch shows as disabled with the hint that it is off for the whole company; the contact's own value is kept. 3. Add Must never rows 1 to 4 (AI note passes for a human note; note in a group; note survives LGPD erase; a switch or note changes whether the bot answers or who owns the conversation), each with a criterion, and the sentence that ler_contato still reads with auto-fill off. 4. The nota_interna description tells the model notes are for the team, summarise what the customer needs, and must not copy documents, card numbers or passwords. 5. S4 ships only if Renato picks the recommended option; S1 to S3 never depend on it. 6. Record AD-051 in English with the Q1 to Q6 answers." - conditions carried by criteria 1, 5, 8a, 15, the Must never rows and AD-051 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Break the plan:** round 1 - critical: 2 - high: 3 - C1 a retried `bot-ai` job (attempts 3, same run and turn) wrote the notes again: at most one note per turn, a second call in the same turn (a retry included) answers done without writing (criterion 3a, worker retry test); C2 `crm.newTags` was dropped by `livePicks`, the strict `agentPatch.crm` schema, `turnTools` and the schema type: carried through all of them with a test that a name-only PATCH keeps it (criterion 13); H1 no realtime after a note when the loop stopped, the step was stale or the job threw: the worker tracks `noteAdded` and publishes the conversation `message` event in a `finally` (criterion 4); H2 an S4 insert skipped the company tag lock, `TAG_LIMIT` and the unique-name conflict: it reuses `createTag`'s lock and limit with on-conflict re-select, limit answered as `erro:` (criterion 14); H3 `requireAdminOf` is private and answers 403 for another agency: the routes follow the ai-routes `roleIn` pattern (null 404, not admin 403) (criterion 9); medium: M1 the company switch applies in `toolSetup` (real turn, flow Testar, agent Testar) and the contact flag only in `prepareAiTurn` (criterion 7a); M2 the action line is only "Nota interna registrada" so the note text never returns to the model (criterion 2); M3 `runCrmTool` dispatch made exhaustive; M4 the note insert updates no `conversations` column (criterion 3b); M5 the web `CRM_TOOL_IDS` copy and `TimelineItem.author.flow` updated; M6 the contact PATCH publishes a contact event for `aiAutofillOff` too (criterion 8); M8 the AI note bubble has its own style (criterion 5)

**Side effects check:** all rows of `docs/side-effects.md` walked against `3c41c3f..HEAD` - applied: audit sentence (`contact.ai_autofill`, `company.ai_autofill` in `auditSentence`), tenant isolation (two columns on RLS tables, no new table), access (`GET`/`PUT /companies/:id/ai-autofill`: 401, 403 attendant, 404 other agency and other company of a non-master, api test; contact PATCH 404 for another company's member), error texts (none new: `invalid_request`, `forbidden`, `not_found`), realtime (a committed note publishes the conversation `message` event also when the loop stopped; the contact PATCH publishes `contact` for `aiAutofillOff`; a company switch change publishes nothing, review note 6), migration 0032 additive with defaults, screen or control (note label and style, contact switch in panel and contact page, company switch, agent page line; e2e `ai-extra.spec.ts` at 1280x800 and 390x844), copy (Portuguese labels), WhatsApp behaviour (nothing new is sent), contact data (notes are messages, already in the `lgpd` scope), logs (no new line), paid service (none), docs, decisions (AD-051); no queue, env var or dependency. Gaps found and fixed: two older api tests asserted the `crm` shape without `newTags`, and the catalog test without `nota_interna`.
**Docs check:** re-read README Bots and AI agents, `docs/architecture.md#data-model`, `packages/db/AGENTS.md`, `packages/bot-engine/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md`, `apps/worker/AGENTS.md`, `e2e/AGENTS.md`, `docs/decisions.md` - README (notes, new tags, switches), db and bot-engine AGENTS rule lines, e2e spec list, decisions AD-051 updated; architecture, api, web and worker AGENTS still true
**Review:** sent at 176c3bf - fresh reviewer sub-agent on `3c41c3f..176c3bf`; verdict: not ready, 1 high (S4 shipped with Renato's decision open), 2 medium (note signed with the entry flow after a bridge; the retry test did not prove the dedupe), 6 low
**Fix pass:** done - finding 1: S4 removed from this pull request, kept on `claude/ai-new-tags-wip` (its findings 4, 5 and 9 go with it); finding 2: `AiCall.flowName` is the flow the run is in now (`flowOfRun`), worker test with a bridged run; finding 3: a worker test crashes the job after the note commits and retries it (one note, `nota já registrada neste turno`); finding 7: the first note test also checks owner, bot hold and bot off; finding 8: `review.md` written; finding 6 (no realtime when the company switch changes) left as a note in `review.md`

## Problem

Renato's backlog item `i6xutonu7mw0l6mxchpf` ("extra platform tools for agents") asked that an AI
agent can leave internal notes in a chat marked with the agent and the flow that wrote them, use
everyday admin tools (apply new tags, fill categories), understand customer audio through its
transcript, and that the automatic filling of contact data can be switched off for one contact or
for everyone. Its 2026-12-21 review note lists what 18-ai-tools (AD-038) already delivered (read
the contact, save picked fields, add and remove picked tags, create and move deals) and what is
left: (1) an internal note written by the agent, signed "agent X, flow Y", reusing the inbox notes
(AD-015); (2) creating a new tag, which 18-ai-tools forbids, so it needs Renato's decision; (3)
using audio transcripts (depends on 27-audio-transcription); (4) a switch to turn auto-fill off per
contact and per company.

Evidence of today's state: `packages/db/src/ai-crm.ts` `setTag` answers "tag not available" for
any tag outside the agent's picked list and creates none; `contextText` in
`packages/bot-engine/src/ai.ts` already gives the model an audio's `done` transcript behind the
audio marker (27-audio-transcription criteria 17-19, AD-046), so item (3) is delivered except that
the agent page does not say so; nothing lets an admin or attendant stop the AI from writing a
contact's fields and tags short of "Do not use bot", which also stops replies.

When this ships: an admin ticks "Nota interna" on an AI agent; during a conversation the agent can
write a note that attendants see in the timeline as "Internal note · <AI agent> · flow <flow>"; an
attendant marks a contact "IA não altera este contato" and the AI keeps answering that customer but
no longer saves fields or changes tags; a company admin turns "Preenchimento automático pela IA"
off for the whole company on Bots › AI agents, with the same effect for every contact.

## Must never

| Must never                                                                                       | Mechanism                                                                                                                                                                                                                                                      | Criterion |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| An AI note reaches WhatsApp or the customer                                                      | the note is a `messages` row with `direction = 'internal'`, `kind = 'note'` (AD-015); no send path enqueues internal rows; the AI context reads only `in`/`out` rows (`contextOf`)                                                                             | 2, 4      |
| An AI note is written by a stale turn (retry, handoff, human took over)                          | `runCrmTool` re-checks conversation owner, active run id and turn under the conversation lock before the insert, as every write tool (AD-038 criterion 14)                                                                                                     | 3         |
| An AI floods the timeline with notes                                                             | at most 3 notes per run (`AI_NOTES_PER_RUN`), counted from `messages.payload.botRunId` + `aiNote` under the lock; text 1..1000 characters, no control characters                                                                                               | 3         |
| The AI writes a contact's fields or tags after the contact or the company switched auto-fill off | the three auto-fill tools are not offered in that turn, and the write path re-reads `contacts.ai_autofill_off` (row locked) and `companies.ai_autofill` before writing; refused calls write nothing                                                            | 7, 8, 10  |
| Switching auto-fill off also stops replies, deals or notes                                       | only `salvar_campo`, `adicionar_etiqueta`, `remover_etiqueta` (and S4 tag creation) are gated; replies, routes, deals, notes and reads stay as configured. Reading is not filling: `ler_contato` still shows the picked fields with auto-fill off, by decision | 7         |
| An attendant of another company, or a non-admin, flips the company switch                        | `PUT /companies/:id/ai-autofill` requires admin of that company or agency master (`requireAdminOf`), 404 for an invisible company                                                                                                                              | 9         |
| A switch change leaves no trace                                                                  | each real change writes one audit row (`contact.ai_autofill`, `company.ai_autofill`) with from/to                                                                                                                                                              | 8, 9      |
| An AI note passes for a human's note                                                             | `author_type = 'bot'` always; the bubble shows the AI label from the payload snapshot and its own style (`bubble note ai`); notes are not editable                                                                                                             | 5         |
| An AI note is written in a group conversation                                                    | group turns get no CRM tools (AD-044); `runCrmTool` stops for a contact that is not one-to-one                                                                                                                                                                 | 1         |
| An AI note survives the contact's LGPD erasure                                                   | notes are `messages` rows of the conversation (AD-015), inside the backlog `lgpd` erasure scope; the note holds no copy elsewhere                                                                                                                              | 2         |
| A switch or a note changes whether the bot answers or who owns the conversation                  | the switches touch only their own column; the note insert touches no `conversations` column, `bot_disabled`, owner, bot hold or run state other than `aiActions` (db test)                                                                                     | 3b, 7     |
| An agent creates tags without an admin opting in, or creates many (S4)                           | `crm.newTags` defaults to false on every existing and new agent; at most 3 tags created per run; names 1..40 characters, folded match against every company tag first (no near-duplicates by case/accent)                                                      | 13, 14    |

## External behavior

None - every change reads and writes our own Postgres; nothing new is sent to WhatsApp or to a
model provider beyond one more tool description in the AI request.

## Shape

1. Worker AI turn (`apps/worker/src/bot-ai.ts`, exists) -> `prepareAiTurn` (exists, db) ->
   `turnTools` (exists) now receives the contact's `ai_autofill_off` and the company's
   `ai_autofill` and drops the auto-fill tools from `offered` (new filter `autofillOff`, db
   `ai-tools.ts`)
2. Model calls `nota_interna` -> executor (exists, bot-engine) -> `runCrmTool` (exists, db
   `ai-crm.ts`) -> new `writeNote`: lock + run re-check (exists) -> per-run cap -> insert internal
   note with `authorType 'bot'`, `payload {botRunId, aiNote: true, aiAgentName, flowName}` ->
   `done()` records the action (exists) -> outcome `noteAdded` -> worker publishes the
   conversation's `message` realtime event (exists, `deliverBot`)
3. Timeline (`listMessages`, exists, db `inbox.ts`) -> `author.name` = AI agent name and new
   `author.flow` = flow name for an AI note -> web bubble label "Nota interna · <agent> · fluxo
   <flow>" (exists, `apps/web/app/inbox.tsx`)
4. Contact switch: contact panel and contact page (exist) -> `PATCH /contacts/:id` (exists) with
   new field `aiAutofillOff` -> new `setContactAiAutofillOff` (db `bot-agents.ts`, beside
   `setContactBotDisabled`)
5. Company switch: Bots › AI agents page (exists) -> new `GET`/`PUT /companies/:id/ai-autofill`
   (api `ai-routes.ts`) -> new `getAiAutofill`/`putAiAutofill` (db `ai-tools.ts`)
6. (S4) `adicionar_etiqueta` with an unknown name and `crm.newTags` -> new `createTag` path in
   `setTag`: folded-name lookup across all company tags -> create (cap 3 per run) -> attach

**Changes underneath**

- `packages/bot-engine/src/tools.ts`: tool id `nota_interna` (CRM group, write tool), label "Nota
  interna", `AUTOFILL_TOOLS`; "Testar" simulation line for it (`apps/api/src/ai-tools-exec.ts`)
- `packages/db/src/schema.ts` + migration 0032: `contacts.ai_autofill_off boolean not null default
  false`, `companies.ai_autofill boolean not null default true`
- `ai_agents.crm` JSON gains optional `newTags: boolean` (absent = false; no migration)
- Agent page copy: the tool list says the agent understands audios when "Transcrição" is on

## Surface

| Route                              | In                                | Out                            | Status                                         | Who                                 |
| ---------------------------------- | --------------------------------- | ------------------------------ | ---------------------------------------------- | ----------------------------------- |
| `PATCH /contacts/:id`              | adds `aiAutofillOff` (boolean)    | as today                       | 200; 404 invisible; 400 bad body               | any member of the contact's company |
| `GET /contacts/:id`                | -                                 | adds `aiAutofillOff`           | as today                                       | as today                            |
| `GET /companies/:id/ai-autofill`   | -                                 | `{companyId, enabled}`         | 200; 401; 403 non-admin; 404 invisible company | company admins and agency masters   |
| `PUT /companies/:id/ai-autofill`   | `{enabled: boolean}`              | `{companyId, enabled}`         | 200; 400; 401; 403; 404                        | company admins and agency masters   |
| `PATCH /ai-agents/:id` (S4)        | `crm.newTags` (boolean, optional) | as today                       | as today                                       | as today                            |
| Timeline item (`GET .../messages`) | -                                 | `author.flow` (string or null) | as today                                       | as today                            |

## Landing

| One-way door          | Literal shape                                                                                                                                    | Alternative rejected                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 1. Tool id            | `nota_interna` (stored on agents, never renamed, AD-038); parameter `texto`                                                                      | reusing `route_*` summaries (they end the run)                                              |
| 2. Note payload       | `{ botRunId, aiNote: true, aiAgentName, flowName }` on an internal `note` row with `author_type = 'bot'`                                         | a new author type or a notes table (AD-015 forbids a separate table)                        |
| 3. Switch columns     | `ALTER TABLE contacts ADD ai_autofill_off boolean NOT NULL DEFAULT false`; `ALTER TABLE companies ADD ai_autofill boolean NOT NULL DEFAULT true` | a settings table (one boolean per row; companies already carry timezone and business hours) |
| 4. Auto-fill tool set | `AUTOFILL_TOOLS = ['salvar_campo', 'adicionar_etiqueta', 'remover_etiqueta']`                                                                    | gating deals too (a deal is sales work, not the contact's record; PO Q3)                    |

## Side effects

| Item               | Applies?                                                                                       | Where                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Audit sentence     | yes: `contact.ai_autofill`, `company.ai_autofill`, `tag.create` by the bot (S4)                | criteria 8, 9, 14; `audit-sentences.test`                     |
| Tenant isolation   | new columns on RLS tables only                                                                 | migration 0032; `findRlsGaps` stays empty                     |
| Access             | new `GET`/`PUT /companies/:id/ai-autofill`; new PATCH field                                    | criterion 9; api tests with two companies                     |
| Error texts        | none new (reuses `invalid_request`, `forbidden`, `not_found`)                                  | -                                                             |
| Queue or job       | no                                                                                             | -                                                             |
| Realtime           | an AI note shows on other screens: existing `message` event after commit                       | criterion 4; worker test                                      |
| Env var            | no                                                                                             | -                                                             |
| Migration          | yes, additive with defaults (0032)                                                             | door 3                                                        |
| Screen or control  | note label, contact switch (panel and page), company switch, agent tool list, S4 checkbox      | criteria 5, 8, 9, 11, 13; e2e 1280 and 390                    |
| Copy               | Portuguese labels                                                                              | criteria 5, 8, 9, 11, 13                                      |
| Dependency         | no                                                                                             | -                                                             |
| WhatsApp behaviour | no change to what is sent                                                                      | -                                                             |
| Contact data       | `contacts.ai_autofill_off` is a preference, not personal data; notes already covered by `lgpd` | note on backlog `lgpd` not needed (messages already in scope) |
| Logs               | no new log line                                                                                | -                                                             |
| Paid service       | no                                                                                             | -                                                             |
| Deploy             | merge to main                                                                                  | the `main` CI run                                             |
| Docs               | README Bots/AI section, `packages/db/AGENTS.md`, `packages/bot-engine/AGENTS.md`, architecture | Docs check                                                    |
| Decisions          | AD-051                                                                                         | `.specs/STATE.md`, `docs/decisions.md`                        |

## Criteria

### S1: signed internal notes (P1)

**Acceptance Criteria**

1. `nota_interna` is a CRM tool with label "Nota interna", about "Escreve uma nota interna na
   conversa, que só a equipe vê.", parameter `texto` (required); ticking it on an agent is stored
   like any tool; it is never offered in a group turn (25-group-bots criterion 26).
2. A real turn's `nota_interna` inserts one `messages` row `direction 'internal'`, `kind 'note'`,
   `author_type 'bot'`, `text` = the trimmed text, `payload` with `botRunId`, `aiNote: true`,
   `aiAgentName` and `flowName` (the run's flow name), and answers `feito: Nota interna registrada`;
   the action is listed in `state.aiActions` only as "Nota interna registrada" (the text never
   returns to the model). The tool description tells the model a note is for the team, summarises
   what the customer needs and never copies documents, card numbers or passwords the customer sent.
3. It writes nothing and answers `erro:` for empty text, more than 1000 characters or control
   characters (newlines and tabs allowed), and when the run already wrote 3 notes ("erro: limite de
   notas desta conversa atingido"); a stale turn (owner changed, run ended, other turn) answers stop
   like every write tool.

   **3a.** At most one note per turn: a second `nota_interna` in the same run and turn, a retried
   job's included, writes nothing and answers `feito: nota já registrada neste turno`.

   **3b.** The note insert updates no `conversations` column (order, preview, unread count, owner,
   bot hold stay as they were).

4. After a turn that wrote a note, the conversation's realtime `message` event is published after
   commit, also when the tool loop stopped, the step was stale or the job threw; the note never
   enters the AI context.
5. The timeline returns `author.name` = AI agent name and `author.flow` = flow name for an AI
   note, read from the payload snapshot (null and "Bot" when it is missing, never a live lookup);
   the bubble label reads "Nota interna · <agent> · fluxo <flow>" in its own style (`bubble note
   ai`); the run's end summary note keeps "Nota interna · Bot".
6. "Testar" answers `teste: nada foi salvo (numa conversa real: escreveria a nota interna "<text>")`.

### S2: auto-fill switches (P1)

**Acceptance Criteria**

7. `AUTOFILL_TOOLS` (`salvar_campo`, `adicionar_etiqueta`, `remover_etiqueta`) are removed from a
   turn's offered tools when the contact has `ai_autofill_off` or the company has `ai_autofill =
   false`; the prompt's proactive memory lines disappear with them; `ler_contato`, deals, notes,
   routes and web tools are unchanged.

   **7a.** The company switch applies wherever tools are offered (real turn, flow "Testar", agent
   "Testar"); the contact switch applies to real turns.

8. Contact switch: the contact panel and the contact page show "IA não altera este contato" with the
   hint "O bot continua respondendo, mas a IA não salva campos nem mexe em etiquetas."; any member
   of the company changes it through `PATCH /contacts/:id {aiAutofillOff}`; a real change writes
   one audit row `contact.ai_autofill` `{from, to}`, sentence "<who> desligou/ligou o
   preenchimento automático pela IA em um contato"; no change writes nothing; a change publishes
   the contact realtime event like "Não usar bot".

   **8a.** When the company switch is off, the contact switch shows disabled with the hint
   "Desligado para toda a empresa em Bots › Agentes de IA."; the contact's own value is kept.
9. Company switch: Bots › AI agents shows, for the picked company, "Preenchimento automático pela
   IA" (checkbox, default on) with the hint "Desligado, nenhum agente de IA salva campos nem mexe em
   etiquetas dos contatos desta empresa."; `GET`/`PUT /companies/:id/ai-autofill` serve it to
   company admins and masters (403 attendant, 404 other agency); a real change writes one audit row
   `company.ai_autofill` `{from, to}` with a sentence; the page says "Salvo." only after the api
   answered OK.
10. A turn prepared before a switch went off and calling an auto-fill tool after it writes nothing:
    the write re-reads both switches under the lock and answers `erro: preenchimento automático
    desligado para este contato` (not stop: the turn may still reply).

### S3: transcripts (P2)

**Acceptance Criteria**

11. The agent page's tool section says "Áudios: quando a Transcrição estiver ligada em Bots ›
    Transcrição, o agente lê o que o cliente disse nos áudios." (one line, no setting); a test proves
    a `done` transcript reaches the AI context of a real turn (exists from 27; this criterion only
    adds the line and keeps that test).

### S4: new tags, behind Renato's decision (P2) - deferred, not in this pull request

**Acceptance Criteria**

12. This slice ships only if Renato picks the recommended option on the decision card; otherwise it
    is dropped and the backlog gets an item with his answer. His answer had not come when S1-S3
    were ready, so S4 was taken out of this pull request (review finding 1) and kept, built and
    tested, on branch `claude/ai-new-tags-wip` for a follow-up pull request after his answer.
13. The agent page's CRM section has "Pode criar etiquetas novas" (default off, saved in
    `crm.newTags`); the tool description says so only when it is on. `newTags` survives every save
    path (`livePicks`, the `agentPatch.crm` schema, `turnTools`, the schema type): a PATCH with only
    `name` keeps it.
14. With it on, `adicionar_etiqueta` with a name that matches no picked tag: if a company tag with
    the same folded name exists, it attaches that tag; otherwise it creates the tag (name trimmed,
    1..40 characters, no control characters, default color, through `createTag`'s company lock,
    `TAG_LIMIT` and unique-name conflict, the limit answered as `erro:`) and attaches it; at most 3 created per
    run ("erro: limite de etiquetas novas desta conversa atingido"); audit `tag.create` with the bot
    as actor and `contact.tag_add`; auto-fill switches gate it like criterion 7. A created tag is
    not added to the agent's picked list.

## Out of scope

| Excluded                                      | Why                                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------- |
| Notes in group conversations                  | group turns get no CRM tools (AD-044); later if asked                         |
| Gating deals by the auto-fill switch          | PO Q3: deals are sales work                                                   |
| A tool to transcribe an older audio on demand | 27 transcribes live audio; history audio is on request by attendants (AD-046) |
| Editing or deleting AI notes                  | notes are not editable today                                                  |

## Assumptions

| Assumption                      | Chosen default                                                        | Rationale                                     | Confirmed? |
| ------------------------------- | --------------------------------------------------------------------- | --------------------------------------------- | ---------- |
| Q1 Note author label            | "Nota interna · <AI agent> · fluxo <flow>"                            | the backlog wording "agent X, flow Y"         | y          |
| Q2 Notes per run                | 3, 1000 characters each                                               | a note is a hand-off aid, not a log           | y          |
| Q3 What auto-fill covers        | fields and tags only                                                  | "auto fill" of a contact's record; deals stay | y          |
| Q4 Who flips the contact switch | any member (like "Do not use bot")                                    | attendants know the customer                  | y          |
| Q5 Company switch place         | Bots › AI agents, company admins and masters                          | where agents are configured                   | y          |
| Q6 Transcripts                  | already delivered by 27; only a line on the agent page                | evidence in Problem                           | y          |
| Q7 Tag creation                 | Renato's decision card; built as S4 behind his answer, off by default | Ingest note reserves it for Renato            | n          |

**Open questions:** Q7 is with Renato.

## Answers

- Q1 Note label: "Accept. It says what the backlog asks. The label comes from the names stored in the payload at write time, so a renamed or deleted agent never rewrites old notes." - criterion 5
- Q2 Notes per run: "Accept. A note is a hand-off aid, not a log; a low cap limits what a customer can push into the team's timeline." - criterion 3 (plus one per turn, break C1)
- Q3 Auto-fill scope: "Accept. Fill categories means the contact's record; deals are sales work. The switch applies to AI writes only." - criterion 7
- Q4 Contact switch: "Accept. Matches Do not use bot; attendants know the customer asked not to be profiled; audited." - criterion 8
- Q5 Company switch: "Accept. Where agents are set up; the contact switch must show when the company switch is off." - criteria 9, 8a
- Q6 Transcripts: "Accept. AD-046 already feeds done transcripts with the 30 s wait; another path would risk audio costs Renato has not approved." - criterion 11

## Differences from the source

None - no capture binds; screens follow `.specs/ui-guidelines.md`.

## Sources

- Backlog item `i6xutonu7mw0l6mxchpf`, review note 2026-12-21 - binding - scope
- `docs/decisions.md` AD-015, AD-038, AD-044, AD-046 - binding - existing rules
