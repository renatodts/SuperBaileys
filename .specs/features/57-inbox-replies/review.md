verified_sha: 9eb42fe952e3cf26ee605e39974022bc0b1e1119

# Review: 57-inbox-replies

**Verdict: needs a fix pass.** Two `## Must never` rows are broken in the message box (findings 1 and 2), and there are two smaller confirmed defects (3 and 4). Reading the api, database, signature, audit, tenant isolation and gateway code turned up no confirmed defect. The four quoted answers (Q1 to Q4) are respected.

How it was checked: every commit after 4ce453f was read against the request, the answers, the criteria and the `## Must never` rows. The web probes ran the real `Inbox` component, bundled into a scratch page in headless Chromium with a stubbed api. "Loading" means `GET /quick-replies` never answers; "failed" means it answers 500. Nothing was checked against real WhatsApp.

## Findings

1. **High - the raw `/shortcut` still reaches the customer while the list is loading or failed** (Must never row 5, criterion 7). Only Enter/Tab in the box with the inline list open is guarded (`apps/web/app/inbox.tsx`, textarea `onKeyDown`). `send()` has no guard, so other paths post the shortcut. The company has a reply `oi`; the box holds `/oi`:
   - Click the Send button, list loading: `POST /conversations/C/messages {"text":"/oi",...}`. The same happens with the list failed. This is the normal way to send on a phone.
   - Click the Send button, list loaded and showing the match: also posts `/oi`. Criterion 7 does not cover this case by its letter, but the customer gets the same raw shortcut.
   - List loading, open the picker with its button, click back in the box, Enter: posts `/oi`, because `slashOpen` is false while the picker is open.
   - List loading, Esc, then Enter: posts `/oi`. Criterion 7 makes no exception for a dismissed list.
   - Control: list loading, plain Enter: nothing is posted, as specified.
   - Fix direction: put the check in `send()`, where every path passes.

2. **High - picking a reply erases what was typed** (Must never row 6, criterion 7). The picker stores its caret when it opens, and `null` means "replace the whole box". The box stays editable while the picker is open, and that value is never recomputed.
   - Probe: type `/oi`, open the picker with the button, click in the box, go to the end and type ` seu pedido 123 saiu hoje`, then pick the reply `Ola!`. The box went from `/oi seu pedido 123 saiu hoje` to `Ola!`; the typed sentence is gone.
   - Same cause, no loss: type `Bom`, open the picker, type ` dia`, pick. The result is `Bom Ola! dia`: inserted at the old caret, not the current one.

3. **Medium - the first conversation opened after 5 minutes on the page may not show the attendant as viewing for up to 20 s** (criteria 15 and 25). `in-use.ts` starts listening only when the first chat mounts, and `useChatPresence` calls `beat()` before `whenUsed()` does that. `lastUsedAt` is then still the page load time, so the first beat is treated as idle and skipped, although the person has just opened the chat.
   - Probe: load the inbox, advance the clock 6 min, open a conversation with no further input: 0 `POST viewing` after 3 s, 1 after 21 s. The typing watch is delayed equally.
   - Any later pointer move or key hides it, so it mostly affects a tap on a phone.

4. **Low - a `/` pick can put more than 4096 characters in the box.** `insertReply` returns early for a `/query` replacement and skips the length check that the button path has.
   - Probe: a stored reply of 4096 characters containing `{{nome}}`, with an 18-character contact name, picked by `/oi` + Enter: the box holds 4106 characters and no message is shown. The api limit is 4096, so the send should be refused; that request was not probed.

## Notes

Not probed unless stated.

- Opening a conversation now calls `crypto.randomUUID()` during mount; on a plain-HTTP origin other than localhost the chat crashes (seen while setting up the probe). Sending already needed that function and the docs ask for TLS, but reading used to work.
- Leaving a conversation while its first viewing POST is still running can let the DELETE arrive first, leaving a ghost viewer for up to about a minute (fast switching with Alt+arrow).
- After a customer's message clears the typing sign, the gateway's watch keeps its old state unless WhatsApp sends a pause, so typing resumed within 3 s of the last event is dropped until the next sign.
- Any `message` event clears the typing sign, including the attendant's own send, not only a new customer message.
- Turning "Show when the customer is typing" off does not end a running watch: the number can stay online up to 45 s more.
- The profile preview shows the raw name; the sent signature strips `*`, `_`, `~` and backticks from a name and cuts it at 40 characters, so the preview can differ from what the customer reads.
- Cutting a name at 40 UTF-16 units can split an emoji.
- `PATCH /me/preferences` with a valid preference and an invalid signature saves the first and then answers 400.
- Two admins editing one quick reply at once: the update writes both columns from an unlocked read, so a shortcut-only edit can undo a concurrent text edit.
- In Team, switching company while its quick replies load can show the previous company's list if that answer arrives last.
- `presence subscribe failed` logs the raw error message, not a fixed code, while the plan says gateway logs carry ids and codes.
- Whether WhatsApp delivers typing after one subscription per watch is still open until the real-phone check (self-hosting step 13).
