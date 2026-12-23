# AI agents follow the global default of each tool

Approved by proxy under Renato's standing authorization of 2026-12-20 (with changes, included below; break-the-plan round done in the same reading).

## Problem

Renato turned the default tools on in Settings › AI and every one still showed off on the agent's page (2026-12-23, with a screenshot).
Today the installation's switch only says whether an agent _may_ use a tool; each agent starts with everything off. He asked (translated):
"make it explicit that each tool follows the global default, and start with the global one; if I force it, on or off, it goes back to the switch plus a
'use default' button. When using the default, show Using the global default (Edit button), and Enabled or Disabled. Also add the CRM and sales tools to the
global. In the sections with other globals, like global Skills and global MCPs, leave a display-only list, only when there is something global, of what is
enabled, so nobody has to go to the global page to know (unless it is hidden from users, admins, etc.)."

## Must never

| Must never                                                                                         | Mechanism                                                                                | Criterion |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------- |
| An agent of today starts to write to contacts or deals by this version                             | the CRM defaults are a positive list that starts empty                                   | 2         |
| An agent of today loses a tool it has                                                              | what is ticked today is "forced on"                                                      | 3         |
| A tool the installation had switched off comes back on some agent                                  | the migration drops those ticks, so the agents follow the default, which is off          | 3         |
| A group conversation gets a CRM tool through the default                                           | the group filter runs on the resolved list                                               | 4         |
| A tool the agency hid, or a search with no provider, is offered through the default or a forced on | `offeredTools` filters after resolving                                                   | 4         |
| The privacy report misses a recipient (page reader, web search) used through the default           | `recipientsOf` resolves each agent                                                       | 5         |
| The bot builder pins every tool it did not touch                                                   | it reads and proposes resolved lists; only a tool whose resolved value changes is forced | 6         |
| A global item hidden by the agency shows to a company admin                                        | lists come from the api, which already leaves it out                                     | 9         |

## Shape

A tool of an agent has three states: forced on (`ai_agents.tools`, exists), forced off (`ai_agents.tools_off`, new), or in neither: it follows the installation.
One pure function in `packages/bot-engine/src/tools.ts` resolves it (`resolveTools(choice, defaults)`), and `chooseTools(wanted, choice, defaults)` does the way back for the builder.

## Landing

| One-way door    | Literal shape                                                                                                                                                                                                                                                | Alternative rejected                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| 1. Agent        | `ai_agents.tools_off text[] not null default '{}'` (ids at rest as `tools`, AD-115); `GET`/`PATCH /ai-agents` and the test chat gain `toolsOff?`; a patch with only `tools` takes those ids out of `toolsOff`; an id in both is 400 `invalid_tools`          | one jsonb map: the worker of the version before reads `tools`                    |
| 2. Installation | `ai_settings.crm_tools text[] not null default '{}'` = CRM tools on by default; `disabled_tools` keeps its shape and now means "off by default"; `GET`/`PATCH /admin/ai` gain `crmTools?`; `GET /ai-tools` and `GET /agency-ai-hidden/tools` gain `globalOn` | CRM ids in `disabled_tools`: a save by the version before would turn them all on |
| 3. Meaning      | the installation's switch is a default, no longer a ban: an agent may force a tool on. The bans left are the agency's hide and web search without a provider                                                                                                 | keeping the ban: "force on" would not work, which is what was asked              |

Going back a version stays possible: it reads `tools` alone, so the agents have what was forced on.

## Criteria

1. A tool in neither list SHALL be on when the installation has it on by default, else off; this is what the turn, the test chat and the page use. A forced-on tool also runs, not only is offered.
2. The CRM and sales tools SHALL have a global default in Settings › AI › Tools, all off after the migration and on a new installation; the default tools stay on.
3. After the migration an agent SHALL keep each tool it had ticked and could use; a ticked tool that the installation had off, and every tool not ticked, follow the default.
   So the default tools that are on globally turn on in the agents of today: this is the request, "start with the global one".
4. Hidden, without a provider, auto-fill off, no document, and groups (no CRM) SHALL win over both the default and a forced on.
5. The recipients of the privacy page SHALL count the tools an agent has through the default.
6. The bot builder SHALL show the model and the preview what an agent really has; applying changes only the tools whose value changes, a tool that goes back to the default's
   value follows it again, and undo brings the exact choice back. A new agent starts from the defaults; a tool the agency hid is not shown to the model, its stored choice is
   kept; the warning about no documents appears only when the draft itself turns the search on. Undoing an apply older than this change never forces on a tool that is off by default.
7. On the agent's page a tool that follows SHALL show "Enabled" or "Disabled", its name, its line, "Using the global default" and an "Edit" button, no switch. "Edit" turns it into
   the switch with the same value, plus "Use default", which goes back. Nothing is stored before Save. A tool that can't be used shows Disabled with its reason and no "Edit".
   Focus goes to the switch after Edit and to Edit after Use default. The pickers of fields, tags and deal data show by the resolved value.
8. "Default tools" of the agency (Bots) SHALL say for each tool whether it is enabled or disabled by the global default.
9. On the agent's page global skills and global MCP servers SHALL be a display-only list, apart from the company's, only when there is one that is not hidden by the agency (masters too): name and one
   state, "In use" or "Available"; an MCP server says how many of its tools are in use, or why it can't be used. One "Edit" on the group turns its rows into the switches of today. A global item stays a choice of each agent: nothing turns on by itself.
10. The panel SHALL say MCP wherever it says only server for an MCP server, in both languages, and the agent's card SHALL explain the data it sends and when a tool runs only once there is a
    server, or a tool that writes, to explain (asked by Renato while this was built: "if it never mentions MCP, people won't understand add server", translated).
11. Duplicating an agent copies `tools_off`; the audit of the settings names the CRM defaults.

## Out

A global default for skills and MCP tools (the request asks for a list there); hiding CRM tools by agency.

## Side effects

| Item            | Applies?                                     | Where      |
| --------------- | -------------------------------------------- | ---------- |
| Audit sentence  | same actions, `detail` gains `crmTools`      | 11         |
| Migration       | two additive columns, one data change        | doors 1, 2 |
| Screen, Copy    | both catalogs, both sizes                    | 7, 8, 9    |
| Contact data    | recipients list                              | 5          |
| Docs, Decisions | AD-120, amends AD-038 and AD-051; user guide |            |

## Slices

S1 rules, database, api, builder. S2 screens. One merge.

**Side effects check:** Audit sentence, Migration, Screen, Copy, Contact data, Docs, Decisions - recipients of contact data resolved through the default; the builder pinned defaults, fixed.
**Docs check:** user guide, decisions index, STATE, AGENTS of bot-engine, db, api and web, privacy, architecture - the user guide and bot-engine's AGENTS.md changed; the rest was not false.

## Settings of the agents (Renato, 2026-12-23)

"It isn't clear that the tool must be on in the agent; better a Settings modal that explains it" (translated).

12. Bots › AI agents has a **Settings** button. Its dialog holds the company's "AI autofill" (34, criterion 9)
    and lists the agents: which can fill contacts, and what the others lack. The switch acts on `save_field`,
    `add_tag`, `remove_tag` and `suggest_tag` only.
13. A tool that is on with no field or tag picked changes nothing: `GET /ai-agents` says it
    (`autofillTools`, `autofillMissing`), the dialog and the agent's page too.
14. With the switch off, the agent's tools tab says so once and marks the tools without effect.
15. `/bots/tools` is only what the agency offers, so only masters have that tab (amends AD-116).
