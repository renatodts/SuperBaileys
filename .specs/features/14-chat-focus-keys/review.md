verified_sha: 0dae9509d8b31c357dc3119b2b75857e7c953d46
fix_pass_sha: 3525a6597ea46f3a52fd1e7a7ed74c68323daccf

# Review: 14-chat-focus-keys

Scope: every commit after `ec5152c` (`1779cea`, `e01559b`, `0dae950`); the working tree had no
uncommitted changes.

**Verdict: not ready - 2 findings.** Most of the request works in the running app: the cursor stays
in the box after Enter and after "Responder", Alt+R / Enter / Esc record, send and cancel a voice
note, Alt+↑/↓ change conversation, the tooltips show keycaps, "?" opens "Atalhos de teclado", and
`.specs/ui-guidelines.md` + AD-036 hold the guideline. Two things break: (1) text typed right after
Enter can be lost for good when that send fails after the server stored it, which is a `## Must
never` row, and (2) opening someone else's conversation on a desktop does not focus the box, which
criterion 4's own example requires.

How it was checked: I read the plan sentence by sentence, including the `## Answers` and the
approval conditions. I read the diff, with most attention on `apps/web/lib/shortcuts.ts`,
`apps/web/app/keys.tsx` and the `Chat` / `Inbox` changes in `apps/web/app/inbox.tsx`. I ran
`e2e/tests/keys.spec.ts` (desktop 1280x800 and phone 390x844: all pass) and the unit test
`apps/web/test/shortcuts.test.ts` (23 pass), and added a throwaway probe spec. All of this ran in a
scratch copy of the repo at `/tmp/rev14/repo`, using its own throwaway e2e stack (`E2E_SKIP_BUILD=1`).
State that the seed does not hold was made by stubbing responses in the browser with `page.route`,
as each probe below says.

## Captures

The plan has no `captures/` directory, and its "Differences from the source" says "no binding
capture; the request is text only", so there are no capture tables. I looked at the running screens
anyway (mic tooltip, "Cancelar resposta" tooltip, the "Atalhos de teclado" dialog at 1280x800, and
the conversation at 390x844). Nothing looked broken: tooltips sit above their control inside the
window, and the dialog lists the three groups with keycaps.

## Findings

1. **Text typed right after Enter is lost when the send fails after the server stored it.** This
   breaks the Must never row "What the agent typed right after Enter is lost", criteria 2 and 3.
   Because the box now stays editable while sending, the person types the next words while the
   first request runs. If that request fails with a 5xx or a network error, `send()` keeps
   `clientId.current` for the retry, and the box holds `"<sent> <typed after>"`. Pressing Enter
   resends the whole box under the old `clientMessageId`. `postMessage`
   (`packages/db/src/inbox.ts` ~1002) finds the stored row and returns it, so the server keeps only
   the first text. Then `remainingText(cur, sent)` sees `cur === sent` and empties the box. The
   typed-after words are neither sent nor kept, and no error is shown.
   - Probe (`/tmp/rev14/repo/e2e/tests/zz-probe.spec.ts`, "P1", desktop): `page.route` passed the
     first `POST /api/conversations/<id>/messages` to the server (real status 202, body
     `{"text":"probe-ok","clientMessageId":"3ece57ac-…"}`), then answered the page with 502 after
     1.5 s. Typed `probe-ok`, Enter, then typed ` probe-bom-dia`.
   - Result: after the failure the box held `"probe-ok probe-bom-dia"` and the page showed "Algo
     deu errado. Tente de novo.". After Enter the box was `""`, and the server's outgoing messages
     containing "probe" were `["probe-ok"]`. `probe-bom-dia` was lost.
   - Before this change the box was disabled during the send, so this path did not exist for text
     typed after Enter. Editing the text after a failure and retrying had the same old weakness.
2. **Criterion 4 / Q2: opening someone else's conversation on a desktop does not focus the box.**
   The criterion says "desktop, someone else's conversation → focused (notes are allowed)", and Q2
   says "no desktop o cursor vai para a caixa". `focusOnOpen` is called with
   `boxEnabled: !boxDisabled`, and the textarea stays `disabled` while `!noteMode && !can.reply`.
   So in a conversation another person handles, the cursor goes nowhere until "Nota interna" is
   ticked.
   - Probe ("P2"): `page.route` stubbed `GET /api/conversations/<id>` with `canAct.reply=false`
     (placeholder "Outra pessoa está atendendo…").
   - Result at 1280x800: `{"disabled":true,"focused":false,"active":"BODY","fine":true}`.

## Notes

- Esc cancels a pending reply from anywhere criterion 18 allows (list, timeline, body, composer), not only "in the message box" as criterion 9 says.
- The "Nota interna" tooltip reads "Nota interna: só a equipe vê", and criterion 10 lists "Nota interna".
- While recording, the primary button's tooltip reads "Enviar áudio" with Enter. Criterion 10 lists "Enviar" Enter.
- A successful send runs `setReplyTo(null)`, which also clears a "Responder" picked on another bubble while the send was running.
- `remainingText`: if the person deletes the sent text during the send and retypes exactly the same text, the box is emptied on success.
- The "Atalhos de teclado" button is hidden under `(hover: none)` (`inbox.css`), so on a phone the dialog cannot be opened. Criterion 15 does not name devices.
- Holding Enter on the focused "Enviar" while recording: auto-repeat clicks the button natively. The `event.repeat` guard covers only dispatched shortcuts. Focus moves back to the box quickly, so I saw no double send; this is a note only.
- A refused microphone: focus returned to the box and "Microfone indisponível" was shown, as the plan's state diagram says. I saw this in the scratch run, which was not a probe.
- `focusBox` keeps a pending request when the textarea is not mounted, and applies it on a later render. I found no screen that leaves the composer unmounted, so this is a note only.
- `.specs/STATE.md` had no "plan template note". The build added a line at the top of Decisions ("Before planning or building a screen, read `.specs/ui-guidelines.md` (AD-036)"), which meets criterion 20's intent.
- Guideline: the user-facing text is in Portuguese, the "never changes who receives a message or who owns a conversation without a recorded product decision" rule is there (rule 6), and today's shortcuts are listed. Criterion 20 and approval condition 2 are met.
- Unit tests cover ⌥R/⌥A/⌥M on a Mac and AltGr, as approval condition 3 asks. The `## Must never` rows other than the one in Finding 1 hold on the paths I read: no Ctrl/⌘, Dead or repeat match; `shortcutAllowed` checks `dialogOpen()`; `neighbourConversation` uses the list as it is at the key press; the focus-on-open check is false on a coarse pointer.
