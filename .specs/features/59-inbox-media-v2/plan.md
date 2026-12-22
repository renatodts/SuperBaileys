# Inbox media, second round: retry downloads, video, stickers, several files, paste and drop

**Approved**: 2026-12-22 - product-owner proxy sub-agent: "APPROVE with conditions. Approved by proxy under AD-001 once the seven changes below are in the plan" - the seven are carried by criteria 4, 11, 12, 13, 15, 16, 17 - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** release 1 (S1, criteria 1-6, the gateway half of 10, 20): sent at 6e9e557; release 2 (criteria 7-19, 21): sent at 847ae32
**Fix pass:** release 1: done - findings 1, 2, 3 and the `at` note, each with a test; release 2: done - findings 1 to 8
**Side effects check:** release 1: access, error texts (`not_connected`), queue or job (`attempt`, `askedAt`, optional fields), copy, WhatsApp behaviour (told in the second release's real-phone step), decisions (AD-077) - gaps: none; release 2: error texts, screen (both sizes, e2e `attachments`), copy, env var meaning, WhatsApp behaviour (self-hosting step 14), contact data (`.thumb` noted for the erasure item) - gaps: none
**Docs check:** release 1: user guide, architecture (queues, inbound 7), decisions - updated; release 2: user guide, architecture, self-hosting, `.env.example`, web patterns, `AGENTS.md` of api, web and e2e - updated
**Break the plan:** round 1, fresh sub-agent, 2026-12-22 - critical: 2 - high: 5, all changed the plan: C1 a gateway older than the api drops a video job silently: two releases, the gateway one first, and an unreadable send reports `failed` (10, 20, Landing); C2 a lost answer could send a file or caption twice, or lose an edit: such a file is frozen with its caption and settled from the timeline (15); H1 the retry asks at the address the message came on (2); H2 a disconnected number refuses the request, and a person's request expires in 15 min (3, 5); H3 the batch lives above the open conversation (21); H4 video has a slot outside the voice slots (9); H5 a busy converter is waited for, not a failure (9, 16)

## Problem

In a one-to-one conversation a file that failed to download stays "unavailable" for good, even when
WhatsApp or the business's phone still has it: only group files and synced history offer the
download button (`requestMediaFetch` refuses the rest). Files received before 04-inbox-media are
unavailable too, although their keys were stored. When answering, an attendant sends one file at a
time, picked in a dialog; a video goes as a generic document and a sticker cannot be sent, so they
pick up the phone. Evidence: backlog item `midiav2`, approved by Renato; `packages/db/src/groups.ts`
`requestMediaFetch`; `apps/web/lib/format.ts` `uploadKindOf`.

When this ships, every file WhatsApp may still have shows a button to download it or try again, and
an attendant drops, pastes or picks up to 10 files, sees them listed, chooses how each one goes
(photo, sticker, video, audio, document) and sends them all with one press.

## Must never

| Must never                                                                         | Mechanism                                                                                                                                                                                                                 | Criterion  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| A customer gets a file or a caption twice after a failure in the middle of a batch | files go one by one; an accepted file leaves the list before the next starts; a file whose answer was lost keeps its `clientMessageId`, its caption and its kind, and leaves the list when the timeline shows its message | 14, 15     |
| A repeat with a kept id sends something other than what the list shows             | a file waiting for that repeat cannot be changed, only sent again or removed                                                                                                                                              | 15         |
| A caption or text typed is lost or cut                                             | a caption longer than 1024 characters goes as its own message after the files; a refused file gives it back to the box; a frozen file shows it in the list, and gives it back when removed                                | 13, 14, 15 |
| A pasted table or formatted text turns into a picture                              | the clipboard's text wins when it carries both plain and formatted text                                                                                                                                                   | 17         |
| A file dropped beside the target makes the browser leave the page                  | the inbox cancels the browser's default for any dragged file                                                                                                                                                              | 19         |
| A file is attached or sent where the person may not reply                          | drop and paste use the same check as the attach button; the api still runs `checkMediaPost`                                                                                                                               | 18         |
| An uploaded file makes ffmpeg read local files or the network                      | input formats restricted to real video or picture containers and the `file` protocol only                                                                                                                                 | 9          |
| A video conversion starves voice notes, or hangs the api                           | videos and stickers have slots of their own, one each, outside `FFMPEG_CONCURRENCY`; 2 threads, a video killed after three times `FFMPEG_TIMEOUT_MS` and a sticker after once, pictures over 50 megapixels refused        | 9          |
| A second download starts while one runs, or a deleted message's file returns       | the row is locked and only `failed`, `on_demand` or absent status passes; a deleted message is refused                                                                                                                    | 2, 3       |
| The 24 h expiry of an old attempt kills a new one                                  | the request stamps `payload.media.requestedAt`; an expiry only fails a request older than itself                                                                                                                          | 5          |
| A video queued for a gateway that does not know the kind stays "sending" forever   | the gateway learns the kinds in the first release; a job it cannot read but whose ids are valid reports `failed`                                                                                                          | 20         |
| Leaving the conversation loses the files not sent yet, without a word              | the list and the running batch belong to the inbox, per conversation; a failure elsewhere shows in the inbox                                                                                                              | 21         |
| Someone fetches a file of a conversation they cannot see                           | the row is read through the caller's tenant transaction (AD-018), 404                                                                                                                                                     | 3          |
| Media keys reach the browser                                                       | `mediaView` returns only a boolean `canFetch`                                                                                                                                                                             | 1          |

## External behavior

| Behavior relied on                                                                                                                                                                              | Verified by | Evidence                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp answers 404 or 410 for an old file; `updateMediaMessage` asks the business's phone to upload it again, and the phone may not answer                                                    | doc         | 04-inbox-media External behavior (Baileys 7.2.4 source); the gateway bounds it at 30 s. If the phone lacks the file the retry ends as failed again, with the button  |
| Baileys sends `{video: Buffer}` and `{sticker: Buffer}`; without `jpegThumbnail` it runs ffmpeg, absent from the gateway image, and then skips duration and size                                | doc         | `baileys/lib/Utils/messages.js` 105-175: one `try` covers thumbnail and metadata; with a thumbnail given, seconds, width and height come from the mp4 itself         |
| Phones play mp4 with H.264 (yuv420p) and AAC                                                                                                                                                    | doc         | WhatsApp Cloud API media reference, "Only H.264 video codec and AAC audio codec is supported"; real-phone step added                                                 |
| A sticker is a 512x512 webp, at most 100 KB still or 500 KB animated                                                                                                                            | doc         | WhatsApp Cloud API media reference, Sticker                                                                                                                          |
| ffmpeg converts HEVC .mov, webm and mp4 to that profile, png, jpeg (turned by EXIF) and still webp to a transparent 512x512 webp, and refuses a playlist                                        | sandbox     | 2026-12-22, ffmpeg 6.1: 3 s of 1080p HEVC in 1.1 s; `-format_whitelist` refused an m3u8. Animated webp is not decoded: only one that already fits is passed as it is |
| Copying from Word or Excel puts text, HTML and a picture on the clipboard; copying a file puts files, on a Mac also its name as plain text; copying a picture in a browser puts HTML and a file | doc         | W3C Clipboard API and MDN `DataTransfer`; the rule needs both plain text and HTML to prefer text                                                                     |

## Shape

This reuses the fetch queue and `requestMediaFetch` (24, 26), the upload route and `postMessage`
(04), the api's ffmpeg slots (AD-021) and the composer's `SendIds` (32). Rules run in
`packages/db/src/media.ts` and `groups.ts`, `apps/api/src/ffmpeg.ts` and `media-routes.ts`,
`packages/shared`, and `apps/web/lib/attachments.ts` (new), all reached by tests.

1. Retry: chat -> `POST /messages/:id/media/fetch` (exists) -> `requestMediaFetch` (exists, wider) -> `wa-media-<numberId>` (exists) -> gateway (exists) -> `wa.message.update`
2. Attach: file dialog, paste or drop -> `lib/attachments.ts` (new) decides what is accepted, how each file goes and where the text goes
3. Send: one upload per file, in order -> `POST /conversations/:id/media` (exists, kinds `video` and `sticker`) -> `ffmpeg.ts` (exists, two conversions) -> S3 file, and for a video its thumbnail (door 2)
   The list and the running batch live in `lib/outbox.ts` (new), one per conversation, held by the inbox.
4. `postMessage` (exists) -> `enqueueSend` (exists, door 1) -> gateway `sendContent` (exists) -> WhatsApp

```mermaid
flowchart LR
  C["apps/web chat (exists)"] -->|2. dialog, paste, drop| L["lib/attachments.ts, lib/outbox.ts (new)"]
  C -->|1. fetch| R["requestMediaFetch (exists)"]
  L -->|3. one upload per file| A["POST /conversations/:id/media (exists)"]
  A -->|3. convert| F["ffmpeg.ts (exists)"]
  A -->|"3. file, thumbnail (door 2)"| S3[(S3)]
  A --> P["postMessage (exists)"]
  R -->|1. wa.media.fetch| Q["wa-media-<numberId> (exists)"]
  Q --> G["gateway sendContent, processMedia (exists)"]
  P -->|"4. enqueueSend (exists, door 1)"| G
  G -->|read| S3
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| domain      | outgoing messages may be of kind `video` and `sticker`; list preview and timeline already label both                                                                                                                                                                     |
| stored data | `payload.media.requestedAt` on a new request; nothing to migrate                                                                                                                                                                                                         |
| readers     | timeline `media.canFetch`, and `clientMessageId` on messages sent from the panel; the bubble uses it instead of guessing from the status                                                                                                                                 |
| shared code | `requestMediaFetch` callers: `media-routes.ts`; `applyMediaResult`: worker `wa.ts` (update, expiry); `waSendSchema`: `enqueueSend`, gateway; `OutgoingMedia`: `inbox.ts`, `media-routes.ts`; `SendIds`, `uploadKindOf`: `inbox.tsx`; `AudioConverter`: `media-routes.ts` |

```mermaid
stateDiagram-v2
  [*] --> pending
  [*] --> on_demand
  [*] --> absent : stored before 04
  pending --> stored
  pending --> failed
  on_demand --> pending : asked
  failed --> pending : asked
  absent --> pending : asked, keys stored
  failed --> stored : late success
```

```mermaid
erDiagram
  conversations ||--o{ messages : has
```

New: nothing - no table; `messages.payload.media` gains `requestedAt`.

## Surface

| Route                             | In                             | Out                                                | Status                                                                                                      | Who                       |
| --------------------------------- | ------------------------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------- |
| `POST /messages/:id/media/fetch`  | unchanged                      | `{status: 'pending'}`                              | 200, 404, 409 `not_on_demand`, 409 `not_connected`                                                          | who sees the conversation |
| `POST /conversations/:id/media`   | `kind` also `video`, `sticker` | the message                                        | 202, 400, 401, 404, 409 `not_owner`, 413, 415, 422, 503; new 422 `unsupported_video`, `unsupported_sticker` | who may reply             |
| `GET /conversations/:id/messages` | unchanged                      | `media.canFetch: boolean`, `clientMessageId` (new) | 200, 401, 404                                                                                               | who sees the conversation |

## Landing

| One-way door | Literal shape                                                                         | Alternative rejected                                                                                            |
| ------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1. contract  | `waSendSchema.media.kind`: `image`, `audio`, `document`, `video`, `sticker`           | a second job type: same limits, expiry and dedupe apply                                                         |
| 2. S3 key    | `<sent video key>.thumb`, a JPEG at most 100 px wide, read best effort by the gateway | ffmpeg in the gateway image: 400 MB more and CPU beside the sockets; base64 in the job: lost when it is rebuilt |

Two releases, in this order: (1) S1 plus the gateway's side of door 1 and criterion 20; (2) the rest, only after the first is deployed. The deploy script starts the web app and the gateway together, so one release could queue a video for a gateway that cannot read it.

## Criteria

### S1: Download again

1. The timeline SHALL mark `media.canFetch` true only for a message not deleted, of a fetched kind, with stored `mediaKey` and `directPath` and a WhatsApp id, whose status is `on_demand`, `failed` for a reason other than `too_large`, or absent; keys are never returned.
2. WHEN a person asks to fetch such a message, in any chat, THEN the api SHALL set it `pending`, queue one `wa.media.fetch` with the chat address the message came on, and answer 200; a second request while it is pending answers 409 `not_on_demand`.
3. IF the message is invisible to the caller THEN 404; deleted, without keys, stored or too large, 409 `not_on_demand`; the number is not connected, 409 `not_connected`, and the message stays as it was.
4. WHEN `canFetch` is true THEN the bubble SHALL show the file's name or kind and one button: download, or try again after a failure, only then with a line asking to leave WhatsApp open on the phone. A disconnected number is said as such. Without it, an unavailable file says to look on the phone.
5. IF the 24 h expiry of an earlier request runs while a later request is pending THEN the later one SHALL stay pending. A person's request expires after 15 min, so the button always comes back.
6. A request made by a person SHALL try 3 times from 10 s, so a failure shows again within about 2 min of the first attempt.

### S2: Send a video or a sticker

7. WHEN `kind=video` is uploaded with a `video/*` type THEN the api SHALL store an mp4 with H.264 yuv420p and AAC or no audio, at most 1280 px on its longer side when it had to be converted, only repackaged when the codecs already fit, plus the thumbnail, and queue it with its caption.
8. WHEN `kind=sticker` is uploaded with a jpeg, png or webp THEN the api SHALL store a 512x512 webp of at most 100 KB, whole picture, transparent margins; a webp already 512x512 within 100 KB (500 KB animated) is stored unchanged.
9. IF the file cannot be converted, takes too long, is another format in disguise or ends above 16 MB THEN 422 `unsupported_video` or `unsupported_sticker`, nothing stored or sent. One video and one sticker convert at a time per api process; others wait up to 20 s, at most 4 each, then answer 503 `busy`. Voice notes keep their own slots.
10. The gateway SHALL send a video with its caption and thumbnail, and without the thumbnail when it is missing; a sticker as a sticker.
11. WHEN a file is refused with `unsupported_video` or `unsupported_sticker` THEN the composer SHALL keep it in the list, switched to document (a jpeg or png sticker to photo), and say so, so the next press sends it that way.

### S3: Several files

12. WHEN files are picked, pasted or dropped THEN the composer SHALL add them after the ones already there, up to 10, and list each with name, size, a preview for pictures, a remove button and, when there is more than one way, a "send as" choice: photo, sticker or document; video or document; audio or document. jpeg, png and webp start as photo, `video/*` as video, `audio/*` as audio, anything else as document; sticker is never preselected. At 390x844 a list of 10 scrolls inside its own area, with the message box and Send visible. A file above 16 MB, an empty one and those past 10 are left out with one message that names the reason; the others stay.
13. WHEN the person sends THEN the files SHALL go in the listed order as separate messages; the text is the caption of the first photo, video or document, or its own message after the files when there is none or it exceeds 1024 characters; the quoted message goes with the first message sent. A text of its own that was not sent because the batch stopped, or whose send failed, returns to the box and follows the text retry rule (same id after a 5xx or no answer).
14. IF the api refuses a file (4xx) THEN sending SHALL stop: the ones accepted are gone from the list, that one and the rest stay with the reason, and its caption returns to the box in front of what was typed since.
15. IF a file ends with a 5xx or no answer THEN sending SHALL stop and the file SHALL stay frozen: same id, same caption (shown under it), no "send as"; the next press sends it again as it was; removing it returns the caption to the box. WHEN the timeline shows its message THEN it SHALL leave the list by itself.
16. WHILE files are being sent the composer SHALL show which one is going ("2 de 5"), and adding, removing or changing files is off; the message box stays editable and focused, what is typed is the next draft, and a second send does nothing. On 503 `busy` it SHALL wait and send the same file again, for up to 3 min, before stopping as in 15.

### S4: Paste and drag and drop

17. WHEN files are pasted in the message box THEN they SHALL be attached and nothing typed, under the same blocks and explanations as a drop (18); IF the clipboard holds both plain and formatted text THEN the text is pasted as usual.
18. WHILE files are dragged over the open conversation it SHALL show where to drop, and a drop attaches them and focuses the box; IF the person may not reply, Internal note is on, a recording or a send runs, or a dialog is open THEN nothing is attached and, for the first two, a line says why. A folder is left out with a message.
19. IF a file is dropped elsewhere in the inbox THEN nothing SHALL happen, and the page stays.

### S5: Around the batch

20. IF the gateway gets a send job it cannot read but whose number, tenant and `clientMessageId` are valid THEN it SHALL report `failed` `unsupported_message`, so the attendant sees it.
21. WHEN the person opens another conversation while files are being sent THEN the rest SHALL go on; IF one fails THEN the inbox SHALL say in which conversation, with a button that opens it, and the files, the reason and the text SHALL be there. Files attached and not sent also stay with their conversation until the page closes; closing or reloading the page with files being sent or waiting asks for confirmation.

## Out of scope

| Excluded                                            | Why                                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| resending a message that failed to send             | the item is about downloads; the reply path has its own rule (AD-011)            |
| grouping several photos as one album                | WhatsApp groups them by itself on the phone in most cases; unverified in Baileys |
| a saved sticker library, animated stickers from GIF | not asked; ideas for the backlog                                                 |
| files above 16 MB                                   | the limit of 04 (its Q3) stays; phones already shrink videos on upload           |
| a download that WhatsApp never gave keys for        | nothing to ask with                                                              |

## Side effects

| Item               | Applies? | Where                                                                                      |
| ------------------ | -------- | ------------------------------------------------------------------------------------------ |
| Access             | yes      | 2, 3                                                                                       |
| Error texts        | yes      | `unsupported_video`, `unsupported_sticker`, `busy`, `not_on_demand`, `unsupported_message` |
| Queue or job       | yes      | door 1, criterion 6; no new queue                                                          |
| Realtime           | yes      | existing `message` event                                                                   |
| Env var            | yes      | meaning of `FFMPEG_TIMEOUT_MS` and `FFMPEG_CONCURRENCY` in the docs                        |
| Screen or control  | yes      | composer and bubbles, both sizes, e2e                                                      |
| Copy               | yes      | all new texts                                                                              |
| WhatsApp behaviour | yes      | self-hosting: a real-phone step for retry, video and sticker                               |
| Contact data       | yes      | the `.thumb` object, noted for the erasure item                                            |
| Decisions          | yes      | one AD: outgoing kinds, conversions, thumbnail key, who may fetch                          |

## Assumptions

| Assumption                            | Chosen default | Rationale                                  | Confirmed? |
| ------------------------------------- | -------------- | ------------------------------------------ | ---------- |
| the phone may no longer hold the file | failed again   | nothing else can be done; the text says so | y          |

**Open questions:** none - all resolved or logged above.

## Answers

By the product-owner proxy, 2026-12-22:

- Q1 how a sticker is made: "Any jpeg, png or webp, through "send as". Attendants rarely have ready-made webp files." - criteria 8, 12
- Q2 files per send: "10. It covers normal use and fits the 20 messages a minute limit" - criterion 12
- Q3 the text with several files: "Caption on the first file that takes one." - criterion 13
- Q4 a failure in a batch: "Stop and keep the rest." - criteria 14, 15
- Q5 a video that cannot be converted: "Switch to document and wait for another press. The customer never gets a format the attendant did not choose." - criterion 11
- The phone may no longer hold the file: ""Try again" may fail repeatedly when the phone no longer has the file. That is acceptable, since we cannot know in advance." - Assumptions

## Differences from the source

None - no binding source.

## Sources

- Backlog item `midiav2` of the factory dashboard - binding - scope
