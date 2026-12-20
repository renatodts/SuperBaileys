# 15-voice-ogg review

Fresh reviewer sub-agent on 405d8cd: 2 low findings, both in the tests, none in production code.
Checked: ffmpeg argument order (all new options are output options; `asetpts` runs before the
`-ar`/`-ac` resample), `-frame_duration 20` is valid for libopus, `lastTime` still reads the final
`time=` line with the filter, the seconds clamp keeps undefined as undefined and agrees with the
stored payload and the send job, the Ogg page parser (lacing, 64-bit granule, EOS flag).

Fixed in the fix pass:

1. The jitter test's metadata check proved nothing, since its input had no tags: the input now
   carries `language` and `title` tags and the test asserts neither reaches the output (both do
   without `-map_metadata -1`, checked on ffmpeg 6.1).
2. A failed test could leave the fake converter in another mode: an `afterEach` resets it.

Notes left open: ffmpeg 5.1 (production) is not run in CI, so the first voice note after deploy is
checked in production (task 4); the waveform stays flat (backlog).
