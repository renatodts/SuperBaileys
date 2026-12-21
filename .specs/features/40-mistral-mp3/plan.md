# Mistral transcription audio as MP3

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Amend AD-021 (ffmpeg only in the api) in decisions.md and STATE.md, and note that the worker image gains ffmpeg. 2. The temporary input is deleted on success, failure and after the kill, with a unit test. 3. Only `httpStatus` and `AiError.providerMessage` cut to 200 characters are logged; a test with the key in the provider body shows it absent; no transcript, audio, file name or contact data. 4. Existing Groq, OpenAI and custom tests pass unchanged, still sending `audio.ogg`. 5. After deploy Renato sends one real voice note through Mistral; if it fails, the logged status and message go to the Backlog before another fix." (Approved by proxy under Renato's standing authorization of 2026-12-20)
**Review:** fresh reviewer sub-agent on the working tree over `e86d6f5`; verdict: FAIL, two medium findings: M1 a retried call's `failed` log line dropped `httpStatus`/`providerMessage`; M2 AD-021 still said ffmpeg only in the api. Lows: a conversion timeout reads as `unsupported_format` (accepted), a retry converts again (accepted, under 1 s), stderr not captured (accepted), no real-ffmpeg integration with `transcribe` (unit test covers ffmpeg alone)
**Fix pass:** done - M1 `TranscribeRetry` carries both fields and `main.ts` logs them (test); M2 AD-021 amended in STATE and decisions; PO condition 2 cleanup test added
**Side effects check:** all rows of `docs/side-effects.md` walked against `e86d6f5..HEAD` - applied: dependency (ffmpeg in the worker image), log line (`httpStatus`, `providerMessage` on `transcribe` outcomes and retries), docs, deploy (the `main` run rebuilds the worker); no route, access rule, table, migration, queue, env var, error code, realtime kind, copy or paid service; decisions: AD-056, AD-021 amended
**Docs check:** re-read `apps/worker/AGENTS.md`, `docs/architecture.md`, README (Transcription), `docs/decisions.md`, `.specs/STATE.md` - all updated; `pnpm docs:check` green
**Break the plan:** combined with the review (urgent production fix) - see Review

## Problem

The first real WhatsApp voice note sent to Mistral after 39-mistral-preset (AD-055) failed twice
with `ai_provider_error` in about 300 ms (worker log 2026-12-21 16:23 UTC); the panel showed the
provider-refused message. The log carried no HTTP status or provider text, so the exact reason
is unknown; the open item of 39 (PO condition 5) was that Mistral documents no Ogg/Opus input,
only MP3 and WAV by name. Who pays: every company on Mistral, the only free provider Renato could
sign up for. Evidence: Renato's message 2026-12-21 16:24 UTC with the error text.

When this ships, a voice note on a Mistral connection is converted to MP3 in the worker before the
call, and any provider refusal logs its HTTP status and the provider's own message, so a next
failure is diagnosable from the log alone.

## Must never

| Must never                                                | Mechanism                                                                                                   | Criterion |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------- |
| Another provider's audio is converted or sent differently | conversion only when `presetOf(conn.preset).transcribeAs === 'mp3'` (only `mistral`); existing tests        | 4         |
| The stored audio file is changed                          | the converted bytes live only in the job's memory                                                           | 1         |
| A conversion failure calls the provider or bills minutes  | `unsupported_format` with `noCall` (no usage row), as a missing file does                                   | 2         |
| The key or message content reaches the log                | only `AiError.providerMessage` (already redacted of the key), cut to 200 characters; unit test with the key | 3         |
| A hung ffmpeg holds a transcription slot                  | SIGKILL after 30 s; the slot lifetime (150 s) covers conversion plus call                                   | 1         |

## External behavior

| Behavior relied on                                                    | Verified by | Evidence                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Debian's `ffmpeg` package decodes Opus and encodes MP3 (`libmp3lame`) | test        | `apps/worker/test/ffmpeg.test.ts` with the sandbox ffmpeg (Debian/Ubuntu build); the api image installs the same package since AD-021                                                                                                    |
| Mistral's `/v1/audio/transcriptions` accepts MP3                      | doc         | Mistral's audio pages name MP3 and WAV (chat audio input: "send it as WAV" if an MP3 part is not read); Open WebUI converts to MP3 for it                                                                                                |
| The refusal was caused by the format                                  | unverified  | no key in the sandbox; the two failures were two jobs (the second was Renato's retry 6 s later, each failed at once, so not a retried 5xx), consistent with a 4xx refusal; the new log lines show status and message on the next failure |

## Shape

1. `packages/ai/src/presets.ts` - `transcribeAs?: 'mp3'`, set for `mistral`
2. `apps/worker/src/ffmpeg.ts` (new) - `createAudioToMp3`: temp-file input, MP3 on a pipe, 30 s kill
3. `apps/worker/src/transcribe.ts` - converts when the preset asks; outcome gains `httpStatus` and `providerMessage`
4. `apps/worker/src/main.ts` - wires `toMp3`; `Dockerfile` installs ffmpeg in the worker image

## Criteria

1. A transcription on a `mistral` connection sends the stored audio converted to MP3 as `audio.mp3`, `audio/mpeg`, without `response_format`, and writes the transcript.
2. A failed conversion fails the transcript as `unsupported_format` without a provider call.
3. A refused call's outcome (logged by `main.ts`) carries `httpStatus` and the provider message, without the key.
4. Other presets send the stored file unchanged (existing tests).
5. `createAudioToMp3` turns an Ogg/Opus note into MP3 and rejects bytes that are not audio and a missing binary.

## Side effects

Dependency: ffmpeg in the worker image (bigger image, no paid service). Log line: two new fields on
`transcribe` outcomes. Deploy: the normal `main` run rebuilds the worker. No route, table,
migration, queue, env var, error code, realtime kind or copy change.
