# Inbox media: agents see, play and download the customer's audio, images and documents, and send their own

**Approved**: 2026-12-20 - product-owner proxy: "Aprovado por procuração: o plano 04-inbox-media está aprovado como escrito, com Q1–Q9 aplicadas, incluindo as duas linhas novas de \"Must never\" (limite de envio para mídia e teto de tempo e concorrência do ffmpeg)." - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** pending
**Fix pass:** pending
**Break the plan:** round 1 - critical: 0 - high: 7, all changed the plan: H1 a re-upload request has no deadline in Baileys and goes to the business's own phone: the gateway bounds it at 30 s and treats a timeout as a failed attempt (criterion 6, External behavior row 2); H2 a fetch can be lost (enqueue after commit fails, number stopped, job killed): every inbound retry re-adds the job while the row is still `pending`, and a delayed `wa.media.expire` job fails a still-pending media after 24 h, as sends do (criteria 1, 24, door 2); H3 a media the customer deleted for everyone is never listed with a url, served or fetched (criteria 5, 10, Must never); H4 a `clientMessageId` reused across the text and upload routes answers 409 `duplicate_client_message_id`, and the composer draws a new id whenever the attachment changes (criteria 18, 21); H5 fetches are also capped per gateway process (`WA_MEDIA_CONCURRENCY`, default 2) (criterion 2, Must never); H6 media responses are `Cache-Control: no-store` (criterion 9); H7 Ogg/Opus playback in Safari is not certain, so the api also serves an audio as `audio/mp4` converted by ffmpeg on request and the player offers both sources (criterion 25)

## Problem

A customer who sends a voice note, a photo of a receipt or a PDF reaches an agent as a grey label.
The gateway turns every WhatsApp media message into a `wa.message.inbound` event carrying only
metadata (`media.mimetype`, `fileName`, `seconds`, `directPath`, `mediaKey`), the worker stores
that metadata in `messages.payload.media` (`packages/db/src/inbox.ts`, `ingestInbound`), and the
panel shows `[Áudio 0:12]`, `[Imagem]` or `[Documento] nota.pdf` with nothing to open
(`apps/web/app/inbox.tsx`). The bytes are never fetched, so they are lost once WhatsApp drops them
from its media servers. An agent cannot send anything but text: the reply route takes `text` only
(`apps/api/src/routes.ts`, `POST /conversations/:id/messages`) and the send contract has no media
(`packages/shared/src/wa.ts`, `waSendSchema`). In Brazil a large share of customer messages are
voice notes, so the agent has to pick up the phone to listen, which is what the shared inbox exists
to avoid. Evidence: the repository at `0dd5ffb` (2026-12-20); the vision doc
(https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV, read 2026-12-20): "conversas em tempo real com
texto, áudio, imagem, documento, figurinha" (Recursos do MVP), "Mídia: áudios, imagens e documentos
vão para um armazenamento S3 (ou MinIO), e o banco guarda só o endereço" (Pontos de atenção),
`media.store` - "worker baixa a mídia recebida e grava no armazenamento S3" (Eventos da fila); the
product-owner proxy put this feature before the CRM (03-inbox Q1, `.specs/STATE.md` Backlog).

When this ships, a received image or sticker shows inline in the conversation, a voice note or
audio plays in the timeline, a video plays, and a document shows its name and size with a
download; while the file is still being fetched the bubble says so, and when WhatsApp no longer
has it the bubble says it is unavailable. An agent attaches an image, a document or an audio file
(with an optional caption for images and documents), or records a voice note in the browser, and
the customer receives it as a normal WhatsApp image, document, audio or voice note.

## Must never

| Must never                                                                                                                                               | Mechanism                                                                                                                                                                                                                                                                                                                                                         | Criterion |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A user downloads or plays a file of a conversation they cannot see (another company or agency), including from the browser cache after logout or removal | the file is served only by `GET /messages/:id/media`, which reads the message row through `withTenant` (RLS, AD-003, AD-018) and answers 404 for an invisible id; responses are `Cache-Control: no-store`; the bucket is never public and no presigned or direct S3 URL reaches a browser; S3 keys carry agency and company ids and are built only by the server  | 9, 10     |
| A file the customer deleted for everyone is still shown or served (03-inbox Q4: agents see "Mensagem apagada")                                           | `listMessages` returns no `url` for a deleted message, `GET /messages/:id/media` answers 404 for it, and the gateway skips a fetch whose row is already deleted                                                                                                                                                                                                   | 5, 10     |
| A media stays "Baixando mídia…" forever                                                                                                                  | the worker re-adds the fetch job on every inbound retry while the row is `pending` (job id dedupes); a delayed `wa.media.expire` job fails a still-pending media after 24 h, whoever holds the number; a re-upload request waits at most 30 s                                                                                                                     | 1, 6, 24  |
| A file a customer sent runs as a page in the panel's origin (HTML, SVG or script served inline)                                                          | inline only for an allow-list of `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `audio/*`, `video/mp4`, `video/3gpp`, `video/webm`; everything else is served `application/octet-stream` with `Content-Disposition: attachment`; every media response carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'` | 11        |
| A customer gets a media message twice                                                                                                                    | the outbound row is stored `pending` with its `client_message_id` before `enqueueSend` (job id = `clientMessageId`, `wa:sent` dedupe, AD-011); a repeated upload with the same `clientMessageId` returns the stored row and stores no second file                                                                                                                 | 16, 18    |
| A file is stored twice or a stored file is replaced by a later fetch                                                                                     | the fetch job id is derived from `(numberId, waMessageId)`; the S3 key of a received file is derived from the same pair; the worker records `stored` only while the row's media status is not `stored`                                                                                                                                                            | 3, 6      |
| A huge file exhausts the gateway's or the api's memory or the disk                                                                                       | received files above `WA_MEDIA_MAX_MB` (default 64) are not downloaded and are marked `too_large`, checked against `fileLength` and again while reading; uploads above 16 MB answer 413 before anything is stored; one fetch at a time per number and at most `WA_MEDIA_CONCURRENCY` (default 2) per gateway process                                              | 4, 15     |
| The media key, the file or its text reaches the logs                                                                                                     | gateway, worker and api log ids, kinds, sizes and reasons only; `mediaKey` and `directPath` are never returned by the api (pino redaction AD-006 extended with `mediaKey`)                                                                                                                                                                                        | 12        |
| An agent sends media in a conversation another agent owns                                                                                                | the upload route runs the same ownership rule as a text reply (`canAct`, 409 `not_owner`) and takes the conversation when nobody has it                                                                                                                                                                                                                           | 17        |
| A media send bypasses the number's sends-per-minute limit or the 24 h expiry (ban protection)                                                            | the upload route calls the same `enqueueSend`, so the job goes to the number's rate-limited send queue (`WA_SEND_PER_MINUTE`) with its delayed expiry (AD-011)                                                                                                                                                                                                    | 16        |
| An ffmpeg conversion (voice note or `?as=mp4`) hangs or exhausts the api's CPU or memory                                                                 | each conversion is killed after `FFMPEG_TIMEOUT_MS` (default 30 s) with 422 `unsupported_audio`; at most `FFMPEG_CONCURRENCY` (default 2) run at once per api process, beyond that 503 `busy`; the input is at most 16 MB (upload) or the stored audio (`as=mp4` only for `audio/*` up to 16 MB, else 422)                                                        | 26        |
| A voice note arrives in a format the customer's phone cannot play                                                                                        | a recorded voice note is converted to OGG/Opus mono 48 kHz by ffmpeg in the api before it is stored; if the conversion fails the upload answers 422 `unsupported_audio` and nothing is sent                                                                                                                                                                       | 19        |

## External behavior

| Behavior relied on                                                                                                                                                                                                                                                                                                             | Verified by | Evidence                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `downloadContentFromMessage({mediaKey, directPath}, type)` fetches from `https://mmg.whatsapp.net<directPath>`, decrypts AES-256-CBC with keys derived from `mediaKey` and the media type, and checks the 10-byte MAC at the end of a full download                                                                            | doc         | `baileys/lib/Utils/messages-media.js` lines 648-760 of 7.2.4 (installed); the sandbox cannot reach WhatsApp (AD-012)                                                                                                                                        |
| An old media file answers 404 or 410; `sock.updateMediaMessage(msg)` sends a `server-error` receipt to the business's own primary phone (`meId`), which uploads the file again, and returns the message with a new `directPath`; it waits for `messages.media-update` with no deadline, ending only when the connection closes | doc         | `baileys/lib/Utils/messages.js` lines 1021-1037, `lib/Socket/messages-send.js` lines 2070-2117, `lib/Utils/messages-media.js` lines 1081-1092, `lib/Utils/generics.js` lines 113-172 of 7.2.4 (break round H1); the gateway bounds it at 30 s (criterion 6) |
| `sendMessage(jid, {image / audio / document: Buffer, ...})` uploads the file to WhatsApp itself; it makes an image thumbnail with `sharp` (installed with baileys), computes an audio's `seconds` when not given, and a voice note's waveform only when the optional `audio-decode` is installed, else sends none              | doc         | `baileys/lib/Utils/messages.js` lines 100-175 and `messages-media.js` lines 129-200, 259 of 7.2.4; `audio-decode` is an optional peer dependency (`package.json`)                                                                                           |
| A voice note (`ptt: true`) must be `audio/ogg; codecs=opus` to play on every phone                                                                                                                                                                                                                                             | doc         | Baileys README "Audio Message" ("audio/ogg; codecs=opus" for ptt); to confirm in the go-live smoke test                                                                                                                                                     |
| Safari's `<audio>` may not play Ogg/Opus (WebKit added it only in recent releases, reports disagree)                                                                                                                                                                                                                           | doc         | https://webkit.org/blog/16574/ (Safari 18.4) and https://frequal.com/java/OggOpusStillNotWorkingInSafari18_4.html (break round H7); the api offers an `audio/mp4` source converted by ffmpeg (criterion 25), so playback does not depend on it              |
| Chrome and Firefox `MediaRecorder` record `audio/webm;codecs=opus` (Firefox also `audio/ogg`); Safari records `audio/mp4`                                                                                                                                                                                                      | doc         | MDN MediaRecorder `isTypeSupported`; any of them goes through ffmpeg (criterion 19)                                                                                                                                                                         |
| ffmpeg with `libopus` converts webm, ogg, mp4 and m4a audio to OGG/Opus from stdin to stdout                                                                                                                                                                                                                                   | sandbox     | 2026-12-20: `/usr/bin/ffmpeg -encoders` lists `libopus`; to run in S4 against real recordings                                                                                                                                                               |
| SeaweedFS answers `GetObject` with a `Range` header with 206 and `Content-Range`, so audio and video can seek                                                                                                                                                                                                                  | sandbox     | to run in S2 against the dev compose (spike before the slice; if it fails, the api serves the whole file and seeking is a note)                                                                                                                             |
| The Next.js `/api` proxy forwards a binary body and a streamed binary response unchanged                                                                                                                                                                                                                                       | test        | `apps/web/lib/proxy.ts` (arrayBuffer body, streamed `res.body`); `range`, `content-length`, `content-range`, `accept-ranges`, `content-disposition`, `x-content-type-options`, `content-security-policy` are added to its pass lists (criterion 13)         |

## Shape

This reuses the gateway's per-number queue and lock pattern (AD-009, AD-011), the worker's
update consumer and its retry when a message is not stored yet (03-inbox break H2), the
`wa.message.update` contract, the reply rules of `postMessage` and the S3 store of the compose
(AD-004); it adds no service. The rules that change an outcome (which kinds are fetched, the size
cap, the media status a message ends in, who may download or upload, what is served inline, the
upload's validation and idempotency) live in `@superbaileys/db` (`inbox.ts`), `@superbaileys/shared`
(`media.ts`), the gateway's `media.ts` with an injected downloader, and api route handlers, all
driven by Vitest against real Postgres, Redis and SeaweedFS; the web app only renders what the api
returns.

1. `apps/worker` `wa.message.inbound` consumer (exists, changes) - when it inserts a message of kind `image`, `audio`, `video`, `document` or `sticker` with a `mediaKey` and `directPath`, it stores `payload.media.status = 'pending'` (or `too_large`) and adds a `wa.media.fetch` job to the fetch queue (door 2), job id from `(numberId, waMessageId)`, plus a delayed `wa.media.expire` job (24 h) on `wa-media-expiry`; a retried inbound whose row is still `pending` adds both again (same ids)
2. `apps/wa-gateway` session (exists, changes) - while it holds the number's lock it consumes the fetch queue (door 2, one at a time): downloads and decrypts the file through Baileys, asks for a re-upload once on 404/410 when the socket is open, puts it in S3 under the received key (door 1), then publishes `wa.message.update` `change: 'media'` with `stored` + key + size, or `failed` + reason
3. `apps/worker` `wa.message.update` consumer (exists, changes) - applies `media` to `payload.media` (status, key, size; never `stored` twice) and publishes the realtime `message` event; an update for a message not stored yet is retried (exists)
4. browser -> `apps/web` `/api` proxy (exists, changes: range and media headers) -> `apps/api` `GET /messages/:id/media` (new) - reads the row through `withTenant`, streams the S3 object (with `Range`), with safe headers
5. browser -> `apps/api` `POST /conversations/:id/media` (new) - raw body up to 16 MB with kind, file name, caption, `clientMessageId`; checks ownership like a reply, converts a voice note with ffmpeg, puts the file in S3 under the sent key (door 1), stores the `pending` message with `payload.media` (`stored`), and calls `enqueueSend` (exists) with `media` (door 3)
6. `apps/wa-gateway` send worker (exists, changes) - for a job with `media` it reads the S3 object and sends it as image, audio (voice note or file) or document with the caption; `sent` / `failed` as for text (exists)
7. out: the timeline shows the image, player or document card; the list preview keeps its kind labels (exists)

```mermaid
flowchart LR
    GW[apps/wa-gateway, exists] -->|inbound, exists| W[apps/worker, exists]
    W -->|1. pending + wa.media.fetch, door 2| MQ[(wa-media-numberId queue, door 2)]
    MQ -->|2. fetch| GW
    GW -->|2. download + reupload| WA[WhatsApp media servers, external]
    GW -->|2. put, door 1| S3[(S3 bucket)]
    GW -->|2. update media| W
    W -->|3. payload.media| DB[(Postgres messages, exists)]
    B[browser] -->|4-5| WEB[apps/web /api proxy, exists]
    WEB -->|4-5| API[apps/api, exists]
    API -->|4. withTenant + get| DB
    API -->|4. get with range| S3
    API -->|5. ffmpeg, put, door 1| S3
    API -->|5. pending row| DB
    API -->|5. enqueueSend + media, door 3| SQ[(Redis wa-send-numberId, exists)]
    SQ -->|6. get + send| GW
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a media message now has a file with a status (`pending`, `stored`, `failed`, `too_large`); messages without `payload.media.status` (stored before this ships) read as `unavailable`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| stored data | nothing to migrate: rows from before this ship keep their metadata and show "Mídia indisponível"; fetching them later is out of scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| readers     | `listMessages` returns `media.status`, `size`, `url`; the timeline (`apps/web/app/inbox.tsx`) renders by kind and status; list previews unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| shared code | `waSendSchema.text` becomes optional when `media` is present (callers: `enqueueSend` in `packages/shared/src/wa.ts`, the api reply route, `apps/api/src/cli/wa-commands.ts` - text-only, unchanged); `WA_MESSAGE_CHANGES` gains `media` (consumer: `applyMessageUpdate`; producer: gateway); `ingestInbound` enqueues the fetch (caller: `processWaInbound`); `createS3`/`ensureBucket` move from `apps/api/src/s3.ts` to `@superbaileys/shared` (callers: `apps/api/src/main.ts`, `apps/api/test/health.test.ts` if it imports it); `gatewaySchema` gains the S3 variables and `WA_MEDIA_MAX_MB`, so `docker-compose.yml` passes S3 settings to `wa-gateway`; `forward()` pass lists (callers: `apps/web/app/api/[...path]/route.ts`); the api image installs ffmpeg (`Dockerfile`, api stage only) |

```mermaid
erDiagram
    conversations ||--o{ messages : "has"
    messages ||--o| s3_object : "payload.media.key points to"
```

New: no table; `messages.payload.media` gains `status`, `key`, `size`, `reason`; S3 objects under
`media/` (door 1). One-way constraints: the key layout (door 1), the fetch queue contract (door 2),
the send contract's `media` (door 3).

```mermaid
stateDiagram-v2
    [*] --> pending : inbound media with mediaKey and directPath
    [*] --> too_large : fileLength above WA_MEDIA_MAX_MB
    [*] --> unavailable : no mediaKey or directPath, or stored before this ship
    pending --> stored : gateway stored the file
    pending --> failed : download failed after retries, expired and no reupload, or too large while reading
    failed --> stored : a late success of the same fetch
    [*] --> stored : agent upload (outbound)
```

## Surface

| Route                           | In                                                                                                                                                                                                                               | Out                                                                                                                                                                                                                                                                              | Status                                                                                                                                                                             | Who                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `GET /messages/:id/media`       | optional `Range`; optional `?as=mp4` for an audio                                                                                                                                                                                | the file bytes (or, with `as=mp4`, the audio converted to `audio/mp4`, whole, no range); `Content-Type`, `Content-Length`, `Accept-Ranges: bytes`, `Content-Range` on 206, `Content-Disposition`, `Cache-Control: no-store`, `X-Content-Type-Options`, `Content-Security-Policy` | 200, 206, 416 `invalid_range`; 404 `not_found` (unknown or invisible id, no stored file); 401 `unauthenticated`                                                                    | any logged-in user who can see the conversation |
| `POST /conversations/:id/media` | raw body (the file), `Content-Type` of the file; query `kind` (`image`, `document`, `audio`, `voice`), `clientMessageId` (uuid), optional `fileName` (max 200), `caption` (max 1024, image and document only), `quotedMessageId` | 202 and the timeline item, as `POST /conversations/:id/messages`                                                                                                                                                                                                                 | 202; 400 `invalid_request`; 413 `too_large`; 415 `unsupported_type`; 422 `unsupported_audio`, `no_recipient`; 409 `not_owner`, `duplicate_client_message_id`; 404; 401; 403 `csrf` | the same as a text reply                        |

`GET /conversations/:id/messages` items gain `media: {status, mimetype?, fileName?, seconds?, size?, url?}`,
`url` only when `status = 'stored'`.

## Landing

| One-way door                                               | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Alternative rejected                                                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. S3 key layout                                           | received: `media/<agencyId>/<companyId>/<numberId>/in/<sha256 hex of waMessageId>`; sent: `media/<agencyId>/<companyId>/<numberId>/out/<clientMessageId>`; the object's `Content-Type` is the stored mimetype; the row keeps the key in `payload.media.key`                                                                                                                                                                                                                                                                                                                                                                         | the message row id in the key: the gateway stores the file before it knows the row; a random key: a retried fetch would store a second copy                             |
| 2. fetch queue `wa-media-<numberId>`, job `wa.media.fetch` | `{type, numberId, agencyId, companyId, at, waMessageId, chatJid, fromMe, kind, mimetype?, fileName?, fileLength?, directPath, mediaKey}`, zod schema in `@superbaileys/shared`, job id `media-<sha256 hex of numberId:waMessageId>`, 5 attempts, exponential backoff from 30 s, failed kept 7 days; consumed only by the gateway holding the number's lock; a delayed `wa.media.expire` `{type, numberId, agencyId, companyId, at, waMessageId}` on queue `wa-media-expiry` (job id `mexp-<same hash>`, 24 h) is consumed by the worker; its result travels as `wa.message.update` `change: 'media'` with `media: {status: 'stored' | 'failed', key?, size?, reason?}`                                                                                                                                        | downloading in the worker (the vision's `media.store` in the worker): it needs Baileys outside the gateway (AD-012) and the socket for a re-upload request; downloading inline in the gateway before publishing the inbound: a slow file would hold back every later message of the number, and a crash would lose both |
| 3. send contract `media`                                   | `waSendSchema.media = {key, kind: 'image' \| 'audio' \| 'document', mimetype, fileName?, ptt?, seconds?}`; `text` optional when `media` is set (it is the caption), still required otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                        | a URL the gateway fetches: the bucket is internal and private; base64 in the job: a 16 MB file in Redis per send                                                        |
| 4. ffmpeg in the api image                                 | `apt-get install --no-install-recommends ffmpeg` in the `api` stage only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | a pure-JS WebM-to-Ogg remux: Safari records `audio/mp4` (AAC), which needs a real transcoder; a WASM encoder in the browser: a heavier page and a less known dependency |

- Nothing else in this change is hard to reverse

## Criteria

### S1: a received image shows in the conversation (P1)

The thinnest path end to end: inbound image -> fetch job -> gateway stores it -> worker records it -> api serves it -> the timeline shows it.

**Acceptance Criteria**

1. WHEN the worker inserts an inbound message of kind `image`, `audio`, `video`, `document` or `sticker` whose `media` has `mediaKey` and `directPath` THEN it SHALL store `payload.media.status = 'pending'` and add one `wa.media.fetch` job to `wa-media-<numberId>` with the job id of door 2 and one delayed `wa.media.expire` (24 h)
   - image with key and path -> pending + one job; the same inbound again while the row is `pending` -> the jobs are added again with the same ids, so a lost enqueue recovers and a live job is not doubled; the same inbound after `stored` -> nothing; a `text` -> no job; an image without `directPath` -> status `unavailable`, no job
2. WHILE a gateway holds a number's lock it SHALL consume `wa-media-<numberId>` one job at a time, and at most `WA_MEDIA_CONCURRENCY` (default 2) fetches SHALL run at once in one gateway process; download the file, put it in S3 under the received key of door 1 with the file's mimetype, and publish `wa.message.update` `change: 'media'` with `media: {status: 'stored', key, size}`
3. WHEN the worker applies a `media` `stored` update THEN the message SHALL have `payload.media.status = 'stored'`, `key` and `size`, and the realtime `message` event SHALL be published; a second `stored` update for the same message SHALL change nothing
4. IF the inbound `fileLength` is above `WA_MEDIA_MAX_MB` (default 64) THEN the worker SHALL store `status = 'too_large'` and add no job; IF a download passes the cap while reading THEN the gateway SHALL stop it and publish `failed` `too_large`
   - 64 MB exactly -> fetched; 64 MB + 1 byte -> too_large; no `fileLength` and 70 MB of bytes -> failed too_large
5. WHEN a user opens a conversation THEN each message with `media` SHALL carry `media.status`, and `media.url = /api/messages/<id>/media` only when the status is `stored`; `mediaKey`, `directPath` and `key` SHALL never be returned; a deleted message SHALL have no `url`
6. IF a download answers 404 or 410 and the socket is open THEN the gateway SHALL ask for a re-upload once, waiting at most 30 s, and retry with the new `directPath`; IF it still fails, or the socket is closed, THEN the job SHALL be retried (5 attempts, backoff from 30 s), and after the last attempt the gateway SHALL publish `failed` with reason `expired` (404/410) or `download_error`
7. WHEN a user opens a conversation with a stored image or sticker THEN the timeline SHALL show the picture inline (at most 280 px wide, sticker at most 160 px) and a click SHALL open the full file in a new tab
8. WHILE a message's media is `pending` the timeline SHALL show "Baixando mídia…"; WHEN it is `failed`, `too_large` or `unavailable` THEN it SHALL show "Mídia indisponível" with, for `too_large`, "arquivo grande demais, veja no celular"; the caption, when there is one, SHALL show under it in every state

### S2: download and play safely (P1)

**Acceptance Criteria**

9. WHEN a user who can see the conversation requests `GET /messages/:id/media` of a `stored` message THEN the api SHALL answer 200 with the file bytes, its `Content-Length`, `Accept-Ranges: bytes` and `Cache-Control: no-store`
10. IF the message id is unknown, of a conversation the user cannot see, or has no stored file THEN the api SHALL answer 404 `not_found`; without a session 401
    - another company of the same agency -> 404; another agency -> 404; a `pending` image -> 404; a text message -> 404; a stored image the customer deleted -> 404
11. The media response SHALL be inline with the stored type only for `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `audio/*`, `video/mp4`, `video/3gpp`, `video/webm`; any other type SHALL be served as `application/octet-stream` with `Content-Disposition: attachment; filename*=UTF-8''<fileName or "arquivo">`; every media response SHALL carry `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`
    - `image/svg+xml` -> attachment; `text/html` -> attachment; `application/pdf` -> attachment with its file name; `audio/ogg; codecs=opus` -> inline
12. The gateway, worker and api SHALL never log `mediaKey`, `directPath` or file bytes (redaction AD-006 gains `mediaKey`, `directPath`)
13. WHEN the request carries `Range: bytes=a-b` THEN the api SHALL answer 206 with `Content-Range`, and the web proxy SHALL pass `range` through and `content-length`, `content-range`, `accept-ranges`, `content-disposition`, `x-content-type-options`, `content-security-policy` back; IF the range is unsatisfiable THEN 416 `invalid_range`
14. WHEN a user opens a conversation THEN a stored audio or voice note SHALL show a player with its duration when known, a stored video SHALL show a video player, and a stored document SHALL show its file name, size (e.g. "1,2 MB") and a "Baixar" link

### S3: send an image, a document or an audio file (P1)

**Acceptance Criteria**

15. IF an upload is above 16 MB THEN the api SHALL answer 413 `too_large` and store nothing; IF it is empty, or `kind` is `image` and the type is not `image/jpeg`, `image/png` or `image/webp`, or `kind` is `audio` and the type is not `audio/*` THEN 415 `unsupported_type`; a `document` accepts any type
    - 16 MB exactly -> accepted; 16 MB + 1 byte -> 413; `image/gif` as image -> 415; `application/zip` as document -> accepted
16. WHEN the owner (or a user taking a conversation nobody has) uploads a file with a new `clientMessageId` THEN the api SHALL put it in S3 under the sent key of door 1, store an `out` message of the kind (`voice` stored as `audio`) with `status = 'pending'`, `payload.media` (`status: 'stored'`, `key`, `mimetype`, `fileName`, `size`, `seconds` for a voice note), the caption as `payload.caption`, answer 202 with the timeline item, and call `enqueueSend` with `media` and the caption as `text`
17. IF another user owns the conversation THEN the upload SHALL answer 409 `not_owner` and store nothing, as a text reply does
18. WHEN the same `clientMessageId` is uploaded again THEN the api SHALL return the stored message without storing a second file, and re-queue it (with its `media`) only while it is `pending` (as criterion 19 of 03-inbox); IF the id belongs to a message without media (posted as text), or a text post reuses the id of a media message, THEN the api SHALL answer 409 `duplicate_client_message_id`
19. WHEN `kind` is `voice` THEN the api SHALL convert the audio with ffmpeg to `audio/ogg; codecs=opus` mono 48 kHz, store that, and send it with `ptt: true` and its `seconds`; IF ffmpeg fails or is missing THEN 422 `unsupported_audio` and nothing is stored
20. WHEN the gateway takes a send job with `media` THEN it SHALL read the S3 object and send `{image, caption, mimetype}`, `{audio, mimetype, ptt, seconds}` or `{document, mimetype, fileName, caption}`; IF the object is missing THEN it SHALL report `failed` `media_missing`
21. WHEN an agent uses the attach button in the composer and picks a file THEN the composer SHALL show the file name, its size and a remove control; the text typed SHALL be sent as its caption for an image or document; "Enviar" SHALL upload it and the timeline SHALL show it `pending` and then its status; a file above 16 MB SHALL be refused in the composer with "Arquivo acima de 16 MB"; attaching or removing a file SHALL draw a new `clientMessageId`

### S4: record and send a voice note (P1)

**Acceptance Criteria**

22. WHEN an agent who may reply uses the microphone button THEN the browser SHALL ask for the microphone and the composer SHALL show the recording time with "Cancelar" and "Enviar"; "Enviar" SHALL upload the recording as `kind=voice`; "Cancelar" SHALL discard it; IF the microphone is refused or unavailable THEN the composer SHALL show "Microfone indisponível" and stay as it was
23. The list preview of a sent media message SHALL be its kind label, as for a received one (`[Imagem] <caption>`, `[Áudio 0:07]`, `[Documento] <file name>`)

### S5: nothing stays pending, voice notes play everywhere (P1)

**Acceptance Criteria**

24. WHEN a `wa.media.expire` job runs and the message's media is still `pending` THEN the worker SHALL remove the waiting fetch job, set `status = 'failed'`, `reason = 'expired'` and publish the realtime `message` event; IF it is `stored` THEN nothing SHALL change; the gateway SHALL also skip a fetch whose message is deleted or no longer `pending`
25. WHEN a user requests `GET /messages/:id/media?as=mp4` of a stored audio THEN the api SHALL answer 200 `audio/mp4` converted by ffmpeg (AAC); the timeline player SHALL offer the original and this source, so a browser that cannot play Ogg/Opus plays the second; IF ffmpeg fails THEN 422 `unsupported_audio`
26. IF an ffmpeg conversion runs longer than `FFMPEG_TIMEOUT_MS` (default 30 000) THEN the api SHALL kill it and answer 422 `unsupported_audio`; WHILE `FFMPEG_CONCURRENCY` (default 2) conversions run in the process a further conversion SHALL answer 503 `busy`; `as=mp4` of an audio above 16 MB SHALL answer 422 `unsupported_audio`

## Out of scope

| Excluded                                                                 | Why                                                                                                                                 |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Sending video, stickers, locations or contacts                           | the request names audio, images and documents; received video and stickers are shown because they share the fetch path              |
| Fetching media of messages stored before this ships                      | their rows have the keys, but WhatsApp drops old files; a backfill job can come later                                               |
| A "try again" button for a failed download                               | retries are automatic (criterion 6); a manual retry needs a decision on how often it may ask the customer's phone                   |
| Image editing, cropping, several files in one send, drag and drop, paste | each is a composer feature of its own; one file per send keeps one message per file                                                 |
| Thumbnails or transcoding of received files for the browser              | the panel shows the stored file; a browser that cannot play a codec shows its own error                                             |
| Deleting stored files (LGPD) and storage quotas                          | LGPD deletion is in the Backlog (03-inbox Q4); quotas belong to the agency limits of "Contas e acessos"                             |
| Virus scanning                                                           | no open, self-hostable scanner fits the single-server install yet; documents are served as attachments, never inline (criterion 11) |

## Assumptions

| Assumption                                                          | Chosen default                         | Rationale                                                               | Confirmed? |
| ------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------- | ---------- |
| Which received kinds are fetched                                    | image, audio, video, document, sticker | the vision lists "figurinha"; video shares the path                     | ny         |
| Receive cap                                                         | 64 MB (`WA_MEDIA_MAX_MB`)              | memory per fetch on a single server                                     | ny         |
| Send cap                                                            | 16 MB for every kind                   | WhatsApp's media limit for images and audio; one cap is easy to explain | ny         |
| Voice notes recorded in the browser, converted by ffmpeg in the api | yes, ffmpeg added to the api image     | Safari records mp4; WhatsApp voice notes are ogg/opus                   | ny         |
| Files fetched eagerly at receipt, not when opened                   | eager                                  | WhatsApp drops files; a later fetch needs the business's phone online   | ny         |
| Who may download                                                    | anyone who can see the conversation    | the same rule as reading its text                                       | ny         |
| Retention                                                           | kept as long as the message            | LGPD deletion is a backlog feature                                      | ny         |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 kinds fetched: "Aceito. Baixar e mostrar imagem, áudio, vídeo, documento e figurinha. [...] Enviar vídeo e figurinha continua fora do escopo, como o plano já diz." - criteria 1, 7, 14; Out of scope
- Q2 receive cap: "Aceito. Limite de recebimento de 64 MB, configurável por `WA_MEDIA_MAX_MB`. Arquivo acima disso mostra "Mídia indisponível – arquivo grande demais, veja no celular"." - criteria 4, 8
- Q3 send cap: "Aceito. Limite de envio de 16 MB para todos os tipos, um arquivo por envio, com legenda em imagem e documento." - criteria 15, 16, 21
- Q4 ffmpeg: "Aceito. ffmpeg vai só na imagem da api [...] A nota de voz vira OGG/Opus e o áudio vira mp4 sob demanda para o Safari. Uma condição: a conversão sob demanda (`?as=mp4`) e a da nota de voz precisam de teto de tempo e de concorrência no processo da api" - criteria 19, 25, 26; door 4
- Q5 eager: "Aceito, download imediato. [...] Fazer o download no gateway em vez do worker é um desvio técnico justificado (AD-012) e não contraria a visão." - criteria 1, 2; AD-019
- Q6 who: "Aceito. Baixa e ouve quem pode ver a conversa: o RLS decide [...] Enviar mídia segue as mesmas regras de dono de uma resposta em texto." - criteria 9, 10, 17
- Q7 retention: "Aceito. O arquivo dura o mesmo que a mensagem. Mensagem apagada para todos fica oculta, sem url e com 404, mas o arquivo não é apagado [...] Registrar no item LGPD do backlog que a exclusão definitiva precisa apagar também os objetos no S3" - criteria 5, 10; STATE Backlog
- Q8 must never: "Mantenho a tabela inteira e acrescento duas linhas: (a) "Um envio de mídia passa por fora do limite de envios por minuto do número ou do prazo de 24 h" [...] (b) "Uma conversão do ffmpeg (nota de voz ou `?as=mp4`) trava ou esgota a CPU ou a memória da api" [...] Resposta 422 `unsupported_audio`, ou 503 se o limite de concorrência estiver cheio." - Must never rows; criteria 16, 26
- Q9 next feature: "Aceito com um ajuste. "Contas e acessos" vira feature própria, logo depois de inbox media e antes do CRM. [...] Nova ordem: inbox media → contas e acessos (+ white-label) → CRM → funil de vendas → bot." - AD-022

## Differences from the source

None - no binding capture; the vision doc is the source of scope

## Sources

- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV (read 2026-12-20) - binding for scope: "Recursos do MVP", "Mídia" in "Pontos de atenção", `media.store` in "Eventos da fila"
- `.specs/STATE.md` Backlog, "Inbox media (next feature, before the CRM - PO proxy Q1 of 03-inbox)"
