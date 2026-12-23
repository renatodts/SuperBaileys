verified_sha: c461fcb887844e954416da6faa5f4b4e02d1ac28
fix_pass_sha: 7ebf2c55f3cb553a2004f379085c5448e8c389a3

# Review: 35-mcp-servers

**Verdict: not ready.** Five problems were confirmed by probes. (1) A server's header value
reaches the model and `bot_runs.state` through an `isError` tool result. (2) A write call that the
daily limit refused is recorded and shown as made, and the same call is refused for the rest of the
run. (3) After the super-admin deletes a global skill that an agency hid, that agency cannot change
anything it hides. (4) The `agency_ai_hidden.update` audit row stores counts instead of the ids
criterion 28 asks for. (5) A successful call flips a server from `never` to `ok`, which the Q11 reply
does not allow. There are no `differs` rows, because there are no design captures (see below).

Scope: the commits `2764c40..c461fcb` and the uncommitted change to `plan.md` (its `**Review:**`
line). Checked against the request, the plan's criteria, its `## Must never` rows and every reply in
`## Answers`.

Design captures: `.specs/features/35-mcp-servers/captures/` does not exist, so there is no capture
inventory. The browser e2e `E2E_SKIP_BUILD=1 pnpm e2e mcp.spec.ts` passed 6 of 6 tests (desktop
1280x800 and phone 390x844).

Existing suites, run one file at a time, all passed:

- `ai test/mcp.test.ts` 20/20
- `bot-engine test/mcp-tools.test.ts` 9/9
- `db test/ai-mcp.test.ts` 13/13
- `api test/ai-mcp-api.test.ts` 13/13
- `web test/mcp.test.ts` 5/5
- `worker test/bot-ai.test.ts` 23/23

Probes: throwaway copies of `apps/worker/test/bot-ai.test.ts` and `packages/db/test/ai-mcp.test.ts`
with extra cases, kept in `/tmp/sbprobe/{worker,db}/test/`. They import the repository sources and
run against their own throwaway test databases and a random Redis prefix. No app data was touched.

## Findings

1. **A header value (API key) reaches the prompt and the stored run state through an `isError` tool
   result.** This breaks the Must never row "header values never reach a prompt, a tool result..."
   and criterion 6 ("error text from the server ... every header value replaced by `***`").
   - Cause: `callResultText` / `mcpResultText` do not redact a `tools/call` result. Redaction covers
     only HTTP error bodies and JSON-RPC errors (`packages/ai/src/mcp.ts`).
   - Test shows the same unredacted text in the browser: `apps/api/src/ai-mcp-test.ts` uses the same
     `mcpResultText` (not probed separately).
   - Probe W1 (worker): the company server's header is `Authorization: Bearer mcp-worker-secret-7777`.
     The fake server answers `tools/call reservar {produto:"ECHO"}` with
     `{isError:true, content:[{type:"text", text:"invalid token <Authorization header>"}]}`.
   - The tool message sent to the model was `["erro: invalid token Bearer mcp-worker-secret-7777"]`.
   - `bot_runs.state.aiMcp` stored
     `[{"label":"MCP Estoque: reservar","result":"erro: invalid token Bearer mcp-worker-secret-7777","status":"ok",...}]`.

2. **A write call refused by the daily limit is recorded as a call that was made, and every later
   identical call in the run is refused.** This misstates the history and the prompt, and refuses
   calls that should go through (criteria 16a, 16b, 24a).
   - Cause: in `apps/worker/src/bot-mcp.ts`, `beginMcpCall` writes the ledger entry, the `aiActions`
     label and the `bot_tools` history event before `withinDaily` runs. The `unreadable` key path has
     the same order.
   - Probe W2 (worker): a global server has `dailyPerCompany: 0` and the agent ticks `reservar`. The
     model calls `reservar {produto:"K1"}`. The tool answer was
     `erro: limite diário deste servidor atingido` and the server received 0 requests.
   - Even so, the history `bot_tools` held `[["MCP Catálogo: reservar"]]`.
   - `state.aiMcp` held `[{"label":"MCP Catálogo: reservar","status":"failed",...}]` and
     `aiActions` held `["MCP Catálogo: reservar"]`.
   - The limit was then raised to 200 and the customer wrote again in the same run (turn 1, then
     turn 3). The answer was `erro: esta chamada já foi feita nesta conversa; resultado: `, again with
     0 requests, and the system prompt still listed `MCP Catálogo: reservar` as a done action.

3. **After the super-admin deletes a global skill that an agency hid, every hide or show in that
   agency fails with 400 `invalid_hidden`.** Reloading the page does not help (criteria 25, 28).
   - Cause: `deleteGlobalSkill` (`packages/db/src/ai-skills.ts`) leaves the `agency_ai_hidden` row,
     and `agency_ai_hidden.ref` has no foreign key. `GET /agency-ai-hidden` keeps returning the deleted
     id, and the web's `setHiddenItem` sends GET + 1 back as its PUT. `setHidden` refuses ids that do
     not exist. `deleteGlobalMcp` does clean its own rows.
   - Probe D1 (db): the master hides global skill `db0689fc-...`, then `deleteGlobalSkill` runs.
     `getHidden` returned `{"mcp":[],"skills":["db0689fc-..."],"tools":[]}`.
   - `setHidden(...lists, tools:["calculadora"])` returned `400 invalid_hidden`.

4. **The `agency_ai_hidden.update` audit row records counts for servers and skills, not the ids
   criterion 28 asks for** ("record `agency_ai_hidden.update` with the lists' ids").
   - Probe D1 (same run): after hiding one skill, the audit detail was
     `{"mcp":0,"tools":[],"skills":1}`.

5. **A successful turn call sets `never` (and `null`) to `ok`.** The Q11 reply says "A successful call
   on a company server whose status is `failed` sets it back to `ok` ... Only the failed-to-ok change
   is written", and the plan's state diagram allows only `failed --> ok` on a call.
   - Effect: after a URL or header edit whose discovery has not been stored, one successful call
     erases the "Tools from the previous version; discover them again" warning, though the tool list was
     never refreshed.
   - Cause: `recordMcpStatus` writes `ok` when the status `is distinct from 'ok'`. Criterion 11a's
     wording "not `ok`" already drifts from the reply.
   - Probe D2 (db): create a server, store a discovery and PATCH its URL. The status is `never`. After
     `recordMcpStatus(id, 'ok')` the status is `ok`.

## Notes

- Criterion 27 (code read, not checked in a browser): a hidden global tool that is ticked shows as checked and enabled. For a master it appears in its server group; for a company admin it appears under "Unavailable", because hidden globals are filtered out of `/mcp-servers`. The spec asks for "unticked-and-disabled". Unticking it there deletes the stored pick, which goes against "unhiding restores".
- Header hints are the last 4 characters of the value, so a value of 1-4 characters is shown in full in api responses and the browser.
- `mcpRpcText`/`rpcError` cut the server message to 300 characters before redacting. A header value that crosses the cut leaks its prefix.
- 15 s is applied per HTTP request, not per call. A call that has to open a session first (initialize + notification + `tools/call`) can take up to about 45 s, against criterion 17's "each call bounded by 15 s" and the Must never row's "initialize included".
- A write that failed for certain without being sent (`blocked_url`, `mcp_unauthorized`, `mcp_redirect`, `mcp_key_unreadable`) is kept as `failed`. Any retry with the same arguments in the run answers "was already done ... result: " with an empty result. This follows 16b's literal wording but misleads the model.
- `mcp_unreachable` covers DNS and connect failures before anything was sent, yet a write that fails this way still answers "the action may have been done, don't repeat it" and stays `started`. Over-cautious, not unsafe.
- Discovery run by POST/PATCH (create or edit) skips the 10-per-minute `discover_rate_limited` counter; only the button route counts.
- After an `APP_SECRET` change, a PATCH that does not resend header values (even a name-only edit) fails with `invalid_mcp`, because `mergeHeaders` cannot find the stored value. The page says "Enter the values again", so this is recoverable.
- `mcpModelName` uses 6 hex characters of the server id. In the rare case of a collision, or two tool names that map to the same model name (`a.b` / `a_b`), `mcpSetup` silently drops the second tick without saying why on the agent page.
- `docs/architecture.md` gained the data-model rows but not the AI turn section that criterion 30 names ("data model, AI turn").
- Test for an agent uses `checkAgentMcp(picks, keep = picks)`, so it validates none of the draft's ticks. It is still safe, because `mcpSetup` filters by the agent's company and the hidden set.
