# Remote MCP servers for AI agents: company servers, tools per agent, global servers in Admin › IA

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions 1. Official-server contract test in packages/ai/test (JSON mode, SSE mode, stateful and stateless; initialize, tools/list with nextCursor, tools/call, session id and the 404 re-initialize) - if it fails, door 4 is reopened. 2. Q11 change: failed -> ok on a successful call of a company server, tested, no write when already ok. 3. Guard tests: a company host resolving to 127.0.0.1 or 10.x refused with no request sent; a company URL naming an AI_PRIVATE_HOSTS host refused at save while the same URL as a global server is accepted; a 3xx is mcp_redirect, never followed. 4. Redaction test: a header value echoed in the server's error body never appears in the stored status, an api response, the audit row or the worker log line. 5. Duplicate-write test: a retried bot-ai job after a mid-call crash sends no second request for the same key and the history still shows the call; other arguments do send a request. 6. Record the decisions: answers in plan.md, AD-052 with the Q4 split, the Q11 change and the door-4 switch from the SDK to a hand-written client as a difference from the design." - conditions carried by criteria 3, 4, 5, 6, 11a, 16a-16b, 22, 30 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** round 1 - critical: 2 - high: 2 - C1 a write MCP call could run twice (retried job, discarded turn, retried timeout) with no trace: write calls are recorded in `state.aiMcp` / `aiActions` with their own `bot_tools` event before the request, a same-key call in the run is not repeated, a timeout tells the model not to repeat (criteria 16a-16c, Must never row); C2 a URL change kept the stored headers and sent them to the new host: values dropped on a scheme/host/port change unless resent (criterion 10a); H1 the runtime role cannot write global server rows and a status write inside `applyAiTurn` would abort the turn: status is stamped in its own transaction after the call, for company servers only (Shape step 6); H2 one company could spend a global server's shared key: per-company daily limit per global server (criterion 24a), and global servers' tools are always simulated in Testar (criterion 20)

## Problem

An AI agent of a company can use only the tools this product ships (AD-038, AD-051): CRM and sales
tools, date and time, calculator, read a page, web search, skills. A store that keeps its stock,
orders or agenda in its own system has no way to let the agent look them up: asked "tem o X2 em
estoque?" the agent guesses or hands off, and an attendant answers what the store's system already
knows. The phase-2 design (https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h, approved by proxy,
AD-035 item 4) names the answer: "Um servidor MCP remoto (HTTP) da empresa, como estoque ou agenda.
Cada agente escolhe quais ferramentas dele pode usar", a "Bots › MCPs" tab with "URL HTTPS,
cabeçalhos (cifrados), Descobrir ferramentas, status da última chamada", and "Admin › IA ganha MCPs
globais, que cada agência pode usar sem cadastrar de novo". AD-038 left "agencies hiding global
skills or default tools" to this feature. Renato's backlog item `mcp` (state `na_fila`, ingest
2026-12-20): "MCP remoto por empresa, ferramentas liberadas por agente, MCPs globais publicados no
Admin › IA", depending on the SSRF guard fixes of 21-ai-review-fixes (merged 0647a33, NAT64 and
IPv4-compatible IPv6 blocked). Evidence of today: no table, route or screen mentions MCP
(`grep -rni mcp packages apps` finds only comments), `createToolExecutor`
(`packages/bot-engine/src/tools.ts`) answers "ferramenta indisponível" for any name outside
`TOOL_IDS` and `carregar_skill`.

When this ships: a company admin opens Bots › MCPs, adds a server (name, HTTPS URL, up to five
headers such as `Authorization`, stored encrypted and never shown again), presses "Descobrir
ferramentas" and sees the server's tools; on an AI agent page they tick which of those tools the
agent may use; in a real WhatsApp conversation the agent calls them during its turn and the
history shows which ones it used; "Testar" shows each MCP call and its result. The super-admin
publishes global servers in Admin › IA that every company's agents may tick, and an agency master
may hide a global server, a global skill or a default tool for the whole agency.

## Must never

| Must never | Mechanism | Criterion |
| --- | --- | --- |
| An MCP URL reaches the instance's internal network (Postgres, Redis, S3, api, LiteLLM, cloud metadata) | the URL rule and the connect-time guard of AD-034 (`normalizeBaseUrl`, `guardedLookup`, `assertHostAllowed`); a company server gets an EMPTY private-host list, so no `AI_PRIVATE_HOSTS` host is reachable from a company admin's URL; only a global server (super-admin) may use an `AI_PRIVATE_HOSTS` host; redirects are never followed | 3, 4, 31 |
| A server's header values (API keys) reach a log, a prompt, a tool result, an api response, the audit log or the browser | AES-256-GCM like AD-034 (HKDF info `mcp_servers/v1`, AAD per row and table); responses carry header names and the last 4 characters only; error text from the server is redacted of every header value before anything stores or shows it; the worker logs server id, tool name and code only | 5, 6, 22 |
| An agent calls an MCP tool nobody ticked for it, or a tool of another company's server | the turn offers only `ai_agent_mcp_tools` rows of that agent whose server is the agent's company's or a global server not hidden by the agency; the executor refuses a name not offered in that turn; a server row is read under the conversation's tenant (forced RLS) | 12, 13, 14 |
| An MCP tool runs after an attendant took the conversation, the bot was switched off, or the customer sent a newer message | before each MCP call the executor re-reads the turn (`turnIsCurrent`: owner `bot`, same run and turn, `bot_off = false`, contact not "Não usar bot"); when it fails the call is not made and the turn stops and is discarded | 16 |
| "Testar" triggers a side effect on the company's real system | in "Testar" a company server's tool runs for real only when the server marked it `readOnlyHint: true`; every other MCP tool, and every global server's tool (its hint comes from a third party), answers a simulated result and the test lists it as simulated | 20 |
| A slow or huge MCP server stalls the worker or fills the context | 15 s per call (initialize included), at most 1 MB read per response, at most 8,000 characters of tool result given to the model (`TOOL_RESULT_MAX`), MCP calls count in the 8 tool calls and 60 s of a turn (AD-038) | 15, 17 |
| A hidden or deleted global item still reaches an agency's agents | hiding is read per turn (`agency_ai_hidden`); a deleted server or tool drops its agent picks (cascade); a ticked tool that the server no longer lists stays ticked, is not offered and the agent page says why | 10, 25, 27 |
| MCP tools run in a group conversation | group turns get no MCP tools, like the CRM tools (AD-044) | 18 |
| A company admin's server is shown to another company, or its URL to another agency | company servers are RLS rows of the company; global servers show their URL only to the super-admin | 7, 26 |
| An MCP call that may change the company's system runs twice (a retried job, a restarted worker, a discarded turn followed by a new one, a timeout the model retries), or runs with no trace | a tool not marked `readOnlyHint` is a write call: before it, one transaction with the turn checks appends `{turn, key, label, status: started}` to `bot_runs.state.aiMcp` (key = sha256 of server, tool and arguments) and writes a `bot_tools` history event at once; a second call with the same key in the same run answers the saved result (or "pode já ter sido feita") without a request; after it, the entry gets `ok` or `failed`; every write call is also appended to `state.aiActions`, so later turns' prompt lists it (AD-038 criterion 17a); a timeout of a write call tells the model not to repeat it | 16a, 16b, 16c |
| Changing a server's URL sends its stored secret headers to the new host | when the scheme, host or port of the URL changes, every stored header value is dropped unless the same request sends a new value for it (as AD-034 criterion 34 does for AI keys) | 10a |
| One company spends a global server's shared key or rate limit for every agency | calls to a global server count per company per UTC day (`daily_per_company`, default 200, 0 blocks, set per server by the super-admin), Redis counter checked before the request; past it the tool answers `erro: limite diário deste servidor atingido` | 24a |
| A tool description or result takes over the agent | tool results enter as `tool` messages; the system prompt already says tool results are data (AD-038); the tool's description is prefixed with the server name and cut to 1,000 characters | 11 |

## External behavior

| Behavior relied on | Verified by | Evidence |
| --- | --- | --- |
| Streamable HTTP (protocol 2025-03-26 to 2025-11-25): every JSON-RPC message is a POST with `Accept: application/json, text/event-stream`; a request is answered with `application/json` (one object) or `text/event-stream` (an SSE stream whose events may hold notifications or requests before the response); a notification is answered 202 | doc | https://modelcontextprotocol.io/specification/2025-11-25/basic/transports (read 2026-12-21) "The client MUST support both these cases" |
| A 2025 server may answer the `initialize` response with an `MCP-Session-Id` header that the client must send on every later request; a 404 to a request with the session id means the session ended and a new `initialize` is due; `MCP-Protocol-Version: <negotiated>` goes on every request after `initialize`; DELETE ends a session (405 allowed) | doc | same page, "Session Management" and "Protocol Version Header" |
| The official TypeScript SDK server (`@modelcontextprotocol/server` 2.6.0, 2026-12-17, latest) speaks protocol 2025-11-25 and answers `initialize`, `tools/list` (with `nextCursor`), `tools/call` (`content[]`, `isError`) in both JSON and SSE response modes, stateful and stateless | sandbox | to be run in S1 as a contract test: the SDK's `LATEST_PROTOCOL_VERSION = '2025-11-25'`, `SUPPORTED_PROTOCOL_VERSIONS` 2025-11-25 down to 2024-10-07 (read from its dist, 2026-12-21); the test in `packages/ai/test` starts it in-process |
| Protocol 2026-07-28 removes `initialize` and sessions; a 2026-07-28-only server answers an `initialize` with 400 `UnsupportedProtocolVersion` or 404 `-32601`; a server MAY keep supporting older versions | doc | https://modelcontextprotocol.io/specification/2026-07-28/changelog.md and .../basic/transports/streamable-http.md "Backward Compatibility" (read 2026-12-21); such a server is shown as `mcp_version` (criterion 8), Out of scope |
| A tool's `annotations.readOnlyHint` is a hint the server sets; it is not enforced by the protocol | doc | https://modelcontextprotocol.io/specification/2025-11-25/server/tools ("annotations ... clients MUST consider tool annotations to be untrusted unless they come from trusted servers"); the company configured the server itself, so the hint is trusted only for the "Testar" choice (criterion 20) |
| An OpenAI-compatible provider accepts a function whose `parameters` is any JSON Schema object (non-strict mode) | doc | https://platform.openai.com/docs/guides/function-calling; LiteLLM forwards tools unchanged (18-ai-tools sandbox 2026-12-20); `$schema` is dropped because some providers refuse it (Gemini OpenAI-compat) - assumption covered by Assumptions row 9 |

## Shape

This reuses the AI turn of 16-ai-step and 18-ai-tools (`prepareAiTurn`, `toolSetup`,
`runToolLoop`, `createToolExecutor`, the `bot_tools` history event, `testExecutor`), the AI
connection guard and cipher scheme of AD-034, the skills pattern for company and global items
(`ai_skills` / `ai_global_skills` / `ai_agent_skills`, Admin › IA routes on the owner pool), and the
agent page's tool section; nothing is duplicated between the worker and the api. The rules that
change an outcome run where vitest reaches: the MCP client (JSON and SSE answers, sessions, limits,
redaction) in `packages/ai` against an in-process official SDK server and fake servers; tool names,
specs and result text in `packages/bot-engine` (pure); server, header, pick, hide and catalog rules
in `packages/db` (`ai-mcp.ts`, new) against the test database; routes in `apps/api` tests.

1. Bots › MCPs (company admin or master) and Admin › IA (super-admin) -> `apps/api` `ai-mcp-routes.ts` (new) -> `ai-mcp.ts` (new) persists `mcp_servers` / `ai_global_mcp_servers` (door 1) with headers encrypted (door 2)
2. "Descobrir ferramentas" -> api -> `@superbaileys/ai` `mcp.ts` (new): `initialize`, `notifications/initialized`, `tools/list` pages, DELETE -> the tool list is cached on the server row (`tools`, `tools_at`, `status`)
3. agent page -> `PATCH /ai-agents/:id` (exists) with `mcpTools` -> `ai_agent_mcp_tools` (door 1); agency master hides a global item -> `agency_ai_hidden` (door 1)
4. customer message -> `bot-ai` job -> `prepareAiTurn` (exists) -> `turnTools` / `toolSetup` (exists) now add the agent's MCP picks whose server is usable and not hidden and whose tool is in the cached list, as specs `mcp_<key>_<tool>` (door 3)
5. worker `processBotAi` (exists) -> `runToolLoop` (exists) -> executor (exists) dispatches an `mcp_` name to the MCP IO: `turnIsCurrent` (new, db) then `mcp.ts` `callTool` with the server's decrypted headers; result text back to the model
6. a write call (no `readOnlyHint`) is recorded before and after it in `bot_runs.state.aiMcp` / `aiActions` with its own `bot_tools` event (`recordMcpCall`, new, db, own transaction); `applyAiTurn` (exists) writes `bot_tools` with the other tools' labels; a failed call of a company server stamps its `status` in its own transaction after the call (`recordMcpStatus`, errors ignored); global servers' status changes only on discovery
7. "Testar" (agent page and flow) -> api (exists) -> same loop; MCP tools with `readOnlyHint: true` run for real, others simulated

```mermaid
flowchart LR
    A["1 Bots › MCPs, Admin › IA"] -->|1| R["api ai-mcp-routes.ts (new)"]
    R -->|1| D["db ai-mcp.ts (new)"]
    D -->|1| S[("mcp_servers, ai_global_mcp_servers (door 1, 2)")]
    R -->|"2 discover"| M["@superbaileys/ai mcp.ts (new)"]
    M -->|"2 initialize, tools/list"| X["MCP server (exists, third party)"]
    G["3 agent page, hide"] -->|"3 PATCH /ai-agents/:id"| P[("ai_agent_mcp_tools, agency_ai_hidden (door 1)")]
    I["4 bot-ai job: processBotAi (exists)"] -->|"4 prepareAiTurn, toolSetup, mcp_<key>_<tool>"| T["db bot-ai.ts / ai-tools.ts (exists)"]
    T -->|4| S
    T -->|4| P
    I -->|"5 runToolLoop"| L["ai loop.ts (exists)"]
    L -->|"5 mcp_ call"| E["bot-engine executor (exists)"]
    E -->|"5 turnIsCurrent"| T
    E -->|"5 tools/call"| M
    I -->|"6 applyAiTurn, status"| T
    K["7 Testar: ai-routes.ts (exists)"] -->|7| L
```

**Changes underneath**

| Front | What changes |
| --- | --- |
| domain | a tool name of a turn can now be `mcp_<key>_<tool>` besides `TOOL_IDS`, `carregar_skill` and `route_*` - who branches on names: `createToolExecutor`, `toolLabel` (history and Testar labels), `toolArgs` (MCP args are not coerced to strings), `isRouteCall` (unchanged, `route_` prefix), the worker's `used` filter (offered names) |
| stored data | new tables and one migration (`0033_mcp_servers.sql` + RLS); `bot_runs.state` gains `aiMcp` (list, absent on old runs = empty); nothing existing is migrated |
| readers | `bot_tools` history line (labels, exists) shows "MCP <server>: <tool>"; Testar tool lines; agent page; Bots tabs; Admin › IA; README Bots section |
| shared code | `toolSetup(tx, companyId, ticked, skills, options)` gains MCP specs - callers (`grep -rn "toolSetup("`): `packages/db/src/bot-ai.ts` `turnTools`, `apps/api/src/ai-routes.ts` agent Testar and flow simulate-ai; `createToolExecutor(deps)` gains an `mcp` dep - callers: `apps/worker/src/bot-ai.ts`, `apps/api/src/ai-tools-exec.ts`; `checkAgentTools` / `updateAiAgent` / `getAiAgent` / `duplicateAiAgent` carry `mcpTools` - callers: `ai-routes.ts` agent routes; `offeredTools` and `agentSkills` / `skillsByIds` drop agency-hidden default tools and global skills - callers: `toolSetup`, `turnTools`, agent Testar |

```mermaid
erDiagram
    companies ||--o{ mcp_servers : "owns"
    mcp_servers ||--o{ ai_agent_mcp_tools : "picked tool"
    ai_global_mcp_servers ||--o{ ai_agent_mcp_tools : "picked tool"
    ai_agents ||--o{ ai_agent_mcp_tools : "may call"
    agencies ||--o{ agency_ai_hidden : "hides global item"
    ai_global_mcp_servers ||--o{ agency_ai_hidden : "hidden"
    ai_global_skills ||--o{ agency_ai_hidden : "hidden"
```

New: `mcp_servers` (company), `ai_global_mcp_servers` (instance), `ai_agent_mcp_tools` (agent ->
exactly one of a company or a global server, plus a tool name), `agency_ai_hidden` (agency -> one
of a global MCP server, a global skill or a default tool id). One-way constraints: server name
unique per company and per instance (door 1); pick unique per agent, server and tool (door 1);
picks cascade on server and agent delete.

States of a server's discovery status (`status`), shown on Bots › MCPs:

```mermaid
stateDiagram-v2
    [*] --> never : created
    never --> ok : discover answered tools
    never --> failed : discover failed (code)
    ok --> failed : discover failed, or a turn's call failed (company servers only)
    failed --> ok : discover answered tools, or a turn's call succeeded (company servers only)
    ok --> never : URL or headers changed (tools kept, marked stale)
    failed --> never : URL or headers changed
```

## Surface

| Route | In | Out | Status | Who |
| --- | --- | --- | --- | --- |
| `GET /mcp-servers?companyId` | - | `{ items: [{id, name, url, headers:[{name, hint}], tools:[{name, title, description, readOnly}], toolsAt, status, statusAt, agents}], globals: [{id, name, tools, hidden}] }` | 200, 401, 403, 404 | company admin of that company or master; attendant 403, other agency 404 |
| `POST /mcp-servers` | `companyId, name, url, headers[{name, value}]` | the item | 201, 400 `invalid_mcp` / `invalid_url` / `blocked_url` / `mcp_limit`, 409 `name_taken`, 401, 403, 404 | same |
| `PATCH /mcp-servers/:id` | `name?, url?, headers?` (a header with no `value` keeps the stored value) | the item | 200, 400, 409, 401, 403, 404 | same |
| `DELETE /mcp-servers/:id` | - | - | 204, 401, 403, 404 | same |
| `POST /mcp-servers/:id/discover` | - | the item with tools and status | 200 (also when the server failed: `status` carries the code), 429 `discover_rate_limited`, 401, 403, 404 | same |
| `GET /admin/ai/mcp`, `POST /admin/ai/mcp`, `PATCH /admin/ai/mcp/:id`, `DELETE /admin/ai/mcp/:id`, `POST /admin/ai/mcp/:id/discover` | as above, no `companyId` | as above, plus `url` and `agents` (count across agencies) | as above, 403 non-super-admin | super-admin only |
| `GET /agency-ai-hidden`, `PUT /agency-ai-hidden` | `{ mcp: id[], skills: id[], tools: DefaultTool[] }` | the same lists | 200, 400 `invalid_hidden`, 403 | agency master; others 403 |
| `PATCH /ai-agents/:id`, `GET /ai-agents/:id` (exist) | `mcpTools: [{serverId, global, tool}]` | same, each with `available` and `reason` | 200, 400 `invalid_mcp_tools`, 401, 403, 404 | company admin or master, as today |
| `POST /ai-agents/test` (exists) | `agent.mcpTools` | `tools[]` lines with MCP labels | 200, 400, 401, 403, 404, 429 | company admin or master, as today |

## Landing

| One-way door | Literal shape | Alternative rejected |
| --- | --- | --- |
| 1. tables | `mcp_servers(id, agency_id, company_id, name, url, headers bytea null, header_names text[], header_hints text[], tools jsonb '[]', tools_at, status text null, status_at, created_at, updated_at)` unique `(company_id, name)`, forced RLS by tenant; `ai_global_mcp_servers(id, name, url, headers, header_names, header_hints, tools, tools_at, status, status_at, daily_per_company integer default 200, ...)` unique `(name)`, no tenant, runtime role SELECT only (like `ai_global_skills`); `ai_agent_mcp_tools(id, agency_id, company_id, agent_id, server_id null, global_server_id null, tool text, created_at)` CHECK exactly one server, unique `(agent_id, server_id, tool)` and `(agent_id, global_server_id, tool)`, FKs cascade; `agency_ai_hidden(agency_id, kind text CHECK in ('mcp','skill','tool'), ref text, created_at)` PK `(agency_id, kind, ref)`, forced RLS by agency | picks as a jsonb column on `ai_agents`: no cascade when a server is deleted, so stale picks would linger and need a sweep |
| 2. header cipher | AES-256-GCM from `APP_SECRET`, HKDF info `mcp_servers/v1`, AAD `mcp_servers:<id>:headers` or `ai_global_mcp_servers:<id>:headers`, plaintext = JSON `[{name, value}]` | the AI connections key (`ai_connections/v1`): one leaked derivation would open both |
| 3. model tool names | `mcp_<key>_<tool>`: `<key>` = first 6 hex of the server id, `g` prefix for a global server (`mcp_g1a2b3c_<tool>`), `<tool>` = the server's tool name with characters outside `[A-Za-z0-9_-]` turned to `_`; a name over 64 characters is not offered (the agent page says why) | the bare server tool name: two servers may both have `search`, and a name could shadow a native tool |
| 4. protocol | protocol version `2025-11-25` sent in `initialize`; answers `2025-11-25`, `2025-06-18`, `2025-03-26` accepted, anything else `mcp_version`; no dependency: a hand-written client over undici and the guard (`@modelcontextprotocol/server` only as a dev dependency for the contract test) | `@modelcontextprotocol/client` 2.6.0 as a runtime dependency: it pulls zod, jose, cross-spawn and eventsource into the worker bundle and calls `fetch` itself, so the guard would hang on its custom-fetch option staying honoured in every code path |

- Nothing else in this change is hard to reverse

## Side effects

| Item | Applies? | Where |
| --- | --- | --- |
| Audit sentence | yes: `mcp_server.create/update/delete`, `ai_global_mcp.create/update/delete`, `agency_ai_hidden.update` | criteria 6, 24, 28 |
| Tenant isolation | yes: `mcp_servers`, `ai_agent_mcp_tools`, `agency_ai_hidden` | criterion 7, `findRlsGaps` |
| Access | yes: every new route | criteria 1, 7, 23, 26 |
| Error texts | yes: `invalid_mcp`, `mcp_limit`, `invalid_mcp_tools`, `invalid_hidden`, `discover_rate_limited`, MCP status codes | criterion 9 |
| Queue or job | no new queue | - |
| Realtime | no: settings screens reload after their own save | - |
| Env var | no: `AI_PRIVATE_HOSTS` and `AI_TIMEOUT_MS` exist | - |
| Migration | yes: additive `0033` | door 1 |
| Screen or control | yes: Bots › MCPs, agent page section, Admin › IA section, master hide controls | criteria 1, 2, 10, 23, 27; e2e |
| Copy | yes: Portuguese labels | all screens |
| Dependency | dev only: `@modelcontextprotocol/server` in `packages/ai` devDependencies | door 4 |
| WhatsApp behaviour | no new send | - |
| Contact data | MCP servers receive what the model passes, possibly contact data, but nothing is stored by us besides `bot_tools` labels | criterion 19 |
| Logs | yes: worker log line with server id, tool, code | criterion 22 |
| Paid service | no | - |
| Docs | README, `docs/architecture.md`, `packages/ai/AGENTS.md`, `packages/db/AGENTS.md`, `docs/decisions.md` | S4 |
| Decisions | AD-052 | S4 |

## Criteria

### S1: a company admin registers an MCP server and discovers its tools (P1)

Bots › MCPs lists the company's servers; adding one and pressing "Descobrir ferramentas" shows its
tools, read from the real server through the guard.

**Acceptance Criteria**

1. WHEN a company admin or a master opens Bots THEN the system SHALL show a tab "MCPs" (`/bots/mcp`) after "Skills", listing the selected company's servers by name with URL, header names, tool count, discovery status and time, and the number of agents that use each; an attendant SHALL NOT see the tab and SHALL get 403 from `GET /mcp-servers`
   - empty company → "Nenhum servidor MCP. Adicione um para o agente consultar sistemas da empresa."
2. WHEN the admin uses "Adicionar servidor" and saves a name (1..60 characters, unique in the company, case ignored), an `https://` URL and 0..5 headers (name a valid HTTP token of 1..100 characters that is not `Host`, `Content-Length`, `Content-Type`, `Accept`, `Mcp-Session-Id`, `MCP-Protocol-Version`, `Connection` or `Transfer-Encoding`; value 1..2,000 visible characters) THEN the system SHALL store it, run a discovery at once and show the tools or the failure
   - duplicate name → 409 `name_taken`; 21st server of the company → 400 `mcp_limit`; header `Authorization` with value `Bearer abc...wxyz` → listed as `Authorization ••••wxyz`
3. IF a company server's URL is not `https:`, has user info, a fragment, more than 500 characters, or a host that is `localhost`, an IP in a blocked range, or a name in `AI_PRIVATE_HOSTS` THEN the system SHALL refuse it with 400 `invalid_url` or `blocked_url`
   - `http://mcp.loja.com/mcp` → `invalid_url`; `https://10.0.0.5/mcp` → `blocked_url`; `https://litellm/mcp` with `AI_PRIVATE_HOSTS=litellm` → `blocked_url`; `https://mcp.loja.com:8443/mcp?x=1` → accepted (port and query allowed)
4. WHEN any MCP request is made THEN the client SHALL resolve the host through `guardedLookup` with the server's private list (empty for a company server), never follow a redirect (a 3xx is failure `mcp_redirect`), and abort after 15 s (`mcp_timeout`)
   - a host whose DNS answers `127.0.0.1` → `blocked_url` at connect time, no request sent
5. WHEN discovery runs THEN the client SHALL POST `initialize` (protocol `2025-11-25`, client info `SuperBaileys`, no capabilities), keep an `MCP-Session-Id` it gets back, send `notifications/initialized`, page `tools/list` by `nextCursor` (at most 5 pages, 100 tools kept), send `MCP-Protocol-Version` on every request after `initialize`, end with a DELETE when a session id was given (its failure ignored), and store each tool's `name`, `title`, `description` (cut to 1,000), `inputSchema` (an object schema of at most 16 KB, else the tool is stored with `unusable: 'schema'`) and `annotations.readOnlyHint`
   - the in-process official SDK server in JSON mode and in SSE mode, stateful and stateless → same tool list; a server answering `Content-Type: text/event-stream` with a notification before the response → the response is used
6. THE system SHALL keep header values only encrypted (door 2): no api response, audit row, log line or stored status carries a value; a status or error text from the server SHALL have every header value replaced by `***` before it is stored or returned
   - a server answering 401 with body "invalid token Bearer abc123" while the header is `Bearer abc123` → status text has `***`
7. THE system SHALL keep a company's servers inside its tenant: another company's admin and another agency's master get 404 on `GET`, `PATCH`, `DELETE` and `discover` of the id
8. IF discovery fails THEN the server's `status` SHALL hold one code and the screen its Portuguese text, the stored tool list SHALL stay as it was
   - HTTP 401/403 → `mcp_unauthorized`; other 4xx/5xx → `mcp_http_<n>` shown as "O servidor respondeu <n>"; `initialize` answered with an error or a protocol version not in `2025-11-25`, `2025-06-18`, `2025-03-26` → `mcp_version`; a body that is not JSON-RPC → `mcp_bad_response`; more than 1 MB → `mcp_too_large`
9. THE web SHALL show every new error code as a Portuguese sentence (`aiErrorText` area), including `invalid_mcp`, `mcp_limit`, `name_taken`, `discover_rate_limited` and the status codes of criterion 8
10. WHEN the admin edits a server THEN a header sent without a value SHALL keep its stored value, a header left out SHALL be removed, and a changed URL or header SHALL set `status` to `never` (tools kept, shown "ferramentas da versão anterior; descubra de novo") and run a discovery; WHEN the admin deletes a server THEN the confirmation SHALL say how many agents use it and the delete SHALL remove their picks
10a. WHEN a PATCH changes the URL's scheme, host or port THEN every stored header value SHALL be dropped unless the same request sends a value for that header, and the response SHALL say which headers lost their value (`headersDropped`); the same holds for global servers
    - URL `https://mcp.loja.com/a` to `https://mcp.loja.com/b` with no values → kept; to `https://outro.com/mcp` with no values → dropped, no request carries them
11. THE tool list SHALL show, per tool, its title or name, its description and "Somente leitura" when `readOnlyHint` is true; a tool whose model name would pass 64 characters or whose schema is unusable SHALL be listed with the reason and SHALL NOT be tickable

11a. WHEN a real turn's call to a company server whose `status` is not `ok` succeeds THEN the server's `status` SHALL become `ok` (one write; no write when it is already `ok`)

### S2: an agent uses the ticked MCP tools in a real conversation and in "Testar" (P1)

**Acceptance Criteria**

12. WHEN a company admin opens an AI agent THEN the page SHALL show a section "Ferramentas MCP" with each company server and each global server not hidden by the agency, its tools as checkboxes, and save the ticks in `mcpTools`; at most 30 MCP tools per agent (400 `invalid_mcp_tools` past it, or for a server of another company, a hidden or unknown global server, or a tool not in the server's cached list at save time)
13. WHEN an AI turn is prepared THEN the system SHALL offer each ticked tool whose server exists, is not hidden for the agency, and still lists the tool with a usable schema, as a function `mcp_<key>_<tool>` (door 3) whose description is `[MCP <server name>] <description>` and whose parameters are the stored `inputSchema` without a top-level `$schema`
14. IF the model calls an `mcp_` name that this turn did not offer THEN the executor SHALL answer `erro: ferramenta indisponível` without any request
15. WHEN the model calls an offered MCP tool THEN the executor SHALL send `tools/call` with the tool's original name and the model's arguments as parsed JSON (an object; anything else answers `erro: argumentos inválidos`), opening one session per server per turn on its first call (reused by later calls of the same turn, re-opened once on a 404), and SHALL give the model the result text: the `text` items joined by blank lines, `[imagem]` for an image, a resource's text or `[arquivo]`, `structuredContent` as JSON when there is no text, `erro: ` before it when `isError` is true; a JSON-RPC error answers `erro: o servidor MCP respondeu: <message cut to 300>`; a transport failure answers `erro: não consegui falar com o servidor MCP` and stamps the server's status with the code
16a. WHEN the model calls an offered tool that is not `readOnlyHint: true` in a real turn THEN before the request the system SHALL, in one transaction with the turn checks of criterion 16, append `{turn, key, label, status: "started"}` to `bot_runs.state.aiMcp` (at most 20, key = sha256 of server id, tool name and the arguments' canonical JSON), append `MCP <server>: <tool>` to `state.aiActions` and write one `bot_tools` history event with that label; after the request it SHALL set the entry to `ok` with the first 300 characters of the result or `failed`
    - the turn is discarded after the call → the history still shows the call and the next turn's prompt lists it
16b. IF a write call has the same key as an entry of the same run THEN the system SHALL make no request and answer `erro: esta chamada já foi feita nesta conversa; resultado: <saved text>` (or `...; não sei se terminou` for a `started` entry)
    - a `bot-ai` job retried after the worker died mid-call → no second request; the same tool with other arguments → a request
16c. IF a write call times out or the connection drops after the request was sent THEN the answer SHALL be `erro: o servidor MCP não respondeu a tempo; a ação pode ter sido feita, não repita`
16. IF, before an MCP call of a real turn, the conversation's owner is no longer the bot, the run or turn changed, the bot was switched off in the conversation or the contact is "Não usar bot" THEN the executor SHALL make no request and the turn SHALL stop and be discarded (`stop: true`, AD-038 criterion 14)
17. THE MCP calls SHALL count in the turn's 8 tool calls and 60 s (`runToolLoop`), each call bounded by 15 s, its response by 1 MB, its result by 8,000 characters
18. WHILE a turn is a group conversation's THEN the system SHALL offer no MCP tool
19. WHEN a turn used MCP tools THEN the `bot_tools` history event SHALL list each as `MCP <server name>: <tool title or name>` (labels cut to 60), and the agent page SHALL say "O servidor recebe o que o agente enviar, inclusive dados que o cliente informou"
20. WHEN "Testar" (agent page or flow) calls an MCP tool THEN a company server's tool with `readOnlyHint: true` SHALL run for real, and other tools and every global server's tool SHALL answer `teste: nada foi executado (numa conversa real: chamaria <tool> no servidor <server>)` marked simulated; the agent Testar SHALL use the draft's ticks (`agent.mcpTools`)
21. WHEN an agent is duplicated THEN its MCP picks SHALL be copied
22. THE worker SHALL log an MCP failure with the server id, the tool's original name and the code only

### S3: global MCP servers in Admin › IA, and an agency hides global items (P2)

**Acceptance Criteria**

23. WHEN the super-admin opens Admin › IA THEN the page SHALL show a section "Servidores MCP globais" with the same list, form, discovery and delete as Bots › MCPs (limit 20 servers, delete confirmation counts agents across every agency), and any other user SHALL get 403 from `/admin/ai/mcp*`
24. WHEN the super-admin saves a global server THEN its URL SHALL pass the guard with `AI_PRIVATE_HOSTS` as the private list (`http:` allowed only for such a host), and the audit SHALL record `ai_global_mcp.create/update/delete` with name and header names only
24a. THE super-admin SHALL set per global server a daily call limit per company (`dailyPerCompany`, 0..100,000, default 200, 0 blocks); WHEN a company's calls to that server this UTC day reach it (real turns and real Testar calls together) THEN the tool SHALL answer `erro: limite diário deste servidor atingido` without a request
25. WHEN an agency master hides a global MCP server, a global skill or a default tool on Bots › MCPs (globals), Bots › Skills (globals) or the agent page's default tools THEN no agent of that agency SHALL be offered it from the next turn on, and its picks SHALL stay stored (unhiding restores them)
26. THE company admins SHALL see a global server's name, tools and discovery status, never its URL or header names
27. WHILE a global item is hidden THEN the agent page SHALL show it unticked-and-disabled with "Escondido pela agência"; WHILE it is shown again THEN previous ticks SHALL come back
28. WHEN a master changes what is hidden THEN the audit SHALL record `agency_ai_hidden.update` with the lists' ids, and `PUT /agency-ai-hidden` SHALL refuse an id that is not a global server or skill, or a tool that is not a default tool, with 400 `invalid_hidden`; non-masters get 403
29. THE hidden default tools SHALL drop out of `offeredTools` and the catalog SHALL show them as unavailable with "Escondida pela agência" (AD-038 deferral closed)

### S4: docs, decision, end-to-end checks (P2)

30. THE repository SHALL record AD-052 (door 1-4, limits, URL rule split, Testar rule, groups, hiding) in `.specs/STATE.md` and `docs/decisions.md`, and update README (Bots › MCPs, Admin › IA), `docs/architecture.md` (data model, AI turn), `packages/ai/AGENTS.md` and `packages/db/AGENTS.md`
31. THE e2e suite SHALL add a fake MCP server reachable through `AI_PRIVATE_HOSTS=127.0.0.1` for global servers only, and run: add a global server in Admin › IA, discover tools; a company server with a blocked URL refused; tick a tool on an agent; Testar calls the read-only tool for real; at 1280x800 and 390x844

## Out of scope

| Excluded | Why |
| --- | --- |
| MCP over stdio | runs code on our server; refused for a multi-agency SaaS (design, question 5) |
| The deprecated HTTP+SSE transport (2024-11-05) and the 2026-07-28 stateless protocol | the official SDK still negotiates 2025-11-25 as its latest; such servers show `mcp_version`; backlog idea `mcp-2026` |
| OAuth sign-in to an MCP server | static headers cover API-key servers; OAuth needs a redirect flow and token refresh per company; backlog idea |
| MCP resources, prompts, sampling, elicitation, list-changed subscriptions | agents use tools only; a server's request during a call is ignored |
| Automatic rediscovery on a schedule | discovery runs on save and on the button; a stale list fails visibly in a call |
| Per-company daily quota on a company's own server | turn limits (8 tools, 60 model calls a run) bound usage and the company's own server carries its own load; global servers have a quota (criterion 24a) |
| The AI bot builder reading MCPs | feature 5 (`builder`) |

## Assumptions

| Assumption | Chosen default | Rationale | Confirmed? |
| --- | --- | --- | --- |
| 1. who manages a company's servers | company admins and masters, like skills | the design puts MCPs beside Skills under Bots | y |
| 2. protocol and transport | Streamable HTTP, protocol 2025-11-25 with `initialize`; 2025-06-18 and 2025-03-26 answers accepted; no 2026-07-28, no HTTP+SSE | the latest official SDK (2.6.0) still speaks 2025-11-25 | y |
| 3. authentication | up to 5 static headers, encrypted; no OAuth | most remote MCP servers for business systems use API keys | y |
| 4. URL rule | company: https, public hosts only, never `AI_PRIVATE_HOSTS`; global: `AI_PRIVATE_HOSTS` allowed (http too); no redirects | a company admin is not the instance operator | y |
| 5. Testar | real call only for a company server's `readOnlyHint: true` tool, else simulated (always for global servers) | a test must not book or charge on the company's system; a global server's hint is a third party's | y |
| 12. write calls | a tool without `readOnlyHint` is treated as a write: recorded before and after, never repeated with the same arguments in a run | a booking or order must not happen twice (break C1) | y |
| 13. global server quota | 200 calls per company per day per global server by default, set by the super-admin | one company must not spend a shared key (break H2) | y |
| 6. groups | no MCP tools in group turns | same as CRM tools (AD-044) | y |
| 7. hiding | agency masters hide global MCP servers, global skills and default tools; picks kept | AD-038 deferred hiding to this feature; the design says agencies may hide globals | y |
| 8. limits | 20 servers per company and 20 global, 5 headers, 100 tools kept per server, 30 MCP tools per agent, 15 s per call, 1 MB per response, discovery 10 per minute per company | bounded like skills (100) and tools (8 per turn) | y |
| 9. schema handling | parameters passed as the server gives them minus top-level `$schema`; no other rewriting | rewriting schemas can change meaning; most providers accept JSON Schema subsets | y |
| 10. privacy | no filter on what the model sends to an MCP server; the agent page warns | the purpose of the server is to look up the customer's order or slot | y |
| 11. status | `status` updated by discovery and by a failed call of a real turn | design asks "status da última chamada" without a write per successful call | y |

**Open questions:** none - all resolved or logged above.

## Answers

Product-owner proxy, 2026-12-21 (verbatim, Renato's standing authorization):

- Q1 who manages: "accept default. Company admins and masters manage the servers, as with Skills" - criterion 1
- Q2 protocol: "accept default. ... 2026-07-28-only servers show a clear `mcp_version` and go to the backlog." - criteria 5, 8, Out of scope
- Q3 auth: "accept default. Up to 5 encrypted static headers ... OAuth ... belongs in the backlog." - criterion 2, Out of scope
- Q4 URL rule: "accept default. ... The self-host exception is the operator's `AI_PRIVATE_HOSTS`, and only the super-admin can use it, through global servers." - criteria 3, 24, AD-052
- Q5 Testar: "accept default. A test must never book or charge on the company's real system, and a third party's `readOnlyHint` is not trusted." - criterion 20
- Q6 groups: "accept default." - criterion 18
- Q7 hiding: "accept default. Agency masters hide global servers, global skills and default tools, with picks kept." - criteria 25-29
- Q8 limits: "accept default." - criteria 2, 5, 12, 15, 17
- Q9 schema: "accept default." - criterion 13
- Q10 privacy: "accept default. ... The warning on the agent page ... enough." - criterion 19
- Q11 status: "change. A successful call on a company server whose status is `failed` sets it back to `ok`. ... Only the failed-to-ok change is written, never every successful call, and only for company servers." - criterion 11a, states diagram
- Q12 write calls: "accept default." - criteria 16a-16c
- Q13 global quota: "accept default. 200 calls per company per day per global server" - criterion 24a
- Must never: "I accept the plan's Must never list as written." - criteria 3, 6, 10a, 14, 16, 16a, 20, 24a (the Must never rows)

## Differences from the source

| Source shows | Product shows | Confirmed |
| --- | --- | --- |
| design architecture: "cliente MCP (`@modelcontextprotocol/sdk`, só Streamable HTTP)" in the worker | a hand-written Streamable HTTP client in `packages/ai/src/mcp.ts` over the guard; the SDK only as a test dependency | y - AD-052 (PO proxy condition 6) |

## Sources

- Phase-2 design https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h (read 2026-12-21) - non-binding mockups, binding scope items "Servidor MCP", "Bots › MCPs", "Admin › IA" - AD-035
- Backlog item `mcp` (dashboard artifact b4ce9b82, read 2026-12-21)
- MCP specification 2025-11-25 transports, 2026-07-28 changelog and Streamable HTTP (links above)
