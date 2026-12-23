# Voice notes the customer cannot open: every converted voice note is a valid Ogg/Opus stream

**Approved**: 2026-12-20 - product-owner proxy: "APPROVE" with 3 conditions: (1) after deploy, send a Chrome voice note, check its pages with ffprobe in the api container (ffmpeg 5.1) and have Renato confirm it opens on his iPhone; (2) also send one Safari/iPhone (mp4) voice note; (3) write down the 0.5 s rule - Approved by proxy under Renato's standing authorization of 2026-12-20
**Review:** 2 low findings (fresh reviewer at 405d8cd), both fixed in the fix pass
**Gates:** lint, typecheck, tests (660 passed) and build green; the jitter test fails without the fix (`expected 48336 to be 48000`)
**Break the plan:** round 1 - critical: 0 - high: 0 - low: gaps in the input are dropped, not kept as silence (accepted, noted in the code); `-frame_duration 20` pinned so the 960-sample test cannot break on a libopus default change; ffmpeg 5.1 is not run in CI, so production is checked after deploy (task 4). Safari AAC 44.1/48 kHz, Firefox ogg and mp3 inputs checked on ffmpeg 6.1: every granule equals 960 × packets

## Problem

Renato (2026-12-20): "sometimes sending the audio doesn't work and the customer can't open the audio" (translated).
He recorded two voice notes in Chrome at 19:04 (BRT); the first did not open on his iPhone, the second did.
Both were delivered and read, so the send itself worked; the file was the problem.

Evidence from production (S3 objects read with ffprobe in the api container, ffmpeg 5.1 from Debian):

| Note           | Ogg pages (granule, packets)                     | First audio packet pts |
| -------------- | ------------------------------------------------ | ---------------------- |
| failed (48ed…) | 47976 / 50, 96000 / 50, 101112 EOS               | -336                   |
| played (35f1…) | 48000 / 50, 96960 / 51, 106872 EOS               | -312 (= pre-skip)      |
| WhatsApp's own | 86712 / 27, 111672 / 6 (120 ms packets, no tags) | 0                      |

The failed note's first audio page claims 47976 samples while holding 50 × 960 = 48000. RFC 7845 §4
makes that an invalid stream; WhatsApp on iPhone refuses it. The cause: ffmpeg's Ogg muxer derives
granules from packet timestamps, and Chrome's MediaRecorder rounds WebM timestamps to the
millisecond, so a jitter of half a millisecond (24 samples) leaks into every granule. It happens only
on some recordings, which matches "sometimes" (translated).

## Must never

| Must never                                                        | Mechanism                                                                           | Criteria |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------- |
| A voice note goes out with granules that do not match its samples | `toVoiceNote` renumbers timestamps from the decoded samples (`-af asetpts=N/SR/TB`) | 1, 2     |
| A voice note goes out as 0 s                                      | the api sends `max(1, round(seconds))`                                              | 3        |

## Criteria

1. `toVoiceNote` output: every audio page's granule equals 960 × the packets completed so far
   (20 ms Opus frames), for an input whose WebM timestamps jitter (test with `-bsf:a setts`).
2. The output carries no metadata copied from the recording (`-map_metadata -1`; WhatsApp's own
   notes carry none).
3. A voice note whose conversion reports under 0.5 s is stored and queued with `seconds: 1`
   (product rule: WhatsApp never receives a 0 s voice note; anything else rounds to whole seconds).
4. The existing voice-note tests (webm → ogg with duration, ptt and seconds in the send job, mp4
   playback for Safari) still pass.

## Out of scope

- Waveform: Baileys skips it because the optional `audio-decode` package is not installed; the bubble
  shows a flat line on the customer's phone. Plays fine; backlog.
- Re-sending the notes already sent with a bad file.
- Matching WhatsApp's 120 ms packets or bitrate.

## Tasks

1. `apps/api/src/ffmpeg.ts`: add `-af asetpts=N/SR/TB -map_metadata -1 -frame_duration 20` to `toVoiceNote`.
2. `apps/api/src/media-routes.ts`: clamp `seconds` to at least 1, rounded.
3. `apps/api/test/media-api.test.ts`: jitter test with an Ogg page parser (criteria 1, 2), short-note
   test (criterion 3). The jitter test fails without task 1 (`expected 48336 to be 48000` on ffmpeg 6.1).
4. After deploy: send a Chrome voice note in production and check its pages with ffprobe.
