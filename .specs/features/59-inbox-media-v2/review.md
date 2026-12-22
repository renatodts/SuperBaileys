# Review

## Release 1 (criteria 1-6, 10 gateway half, 20)

verified_sha: 6e9e55708f7402569053c2122399585e20b87d4d

Fresh reviewer sub-agent, 2026-12-22. Verdict: does what was asked on the main path; three edge paths to fix.

### Findings (all fixed in the fix pass)

1. A send job the gateway cannot read was removed without a word when the number logged out (`failWaitingSends`). Now reported `failed` from its ids alone.
2. The expiry of a person's request did not remove its fetch job, and a failure of an old job failed a newer request. The expiry carries `attempt`; a job older than `requestedAt` is skipped, and a failure carries `askedAt`.
3. A file the business sent from its phone was asked for under the contact's phone jid, not the chat it was sent to. `payload.mediaChatJid` keeps it.

### Notes

- `waSendRefSchema` required a valid `at` (fixed too: ids only).
- An old audio that is downloaded follows the usual path, so automatic transcription may run on it.
- If Redis fails between the commit and the enqueue, the file stays pending with no expiry (as before, for every fetch).
- Messages sent from the phone before this release have no stored chat address: the contact's address is used.

## Release 2 (criteria 7-19, 21)

verified_sha: 847ae32d9e3eff2a9a5b507d72774b1466b7579b

Fresh reviewer sub-agent, 2026-12-22. Verdict: fix findings 1 and 2 before merge; no critical defect.

### Findings (all fixed in the fix pass)

1. High: a text whose answer was lost went again as the caption of a photo, under a new id, so the customer could get it twice; leaving the conversation also dropped its id. A retry now always goes as its own message and the id is kept.
2. Medium: the reason of a stopped batch stayed on screen after the next text was sent.
3. Medium: H.264 inside an AVI was repackaged with its frames out of order. Only mp4/mov and Matroska/WebM are repackaged.
4. Low: the limit of 2 threads covered only the encoder; now decoding and filters too.
5. Low: changing "send as" with the arrow keys moved the focus away at the first step.
6. Low: a WebP header without a picture passed as a ready sticker.
7. Low: a mention typed after a text that was retried lost its person (text sends too, since 24).
8. Low: `.env.example` and the plan gave stickers the time limit of videos.

### Notes

- Not covered by a test: the 50 megapixel limit, the queue of 4 waiting conversions, a drop while recording or over a dialog, the browser's question on closing the page.
- A rotated iPhone video keeps its rotation when only repackaged (checked by hand with ffmpeg 6.1).
