# packages/bot-engine

Pure bot logic with no IO: the flow JSON contract and its validation, flow execution, business
hours, the "Chat com IA" prompt and answer reading, and the AI tool catalog. The worker and the
editor's Test chat (api) run the same code, so a test here covers both.

## Entry files

- `src/flow.ts` - flow JSON v1 and v2 (`flowSchema`, `checkFlow`)
- `src/run.ts` - pure execution of a flow step by step; `visited` lists the steps a turn ran (AD-063); `state.departmentId` is the department the conversation waits in if the run ends now, `withStepDepartment` reads it again from the flow (AD-094); `state.departmentBot` marks that the `department` step chose it, so that department's bot may start (AD-095); `state.loop` finds a flow going round: a message is said once and the AI then waits for the customer (AD-136)
- `src/trace.ts` - what "Test" records of each step, and hiding secrets in it by name and by value (AD-135). The web imports it: keep it free of runtime imports
- `src/currency.ts` - the currencies, as customers and models write and read them (AD-121); the panel's list is `apps/web/lib/i18n/currency.ts`
- `src/field-text.ts` - the two text forms of a field value: stored and shown (AD-080)
- `src/variables.ts` - the variables in a flow's texts, what each step can use and which are missing (AD-118). The web imports it: keep it free of runtime imports
- `src/http.ts` - the HTTP step: its rules, the request filled with variables, reading the answer (AD-066)
- `src/deal.ts` - the deal step: its rules, the deal its fields make, the money parser, the AI fill's prompt and answer (AD-073); `pickPlace`, the funnel and stage a bot's deal lands in (AD-082); `src/deal-data.ts` - owner, close date and deal fields as arguments of the fill and of the AI's deal tools (AD-107)
- `src/hours.ts` - business hours in the agent's time zone
- `src/ai.ts` - prompt, one tool per route (`route_<name>`), reading the model's answer; `earlierBlock`, what was said before the current service as quotes (AD-134)
- `src/photos.ts` - which photos of a conversation the model sees (AD-096)
- `src/builder.ts` - the bot builder: prompt with aliases, its tools, merging a proposal, the preview (AD-065)
- `src/builder-checks.ts` - faults of a proposal found without a model: blocks nothing reaches, loops with no way out (AD-130)
- `src/builder-review.ts` - texts and tools of the reader that checks a proposal and of the writers of a big request (AD-130)
- `src/follow-up.ts` - which answers announce an action, the notices, the text that leaves the turn (AD-071)
- `src/summary.ts` - the prompt of the summary of a closed service and what is kept of the answer (AD-153)
- `src/reply-check.ts` - which answers are read again before they leave, what the reader is told, the notice of the correction and the texts when it fails (AD-137)
- `src/tools.ts` - tool catalog, `resolveTools` (what an agent has on: forced or by the global default, AD-120), pure tools (date and time, calculator), executor
- `src/products.ts` - the store's products for an agent: search, the text of `search_products`, the rules of `send_product_photo` (AD-150), the list for the check (AD-140); the only place that writes a product as text
- `src/legacy-departments.ts` - the only place with the names departments had as inbox queues: at rest, and between the api and older pages (AD-145)
- `src/tool-names.ts` - the only place with the tools' old names: maps ids at rest, older panels' lists, planned writes and calls (AD-115)
- `src/web-tools.ts` - limits and privacy rules around the read-page and web-search tools
- `src/mcp-tools.ts` - MCP model names, specs, labels, call keys and the texts the model reads (AD-052)

## Rules that bind it

- AD-032 - flow JSON v1, condition branches `yes`/`no`
- AD-036 - flow JSON v2 (`ai`, `bridge`), routes as tools, limits per turn
- AD-038 - tool ids and limits; AD-051 - `internal_note`, `AUTOFILL_TOOLS`; AD-053 - `search_knowledge`; AD-083 - `suggest_tag` only suggests
- AD-041 - route names, tool labels and descriptions the model reads are product text: keep them
- AD-135 - a new step type or output records its reason in `run.ts`, as a code
- AD-115 - tool ids and arguments are English; the database still has the old ids
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/bot-engine test` (no services needed)

## Do not

- Do not import a database, Redis or network client here: callers pass IO in
- Do not change a stored flow JSON shape without a new version that still reads the old one
- Do not rename a tool id without a map from the old one: agents store them, and an older worker reads the rows (AD-115)
