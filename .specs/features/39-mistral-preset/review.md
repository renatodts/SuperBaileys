# Review: 39-mistral-preset

Fresh reviewer sub-agent on `da5777c..a7ad9ce`. Verdict: FAIL on docs only; code correct for
criteria 1-9, no key leak, other presets unchanged; `pnpm --filter @superbaileys/ai test` green.

| #   | Severity | Finding                                                                                | Fix pass                                                               |
| --- | -------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1   | medium   | Criterion 6 quoted panel text in Portuguese (AD-041)                                   | reworded in English                                                    |
| 2   | medium   | STATE progress line claimed `review.md` and finished gates                             | this file written; gates filled on the plan                            |
| 3   | low      | Criterion 7 tested only with `type` and `code` together, top level, transcription only | tests for `error.type`, code alone, a foreign code 1500 and `chat()`   |
| 4   | low      | Code 1500 matched for every provider                                                   | code alone only on Mistral's `object: error` shape                     |
| 5   | low      | Mistral accepting echoed `tool_calls` with extra fields unchecked                      | External behavior row, unverified, checked on the first real agent run |
| 6   | low      | 18-ai-tools plan still says fallback ids are `call_<n>`                                | note pointing to AD-055                                                |

Left open: PO condition 5 (a real WhatsApp voice note transcribed with Renato's key); a refusal of
ogg/opus becomes a backlog item for transcoding.
