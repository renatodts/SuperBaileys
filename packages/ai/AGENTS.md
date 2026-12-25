# packages/ai

The only way out to model providers and the web: an OpenAI-compatible Chat Completions and
audio transcription client over guarded `fetch` (undici), connection presets, error codes, the tool loop of one AI turn,
and the page reader and web search used by the agents' tools.

## Entry files

- `src/index.ts` - root entry (with the network client): used by the api and the worker
- `src/rules.ts` - entry `@superbaileys/ai/rules` with no network client: URL rules, errors, presets
- `src/client.ts` - Chat Completions client (messages may carry images, AD-096), `describeModels` (names, which accept images and which make embeddings: OpenRouter and LiteLLM say it in a second call) and `transcribe` (multipart `/audio/transcriptions`, AD-046, or Workers AI `/ai/run/<model>` base64 JSON, AD-058), `embed` (`/embeddings`, AD-152); `src/presets.ts` - providers as data
- `src/guard.ts` - SSRF guard: private, loopback, link-local and NAT64 addresses refused unless
  the host is in `AI_PRIVATE_HOSTS`
- `src/loop.ts` - call, run tools, call again until text or a route call; a refused image is asked again without it (AD-096)
- `src/bot-turn.ts` - `runBotTurn`, one turn of an AI agent with the check of its answer (AD-137). The worker and both tests call it, never `runToolLoop`, for an answer to a customer
- `src/web.ts` - the read-page and web-search tools (Tavily or SearXNG), guard with an empty private list
- `src/mcp.ts` - MCP Streamable HTTP client (AD-052): `discoverTools`, `openSession`, `callTool`, guard on every request, no redirects, 15 s, 1 MB
- `src/http.ts` - `sendHttp`, the call of a flow's HTTP step (AD-066) and of a workspace's store (`packages/store`, AD-088): guard with no private hosts, no redirects, 15 s, 256 KB unless `maxBytes` says more, the credential masked in the answer; `getFile`, a public file under the same rules (AD-150)
- `src/errors.ts` - failure codes the web maps to its texts; `redactProviderMessage` hides keys but keeps model ids readable

## Rules that bind it

- AD-034 - connections, keys encrypted (HKDF info `ai_connections/v1`), the guard
- AD-151 - `publicOnly` says whether a connection may reach `AI_PRIVATE_HOSTS`; a workspace's never does
- AD-036, AD-038 - turns, tools, limits; search key info `ai_settings/v1`
- AD-052 - MCP: no SDK at runtime; `@modelcontextprotocol/server` is a dev dependency for the contract test only
- AD-137 - this package depends on `@superbaileys/bot-engine`, never the other way round
- `packages/db` imports only `@superbaileys/ai/rules` (a db import of the root entry crashed the
  gateway in production once)
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/ai test` (local fake servers, no internet)
- LiteLLM without a database answers a wrong key with 400 "No connected db.", not 401

## Do not

- Do not call a provider SDK or `fetch` around the guard
- Do not log keys, prompts or model output
- Do not add a paid service as a default (escalate to Renato)
