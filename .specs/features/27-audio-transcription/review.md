verified_sha: 0d596e73abbb684d426a17518b26860e83dc3866
fix_pass_sha: 13a0f1785d2634b39841d724da18e26cbfb65861

# Review: 27-audio-transcription

Scope: every commit after 0f02ed49 (42a1ce7..0d596e7) plus the uncommitted `**Review:**` line in plan.md.

## Verdict

**Changes needed.** Most of the work matches the request, the plan and the Q1-Q8 answers. The setting, queueing,
the job, the bot's wait, the AI context, the "Transcrever" route and the usage column all behave
as specified in the running app and the package tests. Four problems were confirmed by a probe:

1. A transcript can be cut off with no way to read the rest.
2. A deleted-for-everyone audio keeps its transcript text.
3. Two concurrent jobs can spend past the audio cap.
4. The usage table counts a transcription that never called the provider as a call.

## How it was checked

- I read the request, the plan's `## Answers` (Q1-Q8 and the escalation check), every criterion and every `## Must never`
  row against the code: `packages/db/src/transcription.ts`, `bot-ai.ts`, `inbox.ts`, `media.ts`,
  `ai.ts`, `apps/worker/src/transcribe.ts`, `wa.ts`, `main.ts`, `apps/api/src/transcription-routes.ts`,
  `media-routes.ts`, `packages/ai/src/client.ts`, `packages/bot-engine/src/ai.ts`, the web files and the migrations.
- Running app: api, worker and web (`pnpm dev` per app) ran against a **throwaway database `sb_review27`**
  (created empty, migrated by the api, seeded with `e2e/seed.ts`, dropped at the end) and Redis db 7.
  The dev database `superbaileys` was not touched. I reached the extra states by inserting rows into the throwaway
  copy: an 8-line transcript, a 278-character transcript, a 600-character transcript, a fresh pending, a stale
  pending, a deleted message with a done transcript, and an outgoing audio with a transcript. Two connections
  were created there: Groq and Gemini, with fake keys. No S3 object was written: jobs for seeded audios end
  `media_not_stored` before any provider call.
- Playwright at 1280x800 and 390x844. Scratch scripts and screenshots are in `/tmp/rev27/`
  (`ui.js`, `save.js`, `conn.js`, `click.js`, `probe-*.mts`, `shots/`).
- Package tests run (all passed): db `transcription.test.ts` (18), db `bot-ai.test.ts` (30), worker
  `transcribe.test.ts` (6), api `transcription-api.test.ts` (4), ai (60), bot-engine (73). The background
  `pnpm e2e` finished `rc=0` with `transcription.spec.ts` passing on desktop and phone.

## Capture inventory

The captures folder does not exist and the plan says "no binding visual source". So there is no capture to
inventory and no capture table. Instead, these are the screen states checked against the spec text at both sizes:

### Bots › Transcrição (1280x800 and 390x844)

| Thing drawn                                                                                      | Result                                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Tab "Transcrição" after "Skills", before "Conexões de IA"                                        | same (admin: Fluxos, Agentes de IA, Skills, Transcrição; master: also Conexões de IA last)                                                 |
| Switch "Transcrever áudios"                                                                      | same (checkbox)                                                                                                                            |
| Select of the agency's connections                                                               | same; presets with no transcription are marked "(não transcreve áudio)"                                                                    |
| Model field filled with the connection's default model                                           | differs, approved by settled-mid-build (3): per-preset suggestion (Groq -> `whisper-large-v3-turbo`), empty for Gemini/custom              |
| LGPD line "Os áudios da empresa são enviados ao provedor da conexão escolhida para virar texto." | same, verbatim                                                                                                                             |
| "Salvar"; "Salvo." only after a 200                                                              | same (a PUT with an empty model answered 400 and showed "Informe o modelo de transcrição."; the next PUT answered 200 and showed "Salvo.") |
| No connection: "Peça a um master para criar uma conexão de IA." + disabled switch                | same (Salvar disabled too)                                                                                                                 |
| "Usados este mês: 0 de 300 min"                                                                  | same, shown once a connection is saved                                                                                                     |
| No side scroll; Salvar reachable                                                                 | same at both sizes (phone: Salvar at y=692 above the bottom bar)                                                                           |

### Audio bubbles in the conversation (1280x800 and 390x844)

| Thing drawn                                                                    | Result                                                                                                          |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `pending` -> "Transcrevendo…" (italic, muted)                                  | same                                                                                                            |
| `done` -> text under the player                                                | same (in and out bubbles)                                                                                       |
| `done`, more than 6 lines -> clamp with "Ver mais"                             | **differs**: 8-line text (98 chars) and 278-char text are clamped to 6 lines with **no** "Ver mais" (Finding 1) |
| `done`, 600 chars -> clamp + "Ver mais"                                        | same                                                                                                            |
| `failed` -> "Não foi possível transcrever." + reason                           | same ("… Formato de áudio não suportado.", "… O arquivo do áudio não está disponível.")                         |
| Stale pending (>10 min) -> failed `stale` + "Tentar de novo"                   | same ("A transcrição demorou demais.")                                                                          |
| No transcript, transcription on, file stored -> "Transcrever"                  | same                                                                                                            |
| Deleted message -> no transcript shown                                         | same ("Mensagem apagada", text absent from the page)                                                            |
| Refused "Transcrever" -> error text, button kept, never "Transcrevendo…" first | same (409 -> "A transcrição de áudio está desligada para esta empresa."; 429 -> "O limite de minutos…")         |
| No side scroll                                                                 | same at both sizes                                                                                              |

### Conexões de IA (master)

| Thing drawn                                           | Result                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| Field "Minutos de áudio por empresa/mês", default 300 | same                                                                    |
| "abc" refused                                         | same (client-side "O limite de áudio vai de 0 a 100.000 minutos.")      |
| Usage table: minutes next to tokens                   | same ("Áudio transcrito": "0 de 300 min"); see Finding 4 for "Chamadas" |

## Findings

1. **A transcript can be cut off with no way to read the rest (criterion 5).** `Transcript` in
   `apps/web/app/inbox.tsx` always clamps to 6 lines but shows "Ver mais" only when
   `text.length > 280`. Probe (browser, throwaway DB): a done transcript `"linha 1\n…\nlinha 8 escondida"`
   (98 chars) rendered `clientHeight 126 / scrollHeight 168`, with no button, at 1280x800 and at 390x844. A
   278-character single paragraph rendered `126 / 147`, with no button, at both sizes, and its tail "FIM-270" is hidden.
   The attendant cannot read the end of what the customer said. Settled-mid-build (4) fixes the 280-char rule,
   but it does not approve hiding text: the clamp and the button need the same condition (for example, measured overflow).
2. **A deleted-for-everyone audio keeps its transcript (Must never row "…or its transcript is kept or shown";
   Q8 (d) "Deleting a message … leaves no copy of the transcript anywhere").** The delete path
   (`applyMessageUpdate` `deleted`) only sets `deleted_at`, and nothing removes `payload.transcript`. Probe
   (`/tmp/rev27/probe-delete.mts` on the throwaway DB): `applyMessageUpdate({…, waMessageId: 'E2E-AUDIO-1',
   change: 'deleted'})` returned the changed conversation. Afterwards
   `select deleted_at is not null, payload->'transcript'->>'text'` gave
   `t | Oi, queria saber se vocês entregam no sábado de manhã.`. The timeline and the AI context hide it, as the
   mechanism says, but the row's wording ("kept") and the quoted reply ask for it to be gone. (The message's own `text` is
   also kept on delete today, so this follows the existing rule. The quoted reply asks for more.)
3. **Two in-flight jobs spend past the company's audio cap (Must never "A company spends past the audio minutes
   its agency allowed").** `prepareTranscription` checks the month's sum, the call runs outside any transaction,
   and `applyTranscription` inserts later. Two jobs (the allowed 2 slots per company) both pass the check. Probe
   (`/tmp/rev27/probe-budget.mts`): cap 1 min (60 s), 55 s already used, two pending 9 s audios. Both
   `prepareTranscription` calls returned `call`, and after both `applyTranscription` calls the month's sum
   was **73 s against a 60 s cap**. Criterion 13 already lets one call cross the cap (17,999 s -> call). The
   concurrent case adds up to one more audio (≤600 s) per company.
4. **The usage table counts a transcription that never reached the provider as a "Chamada".** When the S3 file
   is missing, `processTranscribe` writes a usage row (`outcome media_not_stored`, 0 s) through
   `applyTranscription`, and `usageReport` counts every row as a call. Probe (running app, throwaway DB): "Tentar de
   novo" on a stale pending audio whose file is not in S3. The worker logged `status failed, code media_not_stored`,
   `ai_usage` got `transcribe|media_not_stored|0`, and `/api/ai-usage` showed `"calls":1` ("Chamadas 1") for
   Romantize/Groq, although no request left the worker. The other refusals in `prepareTranscription` (off, unsupported,
   budget) write no row, so this one is inconsistent.

## Notes

- The first timed-out call is retried without a usage row, so the cap does not see what the provider may have billed for it. Approved by settled-mid-build (5), but the Must never row says a timeout "counts against the cap".
- Groups: group voice notes start `on_demand` (AD-043). They are transcribed only after someone presses "Baixar", and group AI turns never wait for them. This fits Q3's "every stored audio" but not the Problem's "a few seconds after it arrives".
- `audioNotReady` in a group counts any participant's audio newer than the last `out`, not only the audios the run consumes, so a run can wait up to 30 s for someone else's audio.
- Audit: changing only the model or the connection while the setting stays on writes "ligou a transcrição de áudio com a conexão …".
- Settings: the preselected connection is the first in the list, even a preset that does not transcribe (Gemini in the probe). Switching connection keeps the previous model (an OpenAI `gpt-transcribe` stays when Groq is chosen).
- Settings: "Salvo." stays on screen after later edits, until the next save.
- Connection form: nothing says that 0 blocks transcription. `parseBudget` strips dots, so "1.5" saves 15 minutes (same parser as the token budget).
- Manual "Transcrever" on an audio that is too long while the budget is used up answers 429 `audio_budget_exhausted`, not 422 `audio_too_long`: the budget is checked first.
- "Transcrever" stays offered when the budget is used up. Pressing it shows the 429 text and keeps the button, which matches criterion 24.
- Lost enqueue (Redis down after the commit) leaves `pending` until it reads as stale after 10 minutes. This is documented in `wa.ts` and covered by criterion 16.
- `canTranscribe` does not exclude `internal` messages, so the route would answer 422 `not_audio` there. This is theoretical: notes are not audio.
- Error codes are `ai_auth` and `ai_provider_error`, not `ai_auth_failed` and `ai_bad_request`: approved by settled-mid-build (2).
- Deploy: the Coolify worker app needs the `S3_*` variables before this merges (door 5). This could not be checked from here.
- Phone screenshots show the Next.js dev indicator ("N") over the bottom bar. It appears only in dev and is not from this change.
- Housekeeping: Redis db 7 on the dev Redis still holds about 32 BullMQ keys from the review run. The throwaway database was dropped.
