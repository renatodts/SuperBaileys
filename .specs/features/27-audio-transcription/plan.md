# Audio transcription

**Approved**: 2026-12-21 - product-owner proxy: "APPROVE with conditions: 1. Apply Q4 option A everywhere ... 2. Make criterion 3 match door 2: the job id is `transcribe-<messageId>-<attempt>` ... 3. Add the Q8 rows (a) to (d) to the \"Must never\" table ... 4. For LGPD transparency, the \"Transcrição\" tab shows a line saying the company's audios are sent to the provider of the chosen AI connection. The usage table (criterion 25) shows minutes alongside tokens. 5. Record Q1 to Q8 in `## Answers`, set every Assumptions row to confirmed (y), and set `**Approved**:` with today's date" - conditions carried by criteria 1, 3, 10, 25, 28, the Must never rows and AD-046 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** (1) the routes are the existing `/ai-connections` and `/ai-usage`, not `/ai/connections`; (2) error codes reuse the existing `invalid_request`, `ai_auth` and `ai_provider_error` (other 4xx) instead of new `invalid_body`, `ai_auth_failed`, `ai_bad_request`; one new code, `invalid_audio_minutes`; (3) company admins cannot see a connection's default model, so the tab suggests one per preset (OpenAI `gpt-transcribe`, Groq `whisper-large-v3-turbo`) and marks presets that serve no transcription; (4) the show-more button appears when the text passes 280 characters, with a 6-line clamp; (5) only the final timed-out attempt records its billed `audio_seconds` (the first timeout is retried without a usage row), so one audio is never counted twice; (6) the Must never row on timeouts holds through (5): the first timed-out call is not counted, the final one is; (7) the worker's `S3_*` variables are optional: a worker deployed before them boots, warns once and fails transcriptions as `media_not_stored`, so the deploy never depends on a manual Coolify step; (8) the e2e seed gets a conversation with three received audios (done, failed, none) for criterion 27
**Review:** sent at 0d596e7
**Fix pass:** done - F1 "Ver mais" now appears whenever the 6-line clamp hides text (measured with a `ResizeObserver`), not only past 280 characters (e2e seed audio 4 with eight short lines); F2 a message deleted for everyone on WhatsApp drops `payload.transcript` in `applyMessageUpdate`; F3 the budget check runs under a per-company advisory lock and counts the seconds of the company's calls in flight (`payload.transcript.calling`, 3 min, partial index in migration 0029), so two jobs never spend past the cap; F4 a file missing from storage fails without a usage row (`noCall`); each finding became a test (db transcription, worker transcribe, e2e transcription). Notes left open in `review.md`
**Side effects check:** all 18 rows walked against `0f02ed4..HEAD` - applied: audit sentence (`transcription.update` in `auditSentence`), tenant isolation (`ai_transcription` forced RLS with policy, composite FKs, in the migrate table list and `findRlsGaps`), access (three routes with 401/403/404 in `transcription-api.test.ts`), error texts (new codes mapped in `apps/web/lib/transcription.ts` and `lib/ai.ts`), queue (`transcribe`, per-attempt job id, 2 in flight per company, in `docs/architecture.md`), realtime (`message` event with ids only), env var (S3 on the worker: `workerSchema`, docker-compose, README, Coolify worker before the merge), migrations 0027-0029 additive, screens at both sizes (e2e desktop and phone), copy in Portuguese, no new dependency, nothing new reaches WhatsApp, contact data (transcripts dropped on delete; backlog `lgpd` note), logs with ids only, no paid service, deploy (worker S3 variables), docs and AD-046 - gaps fixed: review findings F1-F4
**Docs check:** re-read `docs/architecture.md` (queues, bot turn, data model), `docs/decisions.md`, `.specs/STATE.md`, README (bots and AI agents), `apps/worker/AGENTS.md`, `apps/api/AGENTS.md`, `apps/web/AGENTS.md`, `packages/db/AGENTS.md`, `packages/shared/AGENTS.md`, `packages/ai/AGENTS.md`, `e2e/AGENTS.md` - updated where they changed; `pnpm docs:check` green
**Break the plan:** round 1 - critical: 0 - high: 5 - H1 a fixed job id kept by `removeOnFail` swallowed "Tentar de novo" for a day: each request gets its own `attempt` (uuid in `payload.transcript.attempt`, job id `transcribe-<messageId>-<attempt>`), and the job acts only when its attempt is the stored one (door 2, criteria 11, 23); H2 a stale `pending` could never be retried (409): the route accepts a `pending` older than 10 minutes as retryable (criterion 23); H3 the bot turn ran before the file was stored, so no transcript existed to wait for: the wait now covers a customer audio whose media is still `pending` or stored without a transcript while transcription is on, 30 s from arrival (criterion 19); H4 an audio deleted for everyone still went to the provider: `queueTranscription` and the job refuse a deleted message (criterion 6, Must never); H5 a crash or a timeout could pay twice and the cap never saw it: a timeout is retried at most once, a timed-out call counts its `audio_seconds` against the cap, and the Must never row is worded as what holds (criteria 12, 14); also migration widens the `ai_usage_source_check` CHECK to `transcribe` (door 3) and the `bot_disabled` question goes to the product owner (Assumptions row 4)

## Problem

Voice notes are how many customers talk on WhatsApp, and the panel treats them as opaque files.
An attendant scanning a busy queue has to stop, put on headphones and play each audio to learn
what the customer wants; a colleague picking the conversation up later has to replay it. AI
agents are worse off: `contextText` in `packages/bot-engine/src/ai.ts` turns every audio into the
bare label `[audio]`, so a customer who answers an AI agent by voice gets an agent that cannot
tell what was said and usually asks the customer to type. Evidence: Backlog item `transcribe`
("Audio transcription", Phase 2 roadmap, after the knowledge base in AD-035), refined by its
2026-12-20 ingest note: transcribe received (and sent) voice notes, show the text in the audio
bubble, AI agents get the text instead of the audio, use the agency's AI connections (an
OpenAI-compatible audio endpoint, LiteLLM included), escalate to Renato before contracting a paid
provider, reuse what already converts audio with ffmpeg (features 04, 10, 15). It is queued before
the extra agent tools because they rely on the transcript.

When this ships, a company admin turns on "Transcrição de áudio" in Bots, picks one of the
agency's AI connections and a speech-to-text model, and from then on every voice note and audio
file of the company's conversations shows its text under the player a few seconds after it
arrives, received and sent alike. Attendants can ask for the transcript of an older audio with
"Transcrever". AI agents read what the customer said in the audio. The agency's masters cap the
audio minutes each company may transcribe per month on the connection, as they cap tokens.

## Must never

| Must never                                                                                              | Mechanism                                                                                                                                                                                                                                                                                                       | Criterion  |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Audio of a company that did not turn transcription on reaches a provider                                | `queueTranscription` reads the company's `ai_transcription` row in the same transaction that marks the message `pending`; the job re-reads it before calling                                                                                                                                                    | 3, 9       |
| The transcript of a contact marked "no bot" (`contacts.bot_disabled`) is read by a bot or AI agent turn | the existing AD-035/AD-036 entry checks stop every bot and AI turn for those contacts before any context is built; transcription itself is governed by the company switch (AD-046)                                                                                                                              | 10         |
| History-synced audio is transcribed automatically                                                       | `queueTranscription` runs only from a live `stored` media result or a send; history media is `on_demand` and reaches it only after "Baixar" + "Transcrever" or a live store                                                                                                                                     | 3          |
| A transcript reaches WhatsApp or the customer, or a flow bot matches on it                              | it lives only in `payload.transcript`; nothing in the send path or `bot-engine` flow matching reads it; only the timeline and `contextText` do                                                                                                                                                                  | 17, 28     |
| A company's audio goes to another agency's connection or another model                                  | the job loads the connection and model only through the company's `ai_transcription` row (composite FK `(connection_id, agency_id)`), never from the job payload                                                                                                                                                | 9          |
| A deleted message or contact leaves a copy of its transcript                                            | the transcript lives only in `messages.payload`; logs, caches and `ai_usage` hold no text                                                                                                                                                                                                                       | 6, 22      |
| A company spends past the audio minutes its agency allowed                                              | the job checks the company's month of `ai_usage.audio_seconds` against `monthly_audio_minutes_per_company` before every call; 0 blocks                                                                                                                                                                          | 13, 14     |
| A repeated request or a duplicate job pays the provider twice for one audio                             | each request has its own `attempt`; the job calls only while the stored transcript is `pending` with its `attempt`, and writes once (`where status = pending and attempt = <its attempt>`); a timeout is retried at most once and counts against the cap (a crash during a call can still repeat that one call) | 11, 12, 14 |
| A slow or hung provider holds the inbox or the bot                                                      | its own `transcribe` queue; one call per company in flight per process slot set (`takeSlot`, 2 per company); 60 s timeout; the bot waits at most 30 s                                                                                                                                                           | 12, 20     |
| The provider key, the audio or the transcript reaches logs                                              | logs carry ids, codes and durations only (AD-006); the key travels only in the request header                                                                                                                                                                                                                   | 22         |
| An attendant reads a transcript of a conversation they cannot see                                       | the transcript lives on the message; every read goes through `listMessages` under RLS; the "Transcrever" route 404s an invisible message                                                                                                                                                                        | 17         |
| Audio the customer deleted for everyone goes to the provider, or its transcript is kept or shown        | `queueTranscription` and the job refuse a message with `deleted_at`; the timeline hides `transcript` of a deleted message, as it hides the text                                                                                                                                                                 | 6          |
| A request reaches an internal address through a crafted connection URL                                  | the same `@superbaileys/ai` guarded client (AD-034)                                                                                                                                                                                                                                                             | 9          |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                                                                                                                                  | Verified by | Evidence                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI `POST /v1/audio/transcriptions` takes multipart `file` and `model`, answers `{ "text": ... }` with the default `response_format` `json`; accepts flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm up to 25 MB; recommended model `gpt-transcribe` (`whisper-1`, `gpt-4o(-mini)-transcribe` deprecated, shut down 2027-02-26); `language` must not be sent to `gpt-transcribe` | doc         | https://developers.openai.com/api/docs/guides/speech-to-text (read 2026-12-21)                                                                |
| The format is taken from the file name's extension, so the part's file name must end in the right one (`audio.ogg`)                                                                                                                                                                                                                                                                 | doc         | same page: "Supported input formats include ..." are listed by extension; OpenAI SDK sends the file name                                      |
| Groq serves the same route at `https://api.groq.com/openai/v1/audio/transcriptions` (models `whisper-large-v3-turbo`, `whisper-large-v3`), ogg included, 25 MB on the free tier, each request billed at least 10 s; it has a free plan                                                                                                                                              | doc         | https://console.groq.com/docs/speech-to-text (read 2026-12-21)                                                                                |
| The LiteLLM proxy serves `/v1/audio/transcriptions` with the same multipart form and forwards to OpenAI, Azure, Groq, Deepgram, Gemini, Mistral and others (`model_info.mode: audio_transcription`)                                                                                                                                                                                 | doc         | https://docs.litellm.ai/docs/audio_transcription (read 2026-12-21)                                                                            |
| Gemini's and Anthropic's OpenAI compatibility layers, OpenRouter and Ollama do not serve this route; a call there answers 404 (mapped `ai_model_not_found`) or another 4xx                                                                                                                                                                                                          | doc         | none of their OpenAI-compatibility pages lists audio transcriptions; the UI says which presets serve it and a failure is shown, never retried |
| None of these answers carries token usage for `json`, so spending is metered in audio seconds (WhatsApp's `seconds` field of the message)                                                                                                                                                                                                                                           | doc         | the OpenAI page shows `{ text }` only for `json`                                                                                              |
| WhatsApp voice notes arrive as `audio/ogg; codecs=opus`; other audio as `audio/mpeg`, `audio/mp4`, `audio/aac` or `audio/amr`                                                                                                                                                                                                                                                       | test        | `apps/wa-gateway/test` fixtures and `packages/db/test/media.test.ts` mimetypes; 04-inbox-media plan                                           |

No paid service is added: the agency brings its own connection (AD-034), and Groq's free plan,
a self-hosted Whisper behind LiteLLM, or OpenAI all fit. Nothing is a default.

## Shape

This reuses the agency's AI connections and their encrypted keys (AD-034), the guarded client of
`@superbaileys/ai`, the stored media in S3 (AD-019; voice notes the panel sends are already
OGG/Opus from ffmpeg in the api, AD-021, so the worker needs no ffmpeg), `takeSlot` (AD-021 review
fixes), `ai_usage` metering and the realtime `message` event. Every rule that changes an outcome
(whether an audio is queued, the budget, the states of a transcript, what the timeline and the AI
context show, the bot's wait) lives in `packages/db/src/transcription.ts` (new) and
`packages/bot-engine/src/ai.ts` (exists), both reached by package tests; the worker job and the
client are reached by worker and ai tests against a local fake provider.

1. A received audio is stored -> worker `processWaUpdate` (exists) `applyMediaResult` ->
   `queueTranscription` (new, db) checks the company's `ai_transcription` (door 1), the contact,
   the kind and the duration, sets `payload.transcript = { status: 'pending', attempt }` -> enqueue
   `transcribe` job (door 2), job id `transcribe-<messageId>-<attempt>`
2. An attendant sends a voice note or an audio file -> api `media-routes.ts` (exists) inserts the
   stored message -> step 1's `queueTranscription` after the commit
3. An attendant presses "Transcrever" or "Tentar de novo" -> `POST /messages/:id/transcription`
   (new route in `media-routes.ts`, exists) -> step 1's `queueTranscription` with `manual: true`
4. worker `transcribe` consumer (new, `apps/worker/src/transcribe.ts`) -> `prepareTranscription`
   (new, db: re-checks setting, contact, budget, `pending`; decrypts the connection) -> S3
   `GetObject` (exists, `@superbaileys/shared` media) -> `client.transcribe` (new, packages/ai) ->
   `applyTranscription` (new, db) writes `done`/`failed` once, records `ai_usage` with
   `source = 'transcribe'` and `audio_seconds` (door 3) -> realtime `message`
5. out: the timeline (`listMessages`, exists) returns `transcript` per message; `inbox.tsx`
   (exists) shows it under the player
6. A customer's audio reaches an AI step -> `bot-ai` job (exists) `prepareAiTurn` sees, while
   transcription is on, a customer audio of this turn younger than 30 s whose file or transcript
   is not ready -> `wait` (job delayed 2 s) -> once done, `contextText` reads `[áudio] <transcript>`

```mermaid
flowchart LR
    GW[wa-gateway exists] -- "1. wa.message.update media stored" --> WK[processWaUpdate exists]
    WEB[inbox.tsx exists] -- "2. send voice note" --> API[media-routes.ts exists]
    WEB -- "3. POST /messages/:id/transcription" --> API
    WK -- "1. queueTranscription" --> DB[(Postgres exists)]
    API -- "2, 3. queueTranscription" --> DB
    WK -- "1. transcribe job (door 2)" --> TQ[transcribe queue]
    API -- "2, 3. transcribe job" --> TQ
    TQ -- "4. transcribe.ts" --> S3[(S3)]
    TQ -- "4. /audio/transcriptions" --> AI[(agency AI connection exists)]
    TQ -- "4. applyTranscription + ai_usage" --> DB
    TQ -- "5. realtime message" --> WEB
    BA[bot-ai job exists] -- "6. wait while pending" --> DB
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | an audio message may carry `payload.transcript { status: pending \| done \| failed, text?, reason?, model?, at }`; `ai_usage.source` gains `transcribe` (readers branch on it: the usage report, `usedThisMonth`)                                                                                                                                                                                                                                                                                                               |
| stored data | nothing to migrate: new table, new nullable/defaulted columns, the `ai_usage_source_check` CHECK widened; old audio has no transcript and reads as none                                                                                                                                                                                                                                                                                                                                                                         |
| readers     | timeline (`listMessages` returns `transcript`); AI context (`contextOf`, `groupContextOf`, `contextText`); usage report (`usageReport` adds minutes); token budget (`usedThisMonth` sums tokens, transcribe rows carry 0 tokens so it is unchanged); conversation list preview (unchanged: still "audio"); contact history page (reads the same timeline component)                                                                                                                                                             |
| shared code | `applyMediaResult` returns the message id and kind as well - callers (`grep -rn "applyMediaResult"`): `apps/worker/src/wa.ts` (two), db tests; `ContextMessage` gains `transcript` - callers: `contextOf`, `groupContextOf` (db), `simulate` in `apps/api/src/bot-routes.ts` (builds context from the test chat, no audio: passes none), bot-engine tests; `workerSchema` gains S3 variables - callers: `apps/worker/src/main.ts`, config tests, `docker-compose.yml`, Coolify worker app; `UsageRow.source` gains `transcribe` |

```mermaid
erDiagram
    agencies ||--o{ ai_connections : "owns"
    companies ||--o| ai_transcription : "configures"
    ai_connections ||--o{ ai_transcription : "serves"
    conversations ||--o{ messages : "holds"
    companies ||--o{ ai_usage : "meters"
```

New: table `ai_transcription` (one row per company: `enabled`, `connection_id`, `model`),
column `ai_connections.monthly_audio_minutes_per_company` (default 300, 0 blocks), column
`ai_usage.audio_seconds` (default 0), and `messages.payload.transcript` (jsonb key, no column).
One-way constraints: `ai_transcription.company_id` unique; composite FK
`(connection_id, agency_id)` to `ai_connections` `ON DELETE RESTRICT` (door 1).
Since 45-aiconn-delete (AD-060) a switched-off row no longer holds its connection: deleting the
connection clears it, and the tab can clear the choice.

```mermaid
stateDiagram-v2
    [*] --> none
    none --> pending : stored audio and transcription on (auto), or Transcrever (manual)
    pending --> done : provider answered text
    pending --> failed : provider error, budget, setting off, unsupported, too long, empty answer
    failed --> pending : Tentar de novo
    done --> [*]
```

A `pending` that never ends (lost job, worker down for days) reads as `failed` `stale` in the
timeline after 10 minutes, so "Tentar de novo" appears (criterion 16).

## Surface

| Route                                | In                                                       | Out                                                           | Status                                                                                                                                                                                             | Who                                 |
| ------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `GET /companies/:id/transcription`   | -                                                        | `{ enabled, connectionId, model, usedSeconds, limitMinutes }` | 200; 401; 403 `forbidden` (not admin); 404                                                                                                                                                         | admins of the company, masters      |
| `PUT /companies/:id/transcription`   | `{ enabled, connectionId, model }`                       | same as GET                                                   | 200; 400 `invalid_body`, `model_required`, `connection_required`; 404 `connection_not_found`; 401; 403; 404                                                                                        | admins of the company, masters      |
| `POST /messages/:id/transcription`   | -                                                        | `{ transcript: { status: 'pending' } }`                       | 202; 401; 404 (invisible or missing); 409 `transcription_off`, `transcript_busy` (pending), `transcript_done`; 422 `not_audio`, `media_not_stored`, `audio_too_long`; 429 `audio_budget_exhausted` | anyone who can see the conversation |
| `PATCH /ai/connections/:id` (exists) | gains `monthlyAudioMinutesPerCompany` (integer 0-100000) | gains it                                                      | 200; 400 `invalid_body`; 401; 403; 404                                                                                                                                                             | masters                             |
| `GET /ai/usage` (exists)             | -                                                        | rows gain `audioSeconds`, `audioLimitMinutes`                 | 200; 401; 403                                                                                                                                                                                      | masters                             |

## Landing

| One-way door                         | Literal shape                                                                                                                                                                                                                                                                                                 | Alternative rejected                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Company setting table             | `ai_transcription (id, agency_id, company_id unique, enabled boolean default false, connection_id uuid not null, model text not null, created_at, updated_at)`, forced RLS with `app_company_visible`, composite FKs to `companies (id, agency_id)` and `ai_connections (id, agency_id)` `ON DELETE RESTRICT` | a column set on `companies`: mixes AI config into the tenant table and its policies; settings per AI agent: transcription also serves attendants with no agent |
| 2. Queue and job                     | queue `transcribe`, payload `{ type: 'transcribe', messageId, agencyId, companyId, attempt }`, job id `transcribe-<messageId>-<attempt>` (attempt = uuid per request, as media fetches do since 24-wa-groups), attempts 3, backoff exponential 10 s, `removeOnComplete`, `removeOnFail` 1 day                 | running it inside `bot-ai`: transcription serves attendants without any bot, and a slow audio would hold a bot slot                                            |
| 3. Metering in seconds               | `ai_usage.audio_seconds integer not null default 0`, `source = 'transcribe'` (the `ai_usage_source_check` CHECK of migration 0019 widened to `test`, `bot`, `transcribe`), token columns 0; budget `ai_connections.monthly_audio_minutes_per_company integer not null default 300`                            | converting seconds to tokens in the existing token budget: invents an exchange rate and lets audio eat the agents' chat budget silently                        |
| 4. Transcript in the message payload | `payload.transcript { status, text?, reason?, model?, at }` written with `jsonb_set` only on that key                                                                                                                                                                                                         | a `message_transcripts` table: one more RLS table and join for a 1:1 value that lives and dies with the message                                                |
| 5. Worker reads S3                   | `workerSchema` requires `S3_*` (as the gateway); the Coolify worker app gets the same shared variables before the deploy                                                                                                                                                                                      | the api transcribing: it has no queue consumers, and a request-path call would hold the api for up to 60 s                                                     |

- Nothing else in this change is hard to reverse

## Criteria

### S1: a received voice note shows its transcript (P1)

A company admin turns transcription on; a customer's voice note shows its text under the player.

**Acceptance Criteria**

1. WHEN a company admin opens Bots THEN the system SHALL show a tab "Transcrição" (after "Skills", before "Conexões de IA") with a switch "Transcrever áudios", a select of the agency's AI connections, a model field filled with the connection's default model, the line "Os áudios da empresa são enviados ao provedor da conexão escolhida para virar texto." and a "Salvar" button; WHEN they save THEN the api SHALL store the row, write audit `transcription.update`, and the page SHALL show "Salvo." only after a 200
   - no connection in the agency -> the tab says "Peça a um master para criar uma conexão de IA." and the switch is disabled; an attendant (not admin) -> no tab
2. IF `PUT /companies/:id/transcription` has `enabled: true` with an empty model THEN the api SHALL answer 400 `model_required`; with a connection of another agency THEN 404 `connection_not_found`
3. WHEN a received `audio` message's file becomes `stored` live (not a history message) AND the company's transcription is enabled AND the message has no transcript yet THEN the system SHALL set `payload.transcript = { status: 'pending', attempt }` and queue one `transcribe` job `transcribe-<messageId>-<attempt>`; only "Transcrever" or "Tentar de novo" creates another attempt
   - enabled -> pending + job; disabled -> no transcript key, no job; no `ai_transcription` row -> nothing; a second `stored` report for the same message -> no new attempt, still one job; a history message stored after "Baixar" -> nothing until "Transcrever"
4. WHEN the job runs THEN the worker SHALL read the file from S3 and POST it to `<baseUrl>/audio/transcriptions` as multipart `file` (file name `audio.<ext>` from the mimetype) and `model`, `response_format: json`, no `language`; WHEN the answer has a non-empty `text` THEN it SHALL store `{ status: 'done', text, model, at }` and publish realtime `message`
   - `audio/ogg; codecs=opus` -> `audio.ogg`; `audio/mpeg` -> `audio.mp3`; `audio/mp4` -> `audio.m4a`; `audio/wav` -> `audio.wav`; `audio/webm` -> `audio.webm`
5. WHEN the timeline lists an audio message with a transcript THEN it SHALL return `transcript { status, text? , reason? }` and the bubble SHALL show: `pending` -> "Transcrevendo…"; `done` -> the text under the player (at most 6 lines with "Ver mais" when longer); `failed` -> "Não foi possível transcrever." with the reason text
6. IF the message is deleted for everyone THEN the timeline SHALL return `transcript: null`, `queueTranscription` SHALL queue nothing, and a job that finds `deleted_at` SHALL end without a call or a write
   - deleted before stored -> no job; deleted while the job waits -> no call; deleted after `done` -> hidden
7. IF the mimetype is not one of ogg, mpeg/mp3, mp4/m4a, wav, webm, flac THEN the job SHALL store `failed` `unsupported_format` without calling the provider
   - `audio/aac` -> failed `unsupported_format`; `audio/amr` -> failed `unsupported_format`
8. IF the audio is longer than 600 s (WhatsApp `seconds`) or the file larger than 25 MB THEN `queueTranscription` SHALL store `failed` `audio_too_long` and queue nothing
   - 600 s -> queued; 601 s -> failed; no `seconds` and 24 MB -> queued
9. WHEN the job starts THEN it SHALL re-read the setting and IF transcription was turned off since THEN store `failed` `transcription_off` without calling; the call SHALL go through the guarded client (`assertHostAllowed`, no redirects, AD-034)
10. WHEN the conversation's contact has `bot_disabled` THEN its audio SHALL be transcribed like any other contact's, and no bot or AI turn SHALL run for it (the existing entry checks, unchanged)
    - `bot_disabled` contact, transcription on -> transcript done, no `bot-ai` job
11. WHEN a job runs THEN it SHALL call only if the stored transcript is `pending` with the job's `attempt`, and SHALL write with `where status = 'pending' and attempt = <its attempt>`, recording the `ai_usage` row in the same transaction as the write; a run that finds `done`, `failed` or another attempt SHALL not call
    - same job twice after the write -> one call, one row; an old attempt's job after "Tentar de novo" -> no call
12. IF the provider fails with a network error, a timeout (60 s) or 5xx/429 THEN the job SHALL retry (3 attempts, backoff from 10 s; a timeout is retried at most once) and after the last store `failed` with the mapped code (`ai_unreachable`, `ai_timeout`, `ai_rate_limited`, `ai_provider_error`); a 4xx other than 429 SHALL fail at once (`ai_model_not_found` for 404, `ai_auth_failed` for 401/403, `ai_bad_request` otherwise); an answer with empty `text` SHALL store `failed` `empty_transcript`
13. WHILE the company's transcribed seconds this UTC month on the connection reach `monthly_audio_minutes_per_company * 60` THEN the job SHALL store `failed` `audio_budget_exhausted` without calling; a limit of 0 blocks every call
    - limit 300 min, used 17,999 s -> call; used 18,000 s -> refused
14. WHEN a call ends with a transcript THEN the system SHALL insert one `ai_usage` row `source = 'transcribe'`, tokens 0, `audio_seconds` = the message's `seconds` (at least 1; without `seconds`, the file size divided by 4,000 bytes per second, rounded up), `model`, `connection_id`, `outcome = 'ok'`; a failed call records its outcome code with `audio_seconds` 0, except a timeout, which counts the audio's seconds (the provider may have billed it)
15. WHERE two audios of one company are transcribed at once THEN at most 2 calls per company SHALL be in flight (`takeSlot` `transcribe:slots:<companyId>`); a third job SHALL be delayed 3 s
16. WHEN the timeline lists a transcript `pending` for more than 10 minutes THEN it SHALL return it as `failed` `stale`

### S2: AI agents read what the customer said (P1)

**Acceptance Criteria**

17. WHEN `contextText` reads an audio message with a `done` transcript THEN it SHALL return `[áudio] <transcript>` clipped at `AI_CONTEXT_TEXT_MAX`; without one it SHALL return `[áudio]` as today (caption rules unchanged)
    - done "quero agendar" -> `[áudio] quero agendar`; pending -> `[áudio]`; failed -> `[áudio]`
18. WHEN `contextOf` and `groupContextOf` build the context THEN each message SHALL carry `transcript` = the text of a `done` transcript of a not-deleted message, else null
19. WHILE the company's transcription is enabled, WHEN a `bot-ai` turn is prepared AND one of the customer messages it consumes (direction `in`, newer than the last `out`, not deleted) is an audio created less than 30 s ago whose media is `pending`, or is `stored` with no transcript or a `pending` one, THEN `prepareAiTurn` SHALL return `wait` and the job SHALL be moved to delayed by 2 s without calling the model or taking a turn
    - media pending 5 s old -> wait; transcript pending 29 s old -> wait; 31 s old -> proceed with `[áudio]`; done -> proceed with the text; failed -> proceed; transcription off -> proceed at once
20. WHEN the transcript lands within those 30 s THEN the waiting turn SHALL run with the text and only once (the existing turn re-checks stay)

### S3: sent audio, "Transcrever" and the agency's cap (P2)

**Acceptance Criteria**

21. WHEN an attendant sends a voice note or an audio file AND the company's transcription is enabled THEN the api SHALL run `queueTranscription` after the commit (same rules as criterion 3)
22. The worker SHALL log per job only `messageId`, `companyId`, outcome code, duration and `audio_seconds`; never the text, the key or the file name
23. WHEN an attendant presses "Transcrever" on an audio with no transcript, or "Tentar de novo" on a `failed` one, AND transcription is enabled THEN `POST /messages/:id/transcription` SHALL answer 202 and the bubble SHALL show "Transcrevendo…"; the button is shown only when transcription is enabled for the company and the file is `stored`
    - transcript pending for at most 10 min -> 409 `transcript_busy`; pending for more (stale) -> 202, new attempt; done -> 409 `transcript_done`; not audio -> 422 `not_audio`; file not stored -> 422 `media_not_stored`; off -> 409 `transcription_off`; budget used up -> 429 `audio_budget_exhausted`; an invisible message -> 404
24. IF the api refuses "Transcrever" THEN the bubble SHALL show the error text and keep the button; it SHALL never show "Transcrevendo…" before the 202
25. WHEN a master edits an AI connection THEN the form SHALL show "Minutos de áudio por empresa/mês" (default 300, 0 blocks) and save it; the usage table SHALL show the minutes each company transcribed this month next to the tokens
    - "abc" -> 400 `invalid_body`; empty -> keeps the value; 0 -> saved, transcription blocked
26. WHEN the transcript of a visible message changes THEN every open timeline of that conversation SHALL refetch (realtime `message`, ids only)
27. The "Transcrição" tab, the bubble states and the buttons SHALL work at 1280x800 and 390x844 (e2e)
28. The system SHALL never send a transcript to WhatsApp nor use it to match a flow step: flow keyword and menu matching read only `messages.text` of text messages, as today
    - a flow waiting for "1" and an audio whose transcript is "1" -> the flow does not advance

## Side effects

| Item               | Applies?                                                 | Where                                                               |
| ------------------ | -------------------------------------------------------- | ------------------------------------------------------------------- |
| Audit sentence     | yes: `transcription.update`                              | criterion 1, `auditSentence`                                        |
| Tenant isolation   | yes: `ai_transcription`                                  | door 1, `findRlsGaps` test                                          |
| Access             | yes: three routes                                        | criteria 1, 2, 23                                                   |
| Error texts        | yes: new codes                                           | criteria 2, 7-13, 23                                                |
| Queue or job       | yes: `transcribe`                                        | door 2, criteria 3, 11, 12, 15                                      |
| Realtime           | yes: `message` on transcript change                      | criterion 26                                                        |
| Env var            | yes: S3 on the worker                                    | door 5                                                              |
| Migration          | yes: additive                                            | doors 1, 3                                                          |
| Screen or control  | yes: tab, bubble states, button, connection field        | criteria 1, 5, 23-25, 27                                            |
| Copy               | yes                                                      | criteria 1, 5, 23, 25                                               |
| Dependency         | no new package (undici `FormData` already there)         | -                                                                   |
| WhatsApp behaviour | no: nothing new reaches WhatsApp                         | -                                                                   |
| Contact data       | yes: transcripts are message content                     | backlog `lgpd` note                                                 |
| Logs               | yes                                                      | criterion 22                                                        |
| Paid service       | no: the agency's own connection; nothing paid by default | External behavior                                                   |
| Deploy             | yes                                                      | worker S3 variables before the merge                                |
| Docs               | yes                                                      | architecture queues, decisions, README, AGENTS.md of worker, ai, db |
| Decisions          | yes: AD-046                                              | doors 1-5                                                           |

## Out of scope

| Excluded                                              | Why                                                                                                                    |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Flow bots (menus, keywords) matching on transcripts   | flows wait for typed answers; a later backlog item if wanted                                                           |
| Searching the inbox by transcript text                | no inbox text search exists yet                                                                                        |
| Transcribing videos                                   | the request names voice notes; video audio is rarer and larger                                                         |
| A built-in or self-hosted Whisper service in compose  | the agency's connection (Groq free, LiteLLM, OpenAI) covers it without a new service; a compose profile can come later |
| Converting unsupported formats (aac, amr) with ffmpeg | ffmpeg runs only in the api (AD-021); those formats are rare in WhatsApp audio; they fail visibly                      |
| Editing a transcript by hand                          | not asked                                                                                                              |
| Translating transcripts                               | not asked                                                                                                              |
| Transcribing history-synced audio automatically       | its media is `on_demand` (AD-045); once an attendant downloads it, "Transcrever" covers it                             |

## Assumptions

| Assumption                              | Chosen default                                                                                                                      | Rationale                                                                                                                                                                                                                                                                | Confirmed? |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| Who configures                          | company admins (and masters), per company, in Bots › "Transcrição"                                                                  | same people who configure AI agents (AD-034); companies of one agency differ                                                                                                                                                                                             | y          |
| Budget unit                             | minutes per company per month on the connection, default 300, set by masters                                                        | providers bill audio by time; no token usage comes back                                                                                                                                                                                                                  | y          |
| What is transcribed automatically       | every stored audio (voice note or audio file), received and sent, 1:1 and groups, when enabled; history audio only on "Transcrever" | the ingest note says received and sent                                                                                                                                                                                                                                   | y          |
| Contacts with "no bot" (`bot_disabled`) | transcribed like any contact (option A)                                                                                             | the switch says only "the bot never answers this contact"; transcription serves the attendant and the bot never runs for them, so no agent reads it; option B honours AD-035's "never reach a model" literally but withholds transcripts from the contacts humans handle | y          |
| How long the bot waits                  | 30 s from the audio's arrival                                                                                                       | a voice note of up to a minute is usually transcribed in a few seconds; past that the agent answers as today                                                                                                                                                             | y          |
| Longest audio                           | 600 s                                                                                                                               | longer audios are rare in support chats and cost more; they fail with a clear reason                                                                                                                                                                                     | y          |
| Language                                | not sent: the provider detects it                                                                                                   | `gpt-transcribe` refuses `language`; customers may speak other languages                                                                                                                                                                                                 | y          |

**Open questions:** none - all resolved or logged above.

## Answers

Answers by the product-owner proxy for Renato (2026-12-21), verbatim:

- Q1 Who configures: "Accept: company admins and masters, per company, Bots > \"Transcrição\" tab with a switch, a connection and a model. Reason: AD-034 already has masters own connections and company admins pick one, and transcription also serves companies that have no AI agent." - criterion 1, Assumptions row 1
- Q2 Budget unit: "Accept: minutes per company per month on the AI connection, set by masters, default 300, 0 blocks, metered as `audio_seconds` in `ai_usage`." - criteria 13, 14, 25, door 3
- Q3 What is transcribed automatically: "Accept: every stored audio (voice note or audio file), received and sent, 1:1 and groups, while transcription is on. History-synced audio is transcribed only by \"Transcrever\"." - criteria 3, 21, 23
- Q4 Contacts with `bot_disabled`: "Option A: transcribe them like any contact. ... AD-035's \"never reach a model\" was written for the AI step's context and should be read that way. The company switch is the opt-out control." - criterion 10, Must never, AD-046
- Q5 Wait: "Accept: 30 s from the audio's arrival, then the turn goes ahead with the bare \"[áudio]\" label." - criteria 19, 20
- Q6 Longest audio: "Accept: 600 s and 25 MB; anything longer fails visibly with `audio_too_long`." - criterion 8
- Q7 Language: "Accept: do not send it; the provider detects it." - criterion 4
- Q8 Must never: "(a) History-synced (`on_demand`) audio is never transcribed automatically. (b) A transcript never reaches WhatsApp or the customer, and flow bots never match on it. (c) A company's audio goes only to a connection of its own agency, with the configured model. (d) Deleting a message or contact (LGPD erasure) leaves no copy of the transcript anywhere." - Must never rows, criteria 3, 9, 22, 28
- Escalation check: "Paid service: none added. ... Vision: nothing contradicts it. ... Irreversible: nothing. ... Nothing needs to go to Renato." - Assumptions (no paid service), AD-046

## Differences from the source

None - no binding visual source; the request is text.

## Sources

- Backlog item `transcribe` (dashboard Backlog, 2026-12-20, ingest note 2026-12-20) - binding - scope
- AD-035 (phase 2 roadmap, "after 7: ... audio transcription") - binding - order
- https://developers.openai.com/api/docs/guides/speech-to-text, https://console.groq.com/docs/speech-to-text, https://docs.litellm.ai/docs/audio_transcription - non-binding - external behavior
