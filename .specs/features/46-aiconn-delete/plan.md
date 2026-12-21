# Delete an AI connection that is only held by switched-off settings

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: (1) The 409 sentence must read correctly in every case: agents only, companies only, both, a single agent or company, and 'and N more'; criterion 9's tests cover each variant. (2) The 'none' option on the transcription tab ships with no new helper or description text that explains the rule. (3) The `hidden: true` text also tells the master what to do (restore the archived company and change its connection), not only that the connection is still in use." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Settled mid-build:** none
**Review:** fresh reviewer sub-agent on `origin/main..9fb4a5a`; verdict: needs fixes, no high; M1 double "and" after an overflow; M2 unarchive verb; M3 dead checkbox without a transcribing connection; M4 criterion 11 one direction only; L5-L10 test precision, review.md, README archived case, doc comment (`review.md`)
**Fix pass:** done - M1-M4, L5, L6, L8-L10 fixed; L7 accepted (rules tested in db, the screen holds no rule)
**Side effects check:** all rows of `docs/side-effects.md` walked against `origin/main..HEAD` - applied: audit sentence (`cleared`, `wasEnabled` with test), access (names only from the caller's scope, archived test), error texts (richer `connection_in_use`), screen (none option, Save still disabled with no connections), copy (Portuguese, panel's words), docs, decisions (AD-061), deploy (the `main` run); no table, migration, queue, realtime kind, env var, dependency, log line, WhatsApp behaviour or paid service
**Docs check:** re-read README transcription and AI providers paragraphs (updated), `packages/db/AGENTS.md` (AD-061 added), `apps/web/AGENTS.md` (nothing false), `docs/architecture.md` AI notes (nothing false), 27-audio-transcription door 1 (note added); `pnpm docs:check` green
**Break the plan:** round 1 - critical: 1 - high: 4 - C1 masters' scope lists active companies only (never `*`), so switched-off rows of an archived company stay invisible and still hold the connection: accepted, because widening the scope from a request path is forbidden (AD-003, AD-018); the 409 says `hidden` and tells the master to restore the company (criterion 5, PO condition 3); H2/H3 races between a transcription save and a delete: lock order connection then setting rows in both paths (`FOR SHARE` on the connection in the save, `FOR UPDATE` on the setting rows in the delete; criterion 11); H4/H5 tests ran with `companyIds: '*'`: the new tests build the active-only scope like `auth.ts`, with a real archived company, and one test runs a save and a delete concurrently; M6 clearing an enabled row also switches it off: audit carries `wasEnabled` and reads "switched off and cleared"; M7 no connections: Save stays disabled (unchanged); M8 ticking the box with none picks the first connection that transcribes, with its suggested model; M9 `cleared` checked first in the audit sentence; M10 neutral `hidden` copy; M11 flow-step wording dropped (flows reach connections only through agents); M12 after a clear the "used this month" line goes away while `ai_usage` keeps the seconds: accepted; L13 `hidden` keeps `agents: 1` for old bundles; L14 the savepoint stays right before the connection delete, a 409 rolls back the whole transaction; L15 lists ordered company name, agent name, id; L16 the exact-body api test is updated; L17 no other `ai_connections` holder (`ai_usage` is SET NULL; worker and bot-ai only read)

## Problem

Renato could not delete an AI connection after switching audio transcription off (backlog item
`4xwi9whdzsj92c3kpij1`, his report of 2026-12-21). `deleteConnection` (`packages/db/src/ai.ts`)
refuses with 409 `connection_in_use` while any `ai_transcription` row names the connection, and a
switched-off row keeps its `connection_id` (the column is `NOT NULL`, FK `ON DELETE RESTRICT`,
27-audio-transcription door 1). The transcription tab has no way to clear the choice either: the
connection select always holds a value. So a connection picked once, for example one whose
provider later refused the key, can never be removed. The refusal message also names only counts
("Usada por 2 agente(s)"), not which agents or companies to change. Who pays: every agency master
cleaning up connections.

When this ships, a master deletes a connection that is only named by switched-off transcription
settings: those settings are cleared in the same transaction. When something live still uses it
(an AI agent, or a company whose transcription is on), the
panel names those agents and companies so the master knows what to change. A company admin can
also clear the connection on the transcription tab ("Nenhuma") while transcription is off.

## Must never

| Must never                                                  | Mechanism                                                                                                                              | Criterion |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A connection is deleted while a company transcribes with it | enabled `ai_transcription` rows are counted and refuse with 409 before any delete; the RESTRICT FK stays as the last guard             | 2         |
| A connection is deleted while an AI agent uses it           | agents are counted first, as today; the RESTRICT FK stays                                                                              | 3         |
| A refused delete changes anything                           | the clean-up of switched-off rows and the delete run in one transaction; a 409 throws and the transaction rolls back                   | 2, 3, 4   |
| A refusal names agents or companies the caller may not see  | names are read in the caller's tenant transaction (RLS); only masters may delete (`requireMaster`)                                     | 5         |
| A queued transcription job uses a deleted connection        | unchanged: `prepareTranscription` fails a job as `transcription_off` when the company's setting is missing or off                      | 6         |
| Usage history is lost                                       | `ai_usage.connection_id` is `ON DELETE SET NULL` (unchanged); budgets per company keep counting by connection id until the row is gone | -         |

## Shape

Changes `deleteConnection` and `putTranscriptionSetting` and their screens. No migration, route,
queue, env var or dependency.

1. `deleteConnection(tx, a, id)` (`packages/db/src/ai.ts`)
   - reads the agents on the connection (name, company name; up to 10, plus a total) and the
     companies whose transcription is **on** with it (company name; up to 10, plus a total)
   - if either is non-empty: 409 `connection_in_use` with
     `{ agents: <total>, transcriptions: <total>, agentNames: [{ name, company }], companies: [name] }`
     (the existing `agents` number stays for old clients)
   - otherwise deletes the switched-off `ai_transcription` rows that name it, writing one
     `transcription.update` audit row per company with `{ enabled: false, connection: null, cleared: true }`,
     then deletes the connection as today
   - a FK refusal after that (a row in an archived company, invisible to the caller's scope) keeps
     the 409, now with `{ hidden: true }`
2. `putTranscriptionSetting` (`packages/db/src/transcription.ts`) - `connectionId: null` with
   `enabled: false` deletes the company's row (one audit row `{ enabled: false, connection: null, cleared: true }`);
   `enabled: true` without a connection keeps `connection_required`
3. Transcription tab (`apps/web/app/bots/transcription/settings.tsx`) - the connection select gets a
   first option "Nenhuma"; choosing it unticks "Transcrever áudios"; ticking the box with "Nenhuma"
   picks the first connection. Loading a company with no row shows "Nenhuma" when transcription
   was never set (today it pre-selects the first connection; the box is off, so nothing changes on save
   unless the admin saves, which then stores nothing)
4. Connections tab (`apps/web/app/bots/connections/connections.tsx`, `aiErrorText` in
   `apps/web/lib/ai.ts`) - the 409 text lists what holds the connection, e.g.
   "Em uso pelos agentes Vendas (Loja A) e Suporte (Loja B) e pela transcrição de áudio de Loja C.
   Troque a conexão antes de excluir."; more than the listed names ends with "e mais N"
5. Audit sentence (`apps/web/lib/accounts.ts`) - `transcription.update` with `cleared` reads
   "<who> limpou a conexão da transcrição de áudio"

**Changes underneath**

| Front       | What changes                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------- |
| domain      | a switched-off transcription setting no longer holds its connection                               |
| stored data | switched-off `ai_transcription` rows are deleted when their connection is deleted or cleared      |
| readers     | `GET /companies/:id/transcription` already answers `connectionId: null` for a company with no row |

## Criteria

1. WHEN a master deletes a connection that no agent uses and that only switched-off transcription
   settings name THEN the api SHALL answer 204, delete those settings and the connection, and write
   one `transcription.update` audit row per company (`cleared: true`) and one `ai_connection.delete`.
2. WHEN a company's transcription is on with the connection THEN the delete SHALL answer 409
   `connection_in_use` with `transcriptions` (total) and `companies` (names, at most 10), and
   nothing SHALL change.
3. WHEN agents use the connection THEN the delete SHALL answer 409 `connection_in_use` with
   `agents` (total) and `agentNames` (`{name, company}`, at most 10, by company then agent name),
   and nothing SHALL change, switched-off transcription rows included.
4. WHEN both hold it THEN the 409 SHALL carry both lists.
5. The names SHALL come from rows visible in the caller's tenant scope; a FK refusal from a row
   outside it SHALL answer 409 `connection_in_use` with `hidden: true`.
6. WHEN a transcription job for a company whose setting was cleared runs THEN it SHALL fail as
   `transcription_off` (unchanged behaviour, now tested for a missing row).
7. WHEN a company admin saves the transcription tab with "Nenhuma" and the box off THEN the row
   SHALL be deleted, `GET` SHALL answer `enabled: false, connectionId: null`, and one audit row
   with `cleared: true` SHALL be written; saving "Nenhuma" again SHALL write nothing.
8. WHEN the box is ticked with "Nenhuma" the panel SHALL pick the first connection; the api keeps
   refusing `enabled: true` without a connection (`connection_required`).
9. The connections tab SHALL show the 409 as a sentence naming the agents (with their company) and
   the companies, ending "Troque a conexão antes de excluir."; with `hidden` it SHALL say the
   connection is still used in an archived company.
10. Regression: after switching transcription off, deleting the connection succeeds (Renato's case).

A paragraph line so Biome keeps the numbering.

11. WHEN a transcription save and a delete of its connection run at the same time THEN the delete
    SHALL either see the save's result (and refuse with the company's name when it switched
    transcription on) or the save SHALL answer 404 `connection_not_found`; neither SHALL write an
    audit row for a change that did not happen.

## Side effects

| Item              | Applies? | Where                                                                                                            |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| Audit sentence    | yes      | `transcription.update` `cleared` (Shape 5), `apps/web/test/audit-sentences.test.ts`                              |
| Access            | yes      | unchanged roles; names only from the caller's scope (criterion 5); api test with two companies                   |
| Error texts       | yes      | richer `connection_in_use` text (criterion 9); no new code                                                       |
| Screen or control | yes      | "Nenhuma" option on the transcription tab (criterion 7, 8); e2e not needed beyond unit tests                     |
| Copy              | yes      | Portuguese, same words as the panel ("conexão", "agente", "transcrição de áudio")                                |
| Migration         | no       | no schema change                                                                                                 |
| Queue or job      | no       | job behaviour unchanged (criterion 6)                                                                            |
| Realtime          | no       | screens reload after their own action                                                                            |
| Decisions         | yes      | AD-061 line in `docs/decisions.md` and STATE                                                                     |
| Docs              | yes      | 27-audio-transcription door 1 note, `packages/db/AGENTS.md` if it lists the rule, README transcription paragraph |
| Deploy            | yes      | the `main` run after the merge                                                                                   |

## Tests

- `packages/db/test/transcription.test.ts`: switched-off setting is cleared on delete (criteria 1, 10),
  enabled refuses with names and changes nothing (2), clearing with null deletes the row and audits
  once (7), a job after clearing fails `transcription_off` (6).
- `packages/db/test/ai.test.ts` (or the agents test file): agents refusal lists names by company and
  keeps switched-off transcription rows (3, 4).
- `apps/api/test/ai-api.test.ts`: the 409 body over HTTP (agents names; existing test updated).
- `apps/web/test/ai.test.ts` (or nearest): `aiErrorText('connection_in_use', ...)` sentences,
  including "e mais N" and `hidden` (9); `apps/web/test/audit-sentences.test.ts` for `cleared`.
