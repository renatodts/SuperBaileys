# Agency default tools panel on Bots › AI connections, plus two copy fixes

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions 1. panel helper line follows the new Copy rule; 2. where a hidden tool shows unavailable on the agent page, masters get a link to Bots › AI connections; 3. audit all default tools' descriptions against the copy rule; 4. each checkbox saves on click with a pending state, and on failure stays as it was with an error." - conditions carried by criteria 2, 4, 5 and the panel text - Approved by proxy under Renato's standing authorization of 2026-12-20
**Review:** fresh reviewer sub-agent on the branch diff against `origin/main` (da5777c); verdict: not ready, 2 medium, 3 low, 2 nits (see `review.md`)
**Fix pass:** done - e2e clicks and waits instead of `check()`, restores the agency's list in `finally`; the panel shows the installation's reason (`getHiddenTools` moved to `packages/db/src/ai-tools.ts`, beside `unavailableReason`); load error through `ErrorLine`. Findings 4 and 5 left (reasons in `review.md`)
**Side effects check:** all rows walked against the diff - applied: access (new route 403 for non-masters, api test), screen or control (panel with loading, error and saving states; agent page link; e2e at both sizes), copy (Portuguese; descriptions follow the new Copy rule), docs; no audit, table, queue, env, log, dependency or WhatsApp change. Gap found and fixed: the panel ignored the installation's reason
**Docs check:** re-read README Bots and AI, `apps/web/AGENTS.md`, `packages/db/AGENTS.md`, `apps/api/AGENTS.md`, `.specs/ui-guidelines.md` - README says where each hide lives, ui-guidelines gained `## Copy`, 35 plan criterion 25 notes the move; AGENTS.md files still true

## Problem

35-mcp-servers criterion 25 let an agency master hide a default tool (date and time, calculator,
read page, web search, knowledge search) for the whole agency, but put the control ("hide from the
agency" / "show to the agency") inside each agent's edit page, under the agent's tool list. Renato
asked on 2026-12-21 what that option does and said an agency-wide setting does not belong on each
agent's page: it should be in a global panel. Global MCP servers and global skills already have
their hide control on their own lists (Bots › MCPs, Bots › Skills); only default tools are stuck
on the agent page.

In the same message thread Renato asked for two copy changes:

- the knowledge search tool's one-line description drops its parenthesis that says it needs at
  least one document;
- the UI guidelines gain a copy rule: descriptions are for the user, guide them in general terms,
  and do not explain the product's internal rules.

## Shape

- New read route `GET /agency-ai-hidden/tools` (masters only, no company needed): the default
  tools with label, description and the agency's hidden flag. Rule in `packages/db/src/ai-mcp.ts`
  (`getHiddenTools`). Writes keep using `PUT /agency-ai-hidden`.
- Bots › AI connections (masters only, already the agency's AI settings page) gains a section
  "Default tools" with one checkbox per default tool (checked = offered to the agency's agents).
- The agent page loses the hide button. A hidden tool still shows there as unavailable with the
  existing reason ("hidden by the agency").
- Copy: `TOOLS.buscar_na_base.about` loses the parenthesis; `.specs/ui-guidelines.md` gains a
  `## Copy` section.

## Criteria

1. WHEN a master opens Bots › AI connections THEN a "Default tools" section SHALL list every default
   tool with a checkbox, checked unless the agency hid it.
2. WHEN the master unticks a tool THEN it SHALL be hidden for the whole agency (same effect as
   35 criterion 25) and stay unticked after a reload; ticking it again SHALL show it again. The
   box SHALL change only after the api answered OK, be disabled while saving, and on a failure
   stay as it was with an error line.
3. WHEN a non-master calls `GET /agency-ai-hidden/tools` THEN the api SHALL answer 403.
4. The agent edit page SHALL no longer show a hide or show control for default tools; a hidden
   tool SHALL show the existing reason and, for masters, a link to Bots › AI connections.
5. The knowledge search tool's description SHALL read without the parenthesis about documents,
   and the other default tools' descriptions SHALL say what the tool is for, without internal
   limits (calculator operators, read page's link rule, web search's result count).
6. `.specs/ui-guidelines.md` SHALL state the copy rule for descriptions.

## Side effects

| Item              | Applies? | Where                                                                             |
| ----------------- | -------- | --------------------------------------------------------------------------------- |
| Access            | yes      | criterion 3; api test                                                             |
| Screen or control | yes      | criteria 1, 2, 4; e2e `mcp.spec.ts` at both sizes; loading and error states shown |
| Copy              | yes      | criteria 5, 6                                                                     |
| Audit sentence    | no       | writes reuse `agency_ai_hidden.update`                                            |
| Docs              | yes      | README Bots and AI note, 35 plan criterion 25 note                                |
| Others            | no       | no table, queue, env var, log, dependency or WhatsApp change                      |

## Tests

- db: `getHiddenTools` lists default tools only, with the hidden flag.
- api: 403 for a non-master; a master gets labels and flags.
- e2e: master unticks Calculator on Bots › AI connections, reloads, ticks it again.
