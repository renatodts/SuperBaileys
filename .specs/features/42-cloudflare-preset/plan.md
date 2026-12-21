# Cloudflare Workers AI connection preset (free Whisper transcription)

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Test passes for a connection with a valid account URL and token, even with no chat default model. 2. When the free allowance runs out, the transcription fails without retrying in a loop, the log carries Cloudflare's message, the note stays as audio with the usual failed state. 3. One guiding line under the base URL says where to find the account ID and which token permission to create (Workers AI), no pricing or quota explanation. 4. The panel text for `cloudflare_account_url` shows the expected URL with a placeholder for the account ID; tested. 5. AD-058 records that free means Cloudflare's daily allowance on the agency's own account, not a SuperBaileys guarantee." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Review:** fresh reviewer sub-agent on `origin/main..437f3a5`; verdict: PASS, no high; M1 the model search read one page of 100; M2 a Portuguese quote in STATE and the plan; L3 `packages/ai/AGENTS.md` named only the multipart wire; L4 the External behavior row still said Test falls back to chat; L5 an empty Cloudflare address got the generic URL error; L6 the helper line said the account id is under Workers AI (see review.md)
**Fix pass:** done - M1 pages of 100 until a short page (at most 5); M2 paraphrased in English; L3 AGENTS line; L4 row updated; L5 `cloudflare_account_url` for an empty address; L6 the line points to the account's home page
**Side effects check:** all rows of `docs/side-effects.md` walked against `origin/main..HEAD` - applied: error code (`cloudflare_account_url`, `ai_quota_exhausted`, panel texts and tests), copy (helper line, settings note), docs, deploy (the `main` run); no route, access rule, table, migration, queue, env var, realtime kind, WhatsApp behaviour, dependency or paid service; decisions: AD-058
**Docs check:** re-read `packages/ai/AGENTS.md` (updated), `apps/web/AGENTS.md`, `apps/worker/AGENTS.md`, README (Transcription, AI providers: updated), `docs/decisions.md`, `.specs/STATE.md`; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 1 - H1 Test always failed for a transcription-only connection (`/ai/v1/models` undocumented, chat fallback needs a chat default model): models are listed by `<account>/ai/models/search` (criterion 7); M2 Cloudflare codes 5007/3042 (unknown model) mapped to `ai_model_not_found`, 3036 (daily free allocation used) to the new non-retried `ai_quota_exhausted` (criterion 8); M3 the daily allocation is shared by every company on the account: README and AD-058; M4 no documented size limit beyond 413 code 3006: a 10-minute note is about 3.6 MB of MP3 (4.8 MB base64), unverified, a refusal shows in the log; M5 the 2 MiB answer cap: a 10-minute transcript with segments fits by estimate; L6 `success: false` or no `result.text` = `ai_bad_response`; L7 the check runs after `normalizeBaseUrl`, any hex case; L8 changing the account id keeps the token (same host), accepted; L9 the model check rejects `%` and `..`, the run URL is built explicitly

## Problem

Audio transcription (AD-046) still has no working provider in production. Groq's signup was
blocked for Renato, and Mistral (39-mistral-preset, AD-055, AD-056) answers his key with HTTP 402
"You need a subscription to access this API": Mistral's current plans give no API use without a
paid plan or prepaid credits. On 2026-12-21 17:20 UTC Renato chose Cloudflare Workers AI, whose `@cf/openai/whisper-large-v3-turbo` runs on a free daily
allocation. Workers AI has an OpenAI-compatible base for chat (`/ai/v1/chat/completions`) but no
`/audio/transcriptions`: speech recognition is `POST /ai/run/<model>` with a JSON body holding the
audio as base64. Who pays: every company that wants voice notes as text without a paid provider.

When this ships, an agency master picks "Cloudflare Workers AI", fills in the account's base URL
and an API token, and a company admin picks that connection in Bots › Transcription with the
suggested model `@cf/openai/whisper-large-v3-turbo`.

## Must never

| Must never                                                                        | Mechanism                                                                                                                                                   | Criterion |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A Cloudflare connection is saved with a base URL that is not an account's AI base | `presetBaseUrlOk`: `cloudflare` needs `https://api.cloudflare.com/client/v4/accounts/<32 hex>/ai/v1`, else 400 `cloudflare_account_url` (create and update) | 1         |
| The model text changes the request path (`..`, `?`, another account)              | the run URL accepts only models matching `@cf/` plus letters, digits, `.`, `_`, `-`, `/` without `..`; otherwise `ai_model_not_found` with no call          | 4         |
| Another provider's transcription changes                                          | the run wire is chosen only by the preset flag `transcribeWire: 'workers-ai'`; existing tests unchanged                                                     | 6         |
| The token travels anywhere but `Authorization: Bearer`                            | unchanged `requestHeaders`, same guarded `fetch` (SSRF guard, no redirects, timeout)                                                                        | 3         |
| The panel's quota or billing differs from other providers                         | the call goes through the same worker path: same audio-minute budget and in-flight slots                                                                    | 3         |

## External behavior

| Behavior relied on                                                                                                                                                | Verified by | Evidence                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST https://api.cloudflare.com/client/v4/accounts/{id}/ai/run/@cf/openai/whisper-large-v3-turbo`, `Authorization: Bearer <token>`, JSON `{"audio": "<base64>"}` | doc         | developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo (parameters: `audio`, `task`, `language`, `vad_filter`, ...); workers-ai-provider 3.3.1 sends base64 in `audio` for this model on REST |
| The REST answer wraps the model output: `{"result": {"text": ...}, "success": true, "errors": []}`; a failure has `errors[0].message`                             | doc         | Cloudflare API v4 envelope (developers.cloudflare.com/api); the model page lists `text`, `word_count`, `segments`, `vtt`                                                                                  |
| `/ai/v1/chat/completions` is OpenAI compatible; `/ai/v1/models` is not documented                                                                                 | doc         | developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility (chat, embeddings, responses only). Test and the model picker use the account's `/ai/models/search` instead (criterion 7)        |
| 10,000 Neurons a day free, whisper-large-v3-turbo 46.63 Neurons per audio minute (about 214 minutes a day)                                                        | doc         | developers.cloudflare.com/workers-ai/platform/pricing                                                                                                                                                     |
| The model decodes MP3                                                                                                                                             | doc         | Cloudflare's Whisper tutorials send MP3; we send MP3 converted by the worker (AD-056) to avoid relying on Ogg/Opus                                                                                        |

## Shape

1. `packages/ai/src/presets.ts` - preset `cloudflare` (label "Cloudflare Workers AI", empty base URL with a placeholder hint, `max_tokens`, `transcribeAs: 'mp3'`, `transcribeWire: 'workers-ai'`); `presetBaseUrlOk(preset, url)`
2. `packages/ai/src/client.ts` - `transcribe` on `workers-ai`: run URL from the base URL and model, JSON base64 body, `result.text`; `errorMessage` reads `errors[0].message`
3. `packages/db/src/ai.ts` - create and update call `presetBaseUrlOk`
4. `apps/api/src/ai-routes.ts` - `/ai-presets` also returns `baseUrlHint`
5. `apps/web` - placeholder and one guiding line for the account id; `suggestedModel('cloudflare')`; error text of `cloudflare_account_url`
6. README, AD-058

## Criteria

1. Creating or updating a `cloudflare` connection with a base URL other than `https://api.cloudflare.com/client/v4/accounts/<32 hex>/ai/v1` is refused with 400 `cloudflare_account_url`; a matching one is stored.
2. A transcription on a `cloudflare` connection posts JSON `{"audio": <base64 of the converted MP3>}` to `<account>/ai/run/<model>` and returns `result.text`.
3. It sends the token only as `Authorization: Bearer`, through the guarded client, under the same budget and slots (worker path unchanged).
4. A model that does not match the allowed form fails as `ai_model_not_found` without a call.
5. A Cloudflare error body `{"errors": [{"message"}]}` gives its message to the log line.
6. Other presets' transcription bodies are unchanged.
7. Test and the model picker list a Cloudflare connection's models from `<account>/ai/models/search` (`result[].name`).
8. Cloudflare codes 5007 and 3042 map to `ai_model_not_found`, 3036 to `ai_quota_exhausted`, which the worker does not retry and the bubble names; `success: false` or no text is `ai_bad_response`.
9. The transcription settings suggest `@cf/openai/whisper-large-v3-turbo` for a Cloudflare connection; the connection form shows the account base URL hint.

## Side effects

No route, table, migration, queue, env var or paid service (Workers Free plan; the agency brings
its token). New error code `cloudflare_account_url` (panel text). Copy: one line under the base URL
field for this preset. Deploy: the normal `main` run.
