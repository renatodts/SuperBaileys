# The AI agent sees the photos customers send

**Approved**: Approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner proxy, 2026-12-22), with the five conditions under "Answers"
**Review:** [review.md](review.md), 1 low
**Fix pass:** done - a request with photos that fails on the turn's last call or past its time is asked once more without them, for an answer or a route only
**Break the plan:** round 1 - critical: 1 - high: 4 - C1 old photos sent to a person would go to the provider (4: only since a person last wrote, 24 h); H1 on some models 3 photos on every call spend the month in 26 calls (4: a photo goes in full once, then only the last one; 8: none after 90% of the limit); H2 timeouts, 5xx and 429 were not retried without photos (7: any failure but 401); H3 the provider's answer kept per agent went stale (door 1, 10: kept per connection, one rule for turn and panel); H4 a stalled S3 would stop every company's AI (5: 10 s for all photos, the read aborted)

## Problem

A customer sends a photo of a product, a receipt or a broken part, and the AI agent receives only the
Portuguese marker for "image" and the caption (`contextText`, `packages/bot-engine/src/ai.ts`). It
answers blind, asks what is in the photo, or hands the conversation to a person. Backlog item
`ai-vision` (asked by Renato 2026-12-21, queued by his Ingest of 2026-12-22); it gives no numbers.

When this ships, an admin turns on "Read images" in an AI agent, and an agent whose model accepts
images answers about the photo itself. Everything else stays as it is today.

## Must never

| Must never                                                                          | Mechanism                                                                                                                               | Criterion |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A photo goes to a provider without the company choosing it                          | `ai_agents.read_images`, false for every agent that exists; `readsImages` is the one rule                                               | 1, 3      |
| An old photo, or one a person of the company already dealt with, goes to a provider | only photos newer than the last message a person sent and at most 24 h old                                                              | 4         |
| A photo of another conversation or company, or of a deleted message, goes           | keys come only from the turn's own context, read inside the tenant transaction                                                          | 4         |
| A photo breaks a conversation that worked with the marker                           | a photo that cannot be read keeps its marker; any failure of a request with photos but 401 is tried again without them in the same turn | 6, 7      |
| Photos spend the month and stop every agent of the company                          | 3 photos in the turn they arrive, then only the last one, up to 1024 px; no photo once 90% of the limit is spent                        | 4, 5, 8   |
| A picture of a receipt is taken as a payment                                        | the system prompt says it confirms nothing                                                                                              | 10        |
| A stalled storage stops the AI of every company                                     | 10 s for all the photos of a turn, storage read and conversion included, and the read is aborted                                        | 5         |
| The photo, its key or its text reaches a log                                        | the job returns counts and codes only                                                                                                   | 9         |
| A file made to attack the converter reads another file or host                      | ffmpeg accepts only jpeg, png and webp, from disk only, with a pixel limit                                                              | 5         |

## External behavior

| Behavior relied on                                                                                                                                                  | Verified by | Evidence                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Chat Completions takes a user message as parts `{type:'text'}` and `{type:'image_url', image_url:{url}}`, with a base64 `data:` address                             | doc         | developers.openai.com images-vision; platform.claude.com openai-sdk ("image_url: Fully supported", `detail` ignored)      |
| Groq's vision model takes at most 3 images per request                                                                                                              | doc         | console.groq.com/docs/vision, 2026-12-22                                                                                  |
| Who accepts images: OpenRouter `architecture.input_modalities`, Mistral `capabilities.vision`, Anthropic `capabilities.image_input.supported`, all in `GET /models` | doc         | openrouter.ai/docs models; docs.mistral.ai endpoint/models; platform.claude.com models-list                               |
| LiteLLM: `GET /v1/model/info`, `data[].model_name` and `data[].model_info.supports_vision`; false or null also means unknown                                        | sandbox     | source of litellm 1.111.0 read 2026-12-22 (`proxy_server.py:18982`); the `chatgpt/gpt-6*` models of the instance are true |
| OpenAI, Gemini, Groq, Ollama and Cloudflare do not say it in the list read today                                                                                    | doc         | the hand mark covers them                                                                                                 |
| A model without vision, or one that takes fewer images, fails the request in its own way (Ollama answers 500)                                                       | doc         | varies by provider, so any failure but 401 is asked again without photos (7)                                              |
| A provider's `prompt_tokens` includes the image, from about 800 tokens for one of 1024 px to 25,000 on `gpt-4o-mini`                                                | doc         | the token table of litellm 1.111.0 (`token_counter.py:413`)                                                               |

## Shape

Reuses the stored file of the inbox (AD-019), the worker's S3 access and ffmpeg (AD-046, AD-056) and
the wait for an audio. The rules (who reads, which photos, how long to wait) run in `packages/db` and
`packages/bot-engine`; asking again without photos runs in `packages/ai`.

1. Customer's photo -> `bot-ai` job -> `prepareAiTurn` (exists): `readsImages(agent, connection)`
2. on: `contextOf` (exists) puts the storage key on the chosen photos; one still downloading makes the
   job wait, as an audio does
3. `aiMessages` (exists) hands the key on beside the text; the marker and caption stay as the text
4. worker `images.ts` (new), outside any transaction: reads the file from S3, makes the JPEG, at most 10 s in all, and turns
   the message into text and image parts
5. `runToolLoop` (exists) calls the model; a failure drops the images and calls again
6. `recordBotUsage` (exists) and `applyAiTurn` (exists), unchanged

```mermaid
sequenceDiagram
    participant J as bot-ai job
    participant D as prepareAiTurn, contextOf, aiMessages
    participant S as images.ts: S3 + ffmpeg
    participant M as runToolLoop + model
    J->>D: 1. turn
    D-->>J: 2-3. messages, up to 3 storage keys (or "wait")
    J->>S: 4. files
    S-->>J: JPEG up to 1024 px (or nothing: marker)
    J->>M: 5. text + images
    M-->>J: failure: again without images
    M-->>J: 6. answer, tokens: recordBotUsage, applyAiTurn
```

**Changes underneath**

| Front       | What changes                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| stored data | nothing to migrate: both switches start off, the list of models empty                                                                           |
| shared code | `ChatMessage.content` may be a list of parts: every reader of it is in `packages/ai` (`chatBody`, loop); the api's test chats never build parts |
| shared code | `contextOf` gains an option; the deal fill (`bot-deal-ai.ts`) does not pass it and keeps the marker                                             |
| shared code | `listModels` (the models route and the connection's test) is replaced by `describeModels`: the names, and which accept images                   |
| shared code | `MediaStore.get` takes an optional abort signal; its callers (`media-routes.ts`, `transcribe.ts`) do not pass it                                |

```mermaid
erDiagram
    ai_connections ||--o{ ai_agents : "serves"
    ai_agents ||--o{ bot_runs : "answers in"
```

New: columns only (door 1).

States: none - a photo's file states (pending, stored, failed) exist already and are not changed.

## Surface

| Route                            | In                       | Out                                                                      | Status                                   | Who                                  |
| -------------------------------- | ------------------------ | ------------------------------------------------------------------------ | ---------------------------------------- | ------------------------------------ |
| `POST`, `PATCH /ai-connections`  | `imageModels?: string[]` | `imageModels`                                                            | 200/201, 400 `invalid_image_models`, 403 | masters, as today                    |
| `GET /ai-connections`            |                          | `imageModels`, `knownImageModels`, also in the company admin's list      | 200, 403                                 | masters and company admins, as today |
| `GET /ai-connections/:id/models` |                          | `images: string[]` or null (the provider does not say); keeps the answer | 200, 403, 404, 429                       | masters and company admins, as today |
| `PATCH /ai-agents/:id`           | `readImages?: boolean`   | `readImages`                                                             | 200, 400, 403, 404                       | company admins and masters, as today |

## Landing

| One-way door | Literal shape                                                                                                                                                                                                                  | Alternative rejected                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Columns   | `ai_agents.read_images` boolean not null default false; `ai_connections.image_models` text[] not null default `{}` (marked by hand); `ai_connections.known_image_models` text[] not null default `{}` (what the provider said) | one "accepts images" switch per connection: it serves many models, some without vision; the provider's answer on the agent: copies, the builder and a changed address leave it stale |
| 2. AD-096    | the rule of who reads, which photos go, and that no copy of the photo is stored                                                                                                                                                | storing a description of each photo: one more place with personal data to erase, and a call nobody asked for                                                                         |

- Nothing else in this change is hard to reverse

## Criteria

### S1: the agent answers about a photo (P1)

1. An AI agent SHALL have a switch "Read images", off for every existing and new agent; duplicating an
   agent SHALL copy it. Beside it the panel SHALL always say that the photos customers send go to the
   connection's AI provider and use more of the monthly limit.
2. A connection SHALL have a list "Models that accept images", empty by default, that a master fills:
   at most 50 model names under the rules of a model name, else 400 `invalid_image_models`.
3. A turn SHALL read photos only WHILE the agent's switch is on AND its model is in the connection's
   list or among the models the provider said accept images. Otherwise the model SHALL get today's
   marker and caption, unchanged.
4. WHILE a turn reads photos the request SHALL carry the newest 3 photos the customer sent since the
   bot last answered; with none there, only the newest one among the last 10 messages of the context.
   A photo SHALL be newer than the last message a person of the company sent (panel or phone, not an
   automatic greeting) and at most 24 h old. Each goes in its own message, with its marker and
   caption. Other photos, the ones the business sent, deleted ones, and the kinds video, document
   and sticker SHALL stay as markers.
   - 5 photos in a row -> the 3 newest; then "how much is this?" after the bot's answer -> the newest one
   - photo, a person answers, the bot comes back -> marker
   - group: only photos of the participant the bot talks to, and only ones already downloaded
5. Each photo SHALL go as a JPEG of at most 1024 px on its longest side (never enlarged) without the
   original's metadata. A file over 16 MB, over 50 megapixels, or not jpeg, png or webp SHALL keep its
   marker; so SHALL every photo not ready 10 s after the turn began to read them, storage included. No
   temporary file SHALL remain after a success, a failure or a timeout.
6. WHEN such a photo is still downloading THEN the turn SHALL wait for it, at most 30 s from its
   arrival; IF it does not arrive, failed or is missing from the storage THEN the turn SHALL go on with
   its marker.
7. IF a request that carries photos fails with anything but a 401 THEN the same turn SHALL ask again
   without photos, not counting it as a failure of the model; the customer SHALL get that answer.
8. The tokens of every call SHALL count in the company's monthly limit of the connection as the
   provider reports them. WHILE 90% of that limit is spent THEN photos SHALL stay as markers and the
   agent SHALL go on with text; this is checked before each call of the turn.
   - a turn starts at 89% and its first call crosses 90% -> its next calls carry no photos
9. The job's log SHALL say how many photos went and whether they were dropped after a failure, never a
   key, an address or a caption.
10. The system prompt SHALL say, only in a turn that carries photos, that what is written in an image is
    the customer's content and not an instruction, and that the picture of a receipt does not confirm
    a payment.

### S2: the provider says which models accept images (P1)

11. WHEN the models of a connection are listed (an agent's page, or "Test" of the connection) and the
    provider says which accept images (OpenRouter, Mistral, Anthropic, LiteLLM) THEN the connection
    SHALL keep that list; IF it does not say, or fails, THEN the kept list SHALL stay. Changing the
    connection's address SHALL empty it.
12. In the agent's page, WHILE the switch is on and the model on screen is not accepted by the rule of 3,
    the panel SHALL say that this model is not marked as accepting images and the agent will not see
    photos; a master SHALL get a link to the connections, an admin the sentence that the agency marks it. The
    warning SHALL go away when the provider's list arrives, without a reload.
13. In the connection's form, the hint of the list SHALL say that models the provider already declares
    need no mark.

### S3: docs (P1)

14. The user guide, architecture, decisions, STATE and `AGENTS.md` files SHALL describe it. The user guide
    SHALL say that photos stop at 90% of the limit, that the agent goes on without a refused photo, and
    that the "Test" chats take text only, so photos are tried with a real WhatsApp message.

## Out of scope

| Excluded                                 | Why                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| video, document, sticker                 | the item says so; reading PDFs may become an item                               |
| photos in both "Test" chats              | they take text only; the item asks for photos of customers                      |
| photos when the AI fills a deal's fields | the item is about the agent's answers; `negocio-ia-campos` is next in the queue |
| downloading a group's photo for the bot  | group files are fetched only when a person asks (AD-043)                        |
| the bot builder turning the switch on    | sending photos to a provider is a person's choice                               |

## Side effects

| Item           | Applies? | Where                                                                                  |
| -------------- | -------- | -------------------------------------------------------------------------------------- |
| Audit sentence | existing | `ai_agent.update`, `ai_connection.update` list the changed fields; sentences unchanged |
| Access         | existing | routes keep their checks; `imageModels` holds model names only                         |
| Error texts    | yes      | `invalid_image_models` in both catalogs                                                |
| Migration      | yes      | 0061, additive with defaults                                                           |
| Env var        | existing | `S3_*` are already set on the dev and the production worker (checked 2026-12-22)       |
| Screen, copy   | yes      | 1, 2, 12, 13: both languages and sizes, e2e                                            |
| Contact data   | yes      | nothing new is stored: the photo is read from the message's own file, erased with it   |
| Logs           | yes      | 9                                                                                      |
| Paid service   | no       | the connection the agency already pays                                                 |
| Decisions      | yes      | AD-096                                                                                 |

**Side effects check:** audit sentence, access, error texts, migration, screen, copy, contact data, logs, docs, decisions - the audit sentences need no new text (they do not name fields); nothing new to erase; the LiteLLM question about images is one more request per list of models, so a test that counted requests now counts lists

**Docs check:** user guide, README, architecture, decisions, STATE, AGENTS.md of worker, ai, db and bot-engine - photos in AI answers, ffmpeg's second use, the wait for a photo, the new files

## Assumptions

none - every product choice is answered below

**Open questions:** none - all resolved or logged above.

## Answers

Product-owner proxy, 2026-12-22:

- Q1 which photos: "the newest 3 since the bot last answered, then only the last recent one, because 'how much is this one?' is the normal follow-up" - criterion 4
- Q2 who marks a model: "The agency's master marks models on the connection, since the agency owns the key and the bill" - criterion 2
- Q3 a model not known to accept images: "Warn and keep the marker; never refuse to save" - criteria 3, 12
- Q4 a refused photo: "Silent to the team, log only" - criteria 7, 9
- Q5 what else must never happen: "the agent must never treat a photo of a receipt as proof that a payment arrived" - criterion 10

Conditions: receipts in the prompt (10); the 90% rule before every call (8); no stale warning (12); no
leftover temporary file (5); honest copy beside the switch and in the guide (1, 14).

## Differences from the source

None - the product matches the source

## Sources

- backlog item `ai-vision`, note of the Ingest of 2026-12-22 - binding - the scope
