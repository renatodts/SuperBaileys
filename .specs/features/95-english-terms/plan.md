# English everywhere in the repository

## Problem

The repository's language is English (AD-041), but Portuguese written before the rule is still there: the ids and arguments of the AI agents'
tools, about 320 code comments and 90 test names that quote the panel in Portuguese, and about 120 markdown files. Evidence: Renato's backlog
item `ptterms-refactor` (2026-12-21), joined with his item "rename the internal tools to English" by the Ingest he applied. AD-041 said the tool
ids "are never renamed"; that newer item overrides it.

When this ships, a person who reads only English can read every identifier, comment, test name and document, and the agents' tools have English
names. Nothing a user, a customer or a bot's author sees changes.

## Must never

| Must never                                                                         | Mechanism                                                                                                       | Criterion |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------- |
| An agent loses a tool, or a switched-off or hidden tool comes back                 | stored ids are read through one map from old to new, in every reader, whatever the row holds                    | 2, 3      |
| The old worker, beside the new api, ignores a switch or drops a tool               | this version still writes the old ids at rest (door 3), so both read every row                                  | 5         |
| A planned write of a turn (AD-072) stored by the old worker is lost                | the deferred write's tool id and arguments go through the same map                                              | 4         |
| A route's field `summary` or `resumo` loses its value, or becomes the AI's summary | arguments of `route_*` and `mcp_*` calls are never mapped; the AI's summary has a name no field can have        | 7         |
| Text of a user, a customer or a prompt changes meaning                             | catalogs, prompt sentences, bot defaults and CSV columns are out of scope; only names inside the prompts change | 1, 9      |
| A customer's route or variable collides with a new name                            | the built-in route tool leaves the `route_` namespace                                                           | 7         |

## Shape

1. `packages/bot-engine/src/tool-names.ts` (new): old -> new ids and arguments, `currentToolId(s)`, `storedToolId`, `currentArgs`, `currentCall`. The only file with the old names
2. `tools.ts`, `ai.ts`, `deal.ts`, `deal-data.ts`, `builder.ts`, `follow-up.ts` (exist): the English names, in the specs and in the sentences that cite them
3. `packages/db/src/schema.ts` (exists): a custom column type decodes on read and encodes on write `ai_agents.tools` and `ai_settings.disabled_tools`; the same functions around `agency_ai_hidden.ref` of kind `tool`. Deferred writes (`tool`, `args`, `offered`), builder drafts and `before` snapshots are mapped where they are read
4. The model's answer (`packages/ai` loop caller) is normalised once, before the loop looks at names
5. comments, test names, code identifiers, docs and `.specs/` in English
6. `scripts/docs` (exists): `docs:check` refuses Portuguese in comments, test names and markdown

## Landing

| One-way door | Literal shape                                                                                                                                                                                                                                                                                                                                  | Alternative rejected                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Tool ids  | `read_contact`, `save_field`, `add_tag`, `remove_tag`, `create_deal`, `move_deal`, `internal_note`, `suggest_tag`, `date_time`, `calculator`, `read_page`, `search_knowledge`, `search_web`; not stored: `load_skill`, `register_deal`, `hand_off` (was in the `route_` namespace, where it could meet a route), `view_item`, `ask`, `propose` | keeping ids and renaming only code constants: the item asks for the tools' names                                                                                                                  |
| 2. Arguments | `field`, `value`, `tag`, `title`, `stage`, `deal`, `pipeline`, `text`, `reason`, `expression`, `query`, `name`, `owner`, `close_on`, `field_<key>`; the summary of a route is `Summary` (`VAR_NAME` has no capitals, so no field meets it); the builder's JSON keys likewise                                                                   |                                                                                                                                                                                                   |
| 3. At rest   | the old ids stay in the database in this version; a SQL migration and the end of the encoding go in the version after the next production tag (AD-085: add in one version, remove in a later one)                                                                                                                                              | a migration now: it runs before the old worker stops, whose tools would disappear and whose switched-off tools would come back; an announcement with 503 answers: more machinery for the same end |

## Delivery

Three pull requests: (1) the tools (S1, S2); (2) code texts, `docs/`, the `AGENTS.md` files and the guard, which skips `.specs/`; (3) the `.specs/` history, language only (decisions, numbers, dates, file names and links stay; quotes of Renato are translated and marked so), which removes the skip. The first adds the backlog item of the last step: the migration of door 3 and the end of the old names, in the version after the next production tag. The final UX review of the panel waits for the second.

## Criteria

### S1: the tools' names (P1)

1. Every tool, argument and builder key the model gets SHALL have the names of doors 1 and 2; descriptions and prompt sentences stay Portuguese and cite the new names.
2. WHEN an agent, the instance settings or an agency's hidden list holds an old id THEN reading it SHALL give the new one, so the same tools are offered as before.
3. The api SHALL accept old ids, or old and new mixed, from a panel or a builder draft opened before the change: mapped, with both names of one tool counted once, then validated (a true repeat is still refused) (agents, both testers, settings, hidden items, builder apply). A draft that keeps a tool disabled since is not refused as if it added it.
4. WHEN a deferred write holds an old tool id, old arguments and old offered ids THEN it SHALL be committed as the new tool.
5. Every write of these columns (create, edit, rename, duplicate, builder apply and undo, settings, hidden items) SHALL keep the old ids at rest, so an old worker reads them; a row with new ids is read the same.
6. An undo of a builder apply made before the change SHALL still work.
7. The built-in handover tool SHALL be `hand_off`; a flow with a route of any name valid today keeps working, reserved route names stay, and so do the stored and returned `route: 'atendente'` and `sem_decisao`. A route with fields named `summary` and `resumo` keeps both values.
8. IF the model calls a tool, the handover included, by its old name, because an agent's own instructions cite it, THEN the call SHALL run as the new one when that tool is offered.
9. `{{nome}}`, `crm.fields` value `nome` (the same name as the variable), stored history texts, default handoff keywords and stage names SHALL stay.

### S2: the panel (P1)

10. The panel SHALL show the same labels and simulated results as before, in both languages.

### S3: texts of the repository (P1)

11. Comments, test names and code identifiers SHALL be English; a panel text is cited by its English catalog text (identifiers are checked in the review). Test data that plays a Brazilian company stays.
12. Every markdown file SHALL be English, `.specs/` included; meaning, criteria numbers and file names stay.

### S4: the guard (P1)

13. `pnpm docs:check` SHALL fail on a Portuguese word in a TypeScript comment or test name (read with the TypeScript scanner), a CSS, YAML or shell comment, or a markdown file, naming file and line. It looks for accented words and a fixed list of words that are not English; names of places and people and the documented product tokens are allowed.

## Out of scope

| Excluded                                                         | Why                                     |
| ---------------------------------------------------------------- | --------------------------------------- |
| panel catalogs, customer messages, prompt sentences, tool labels | product content (AD-041, AD-084)        |
| instructions, skills and flows people wrote                      | theirs; criterion 8 covers a cited name |
| test data in Portuguese                                          | it plays the product's real content     |
| names of tables and columns                                      | already English                         |

## Side effects

| Item         | Applies? | Where                                                                                                    |
| ------------ | -------- | -------------------------------------------------------------------------------------------------------- |
| Migration    | no       | 5: the ids at rest do not change in this version                                                         |
| Copy         | yes      | 10; no text changes                                                                                      |
| Contact data | existing | the AI recipients list reads tool ids (2)                                                                |
| Decisions    | yes      | a new AD amends AD-036, AD-038, AD-041, AD-051, AD-053, AD-065, AD-107                                   |
| Docs         | yes      | `packages/bot-engine/AGENTS.md`, `docs/architecture.md`, `docs/decisions.md`, `docs/docs-maintenance.md` |

**Side effects check:** pull request 1 matches the table: `pnpm generate` finds no schema change, no panel text changed but one (the internal note of an action not applied names the tool by its label, no longer by its id), AD-115 amends the decisions listed (and AD-083), and the recipients list of `privacy-requests.ts` reads ids through the column type.

**Docs check:** pull request 1 updated `packages/bot-engine/AGENTS.md`, `docs/decisions.md` and `.specs/STATE.md`; `docs/architecture.md` names no tool, so it stays.

**Docs check:** pull request 2 updated `docs/docs-maintenance.md` (what the check enforces), `docs/store-contract.md` (addresses of the simulated store), and the panel texts that `docs/` and the `AGENTS.md` files quoted. The migration `0037` keeps its comment: an applied migration never changes.

**Break round (2026-12-23):** 11 findings, none critical. Taken: ids stay at rest in this version (1, 2, 8), route fields apart (3), one normalisation of the model's answer (4), deferred `offered` (5), map then dedupe then validate (6), builder both sides (7), guard by word list (9), stored route names stay (10), identifiers by review (11).

**No MCP tools of our own:** the platform is only a client of other people's MCP servers (AD-052); their tools keep the names their servers give, behind the prefix `mcp_`. The internal tools the item means are the agents', the flow steps' and the builder's.

**Approved by proxy under Renato's standing authorization of 2026-12-20** (2026-12-23), with six conditions, all in the text above: staged conversion with its backlog item, tests of 2 to 8, three pull requests, history in language only, the MCP note, and a guard whose word list is narrowed rather than delaying the merge.

**Docs check:** pull request 3 updated `docs/docs-maintenance.md` (the check reads `.specs/` too; its older quotes are translations).
