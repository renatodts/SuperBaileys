# Mistral AI connection preset (audio transcription with Voxtral)

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Additive only: the five files of Shape plus tests, the STATE row and the decisions line; no route, table, migration, env var, queue or dependency. 2. No change for other providers: the flag is optional and defaults to true; existing Groq, OpenAI and custom transcription tests pass unchanged; a new test shows a `mistral` body has no `response_format` and no `language`. 3. Key handling (AD-034): a unit test shows the key only as `Authorization: Bearer`; the URL guard still applies; only `keyHint` reaches the panel. 4. README names Mistral in the Transcription and AI providers paragraphs with `voxtral-mini-latest`, plus one sentence that a free plan may use the data it receives under its own terms and choosing it is the agency's call. 5. Real-phone check: a real WhatsApp voice note is transcribed through Renato's key; if Mistral refuses the file, a transcoding follow-up goes to the backlog; no transcoding here." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Review:** sent at a7ad9ce - fresh reviewer sub-agent on `da5777c..a7ad9ce`; verdict: FAIL on docs only (no code blocker), six findings (see review.md)
**Fix pass:** done - findings 1-6 fixed (English criterion 6, STATE progress line kept with review.md written, criterion 7 tests for `error.type`, code alone and chat, code 1500 only on Mistral-shaped bodies, tool-call echo noted as unverified, 18-ai-tools note)
**Side effects check:** all rows of `docs/side-effects.md` walked against `da5777c..HEAD` - applied: copy (settings note names Mistral AI), docs (README, decisions, STATE), deploy (the `main` run); no route, access rule, table, migration, queue, env var, error code, realtime kind, WhatsApp behaviour, contact data, log line, dependency or paid service; decisions: AD-055
**Docs check:** re-read `packages/ai/AGENTS.md`, `apps/web/AGENTS.md`, README (Transcription, AI providers), `docs/decisions.md`, `.specs/STATE.md` - README and decisions updated, the AGENTS files stay true; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 1 - H1 Mistral answers an unknown model with 400 `type: invalid_model` (code 1500), not 404, so the bubble would blame the audio: mapped to `ai_model_not_found` (criterion 7); M2 422 `detail` bodies stored as raw JSON: `errorMessage` reads `detail[0].msg` (criterion 8); M3 ogg/opus unverified: no key in the sandbox (the key is Renato's, entered only in the panel), kept as PO condition 5; M4 connections made as custom keep the old form: the preset cannot be changed by PATCH, README says to recreate it; L5 fallback tool-call id `call_N` breaks Mistral's 9-alphanumeric rule: now `call00001` (criterion 9); L6 `transcribeForm`'s preset parameter is optional; L7 free-plan rate limits named in the README

## Problem

Renato could not create a Groq account (signup blocked), so the audio transcription of
27-audio-transcription (AD-046) has no working provider in production. He has a Mistral API key
(free "Experiment" plan) and asked, on 2026-12-21 15:47 UTC, for Mistral support "now, in
parallel". Today an agency master can only reach Mistral through the "Custom (OpenAI compatible)"
preset, and even then the transcription call sends `response_format=json`, a field Mistral's
`/v1/audio/transcriptions` does not document, so the call may be refused; the transcription screen
also suggests no model for that connection. Who pays: every company that wants voice notes turned
into text without a paid provider.

When this ships, an agency master picks "Mistral AI" in Bots › AI connections, pastes the key,
presses Test, and a company admin picks that connection in Bots › Transcription with the suggested
model `voxtral-mini-latest`. The same connection also serves AI agents (chat models such as
`mistral-small-latest`).

## Must never

| Must never                                                                            | Mechanism                                                                                                                         | Criterion |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A transcription request to Mistral carries a field Mistral does not document          | preset flag `transcribeResponseFormat: false` for `mistral`; `transcribeForm` leaves out `response_format`; unit test on the body | 3         |
| An existing provider (OpenAI, Groq, LiteLLM, custom) changes what it is sent          | the flag defaults to sending `response_format=json` as today; the existing Groq test still asserts it                             | 4         |
| An AI agent on Mistral is sent a temperature above what the preset allows             | `temperatureMax: 1` for `mistral` (Mistral recommends 0 to 0.7; capping at 1 is conservative); unit test on `chatBody`            | 5         |
| The key leaves the server, or travels anywhere but the `Authorization: Bearer` header | unchanged `requestHeaders` (no `keyHeaders` for `mistral`); unit test                                                             | 2         |
| A stored connection with an older preset id stops working                             | presets are only appended; `preset` is a text column (no migration); `cleanPreset` accepts the new id                             | 1         |

## External behavior

| Behavior relied on                                                                                                                                          | Verified by | Evidence                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST https://api.mistral.ai/v1/audio/transcriptions`, `Authorization: Bearer <key>`, multipart `model` + `file`; answers JSON with a string `text`         | doc         | docs.mistral.ai/api/endpoint/audio/transcriptions (fields: model, file, file_id, file_url, language, diarize, context_bias, stream, temperature, timestamp_granularities; no `response_format`)                                                           |
| `voxtral-mini-latest` is a transcription model id                                                                                                           | doc         | same page's example; Open WebUI's Mistral STT guide uses it as the default                                                                                                                                                                                |
| Mistral picks the language itself when `language` is left out                                                                                               | doc         | docs.mistral.ai/studio/audio/speech-to-text/transcribe-files ("If you leave it out, the model detects the language")                                                                                                                                      |
| `GET /v1/models` and `POST /v1/chat/completions` are OpenAI compatible, with `max_tokens`                                                                   | doc         | docs.mistral.ai/api/endpoint/chat                                                                                                                                                                                                                         |
| Mistral accepts an assistant message's `tool_calls` sent back exactly as it returned them (extra fields included) and a fallback id of 9 letters and digits | unverified  | Mistral's chat page gives no id format; the 9-character rule is community-reported. Checked with Renato's key on the first AI agent run on Mistral                                                                                                        |
| WhatsApp voice notes (`audio/ogg; codecs=opus`) are accepted by the transcription endpoint                                                                  | unverified  | Mistral's format pages list no input formats ("common audio formats" per Open WebUI). Verified by Renato's first real voice note; a refusal shows the bubble's provider-refused message and becomes a follow-up (transcode to another format with ffmpeg) |

## Shape

Data only, in the preset table and the panel helpers; no new route, table, queue or env var.

1. `packages/ai/src/presets.ts` - new `mistral` preset (label "Mistral AI", base URL `https://api.mistral.ai/v1`, `max_tokens`, `temperatureMax: 1`) and an optional `transcribeResponseFormat` flag (default true)
2. `packages/ai/src/client.ts` - `transcribeForm(req, preset)` sends `response_format=json` only when the preset's flag is not false
3. `apps/web/lib/transcription.ts` - `suggestedModel('mistral')` is `voxtral-mini-latest`; `servesTranscription('mistral')` is true (already, by the deny list)
4. `apps/web/app/bots/transcription/settings.tsx` - the note for a provider without transcription names Mistral among the ones that work
5. README (Transcription and AI providers paragraphs) names Mistral

## Criteria

1. `PRESET_IDS` includes `mistral`; `presetOf('mistral')` has base URL `https://api.mistral.ai/v1`, `max_tokens` and label "Mistral AI"; the connections form lists it (it reads `/ai-presets`).
2. A Mistral connection sends the key only as `Authorization: Bearer <key>`.
3. A transcription on a `mistral` connection posts multipart `model` and `file` (`audio.ogg`), with no `response_format` and no `language`, and returns the answer's `text`.
4. A transcription on a `groq` connection still sends `response_format=json`.
5. `chatBody` for `mistral` caps a temperature of 1.5 at 1 and uses `max_tokens`.
6. The transcription settings suggest `voxtral-mini-latest` for a Mistral connection and do not mark it as a provider without transcription.

7. A 400 answer with `type: invalid_model`, or code `1500` on a Mistral-shaped body (`object: error`), at the top level or under `error`, maps to `ai_model_not_found` for chat and transcription; any other 400 stays `ai_provider_error`.
8. A provider error body `{detail: [{msg}]}`, alone or under `message`, is stored as its `msg`.
9. A tool call the provider sent without an id is sent back with `call` plus a 5-digit sequence (9 letters and digits).

## Tasks

- S1: preset + client flag + error mapping + fallback ids + unit tests (criteria 1-5, 7-9)
- S2: panel suggestion + note + web unit test (criterion 6), README, STATE AD-055, docs/decisions.md line

## Side effects

No route, access rule, table, migration, queue, env var, error code, realtime kind, WhatsApp
behaviour, log line or paid service (Mistral's free plan; the agency brings its own key). Copy:
the settings note gains "Mistral". Deploy: the normal `main` run.
