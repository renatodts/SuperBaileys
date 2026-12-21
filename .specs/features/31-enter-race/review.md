verified_sha: 3d75f7e8b83f7c78d4bc7c99764b48b28ec525ea

# Review: 31-enter-race

**Verdict: not ready.** The text path does what the request and Q1-Q3 ask: the box empties at
Enter, what is typed after is kept, a failure puts the text back in front, Enter during the POST
starts nothing, the next Enter is accepted before the refresh, and Alt+↑/↓ is refused while a send
runs. But ending the busy flag before the refresh broke the file path in two ways a probe confirmed
(a file is sent twice; keys typed during an audio-file upload are lost), both breaking `## Must
never` rows, and criterion 5 (three CI runs with 0 flaky, approval condition 4) has no evidence.

Scope: commit 3d75f7e (the only one after 1382626); nothing uncommitted.

Screens: there is no capture for this feature (no binding image), so there are no inventory
tables. The behaviour was checked in the running app through Playwright (the e2e compose project,
its own throwaway database), with routes slowed or stubbed in the browser as said per probe.

Runs:

- `E2E_SKIP_BUILD=1 pnpm e2e tests/keys.spec.ts --repeat-each 3` (local, no retry): 54 passed,
  42 skipped (phone skips the keyboard flows), 0 failed.
- `pnpm --filter @superbaileys/web test`: 17 files, 135 tests passed.

## Findings

1. **A file is uploaded twice when Enter (or "Enviar") is pressed during the timeline refresh
   after the upload.** Breaks the Must never row "A press sends text the agent did not send, or the
   same text twice" and Q2 ("without ever sending something the agent did not send"). Cause:
   `sendFile` now ends `busy`/`sending` in `finally` and then `await refresh()` before returning,
   while `send()` clears the attachment (`setFile(null)`) only after `sendFile` returns. In that
   window the file is still attached, the primary button is enabled and `send()` passes its guard,
   so it uploads the same file again with a new `clientMessageId`. Before this change `busy` held
   through the refresh, so this could not happen. It applies to every file, captioned or not.
   - Probe (throwaway `e2e/tests/zz-probe-31.spec.ts`, deleted; copy in `/tmp/review31/`): attach
     `dup.txt`, type `dup-legenda`, Enter; the real `/media` upload goes through; the GET
     `/conversations/:id/messages` refresh after it is held 2.5 s in the browser (`page.route`);
     150 ms after the `/media` answer, Enter again.
   - Returned: the composer still showed `dup.txt · 3 B`, primary button enabled: `true`, uploads
     seen: `["dup-legenda", ""]` (expected 1 upload, got 2).
2. **Keys typed while an audio file uploads are lost.** Breaks the Must never row "A key typed
   during a send is lost" and its mechanism "every later write to the box is an updater on the
   current value". For an audio file the text is not taken at the press (it goes as its own
   message after the upload); after the upload `send()` continues with the `text` captured at the
   press, `takeText(text, …)` and writes `setText(pick.rest)` - a plain value, not an updater - so
   whatever was typed during the upload is overwritten with `''`. The old code used
   `setText((cur) => remainingText(cur, posted))` and kept it.
   - Probe (same throwaway spec): attach `a.mp3` (`audio/mpeg`), the `/media` answer stubbed in the
     browser with `200 {}` after 800 ms (`route.fulfill`, nothing stored); type `audio-texto`,
     Enter, type `-depois`.
   - Returned: box during the upload `"audio-texto-depois"`, box after `""`, text POSTs
     `["audio-texto"]` (expected box `"-depois"`).
3. **Criterion 5 is not shown met.** It asks for three `workflow_dispatch` runs of `ci` on the
   branch, each with 0 flaky, and approval condition 4 asks to link the three reports in the plan.
   The plan has no links and `gh run list --branch claude/project-thread-4kwfpr` returns no runs.
   (Local runs pass without retry, see Runs; that is not the CI criterion.)

## Notes

- Audio file with text: during the upload the text stays in the box (`"audio-texto-depois"` above), so the "never mixed" promise of criterion 1 does not hold on that path; Q4 only names captions, so this is a note beside finding 2.
- 17's plan: only criterion 2 carries the "refined by 31" line; approval condition 2 asks criterion 3 to be marked too, and the brief names 13a, which is not marked either.
- The plan's Docs row says "doc map", but the plan has no `**Docs check:**` line (docs/docs-maintenance.md rule); no stale `remainingText` / "second Enter waits" text found in docs, README or AGENTS.md.
- `.specs/ui-guidelines.md` Focus rule 2 says what approval condition 1 asks (take at the press, put back on failure, second submit does nothing).
- `sendFile` sets `sending.current` synchronously before its first `await`, so Enter during an upload starts nothing (approval condition 3); the e2e example for it exists.
- `workRef` reads `sending.current` when Alt+↑/↓ is pressed, not at render, so the guard holds before the next render.
- The voice-note path (`sendVoice` → `sendFile`) has the same "busy ends before refresh" change; the recorder is idle again by then, so no double send was found there (not probed).
- A failed caption upload restores the untrimmed text taken (`restoreText(taken, cur)`), which matches Q4.
- Mentions picked during the POST are kept for the next message (`picked.current` filter); on failure the sent picks stay, matching the restored text.
- The e2e "next Enter is accepted before the refresh" test holds every GET on `/messages` 1.5 s after the first POST; it proves the claim only because the refresh issues that GET.
