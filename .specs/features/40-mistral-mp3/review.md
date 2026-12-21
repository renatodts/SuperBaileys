# Review: 40-mistral-mp3

Fresh reviewer sub-agent (break-the-plan and code review together, urgent production fix).
Verdict: FAIL on two medium findings, fixed in the fix pass.

| #   | Severity | Finding                                                                    | Fix pass                                                                                |
| --- | -------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | medium   | A retried call's `failed` log line dropped the provider status and message | `TranscribeRetry` carries `httpStatus` and `providerMessage`; `main.ts` logs them; test |
| 2   | medium   | AD-021 still said ffmpeg runs only in the api                              | amended in STATE and decisions                                                          |
| 3   | low      | A conversion timeout is reported as `unsupported_format`                   | accepted                                                                                |
| 4   | low      | A retry downloads and converts again                                       | accepted (under 1 s of CPU, 25 MB cap)                                                  |
| 5   | low      | ffmpeg stderr is not captured                                              | accepted                                                                                |
| 6   | low      | No test runs the real ffmpeg inside `transcribe`                           | accepted: `ffmpeg.test.ts` covers the converter                                         |

Open: PO condition 5, a real voice note through Mistral after the deploy.
