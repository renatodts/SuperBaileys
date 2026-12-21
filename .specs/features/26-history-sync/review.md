verified_sha: 0a3b4b4acbccb9888d410795f2497815438a6be3
fix_pass_sha: 883acff76e05b37952ea2f07c7206e69edabad60

# Review: 26-history-sync

**Verdict: changes needed.** The gateway, db and api do what the request and the plan ask, as far as code reading and the package tests show. The Must never rows hold on every path I traced. The timeline top breaks in two ways, and both were confirmed in the browser:

- In a conversation with more than one stored page, "Sincronizando…" goes away right after the request. The "Mensagens anteriores" button takes its place. This breaks the request's "mostrar 'Sincronizando…' no topo" and criterion 22.
- A conversation whose timeline only just overflows asks WhatsApp as soon as it is opened. This breaks criterion 21 ("opening a conversation never requests by itself") and the Q4 answer ("never on open"), and it spends the number's hourly budget.

Scope: every commit in `02b0e56..HEAD` (915f30a..0a3b4b4). Nothing was uncommitted.

How it was checked:

- I read the request, the ingest note, each `## Answers` reply and the plan against the diff.
- I read `apps/wa-gateway/src/history.ts`, `session.ts`, `packages/db/src/history.ts`, `inbox.ts` (`ingestInboundTx`, `unmarkedInbound`), `groups.ts` (`requestMediaFetch`), `apps/api/src/routes.ts`, `apps/worker/src/wa.ts`, `packages/shared/src/wa.ts`, `apps/web/app/inbox.tsx` and `numbers/numbers.tsx`.
- Package tests (green): `wa-gateway test/history.test.ts` 13/13, `db test/history.test.ts` 13/13, `api test/history-api.test.ts` 5/5.
- Browser probes: a throwaway Playwright spec and config in `/tmp/hs-probe/` (outside the repository), run with `E2E_SKIP_BUILD=1 pnpm e2e --config /tmp/hs-probe/pw.config.ts`. That uses the e2e compose project's own throwaway database, which is seeded and then removed. The probes stub responses in the browser with `page.route`. Each stub is described below. The api and web builds were newer than every source file.

## Screens

The plan has no capture ("Differences from the source: None - the request has no capture"), and `.specs/features/26-history-sync/captures/` does not exist. So there are no capture inventory tables. The timeline top and the number dialog were checked against criteria 21-23 instead (see Findings and Notes).

## Findings

1. **"Sincronizando…" goes away right after the request in a conversation with more than one stored page (criterion 22; request: "mostrar 'Sincronizando…' no topo").**
   - Cause: `refresh` in `apps/web/app/inbox.tsx` does `setHasMore((h) => h || page.hasMore)`. The newest page of a long conversation always says `hasMore: true`. The `conversation` realtime event that `POST /conversations/:id/history` publishes runs `refresh`, which turns `hasMore` back on. The top then renders the "Mensagens anteriores" button instead of `HistoryTop`. Any live message has the same effect while a request waits.
   - Probe A, at 1280x800 on the seeded `historyConversationId`:
     - Stub: GET `/api/conversations/<id>/messages` returns the real page with `hasMore: true`. GET `...?before=` returns `{ items: [], hasMore: false }`.
     - Real: `POST .../history` and realtime.
     - Steps: click "Mensagens anteriores", then "Buscar mensagens anteriores".
   - Result:
     - `POST .../history 202`, followed by the realtime-driven `GET /conversations/<id> 200`.
     - After 4 s: `Sincronizando visible = false ; "Mensagens anteriores" visible = true`. Screenshot: `/tmp/hs-probe/probeA.png`.

2. **Opening a conversation can ask WhatsApp by itself (criterion 21 "opening a conversation never requests by itself"; Q4 answer "Approved", whose Assumptions row reads "never on open").**
   - Cause: `onTimelineScroll` fires on the programmatic scroll to the bottom at open. When the timeline overflows by 40 px or less, the scroll position stays at or below 40, the check `scrollTop > 40` does not stop it, and with `hasMore` false and state `idle` it calls `requestHistory()`. No scroll by the person is needed.
   - Probe B, at 1280x800:
     - Stub: GET messages returns n copies of the seeded message (the first with `lines` lines of text, `hasMore: false`). GET `/api/conversations/<id>` is forced to `history: idle`. `POST .../history` is fulfilled with a stub and counted.
     - Steps: reload and open for n = 1..20 and lines = 1..4, until the overflow is between 1 and 40 px.
   - Result: `n=6 lines=2 overflow=3 scrollTop=0 POSTs on open=1`, with the top showing `"Sincronizando…"`. Screenshot: `/tmp/hs-probe/probeB.png`.

## Notes

- I did not run the gateway queue or socket: WhatsApp is unreachable here. Pacing, the half cap for admin jobs, `moveToDelayed`, the re-run guard and the timeout and failed paths were read in `processHistory` and `HistoryPacer`, and match criteria 11-17.
- The on-demand request always uses the contact's phone jid (`chatOf`: `contacts.jid ?? contacts.lid`) as `remoteJid`. The anchor message may have been stored under the `@lid` chat, and the anchor key pairs that message's id with the other jid. Whether the phone answers that is not covered by README step 10.
- A late answer (after the timeout) goes through the bootstrap path. It is cut to the newest 30 items, `history_anchor` does not move, and the state stays `failed`. The UI does not load the newly stored older page until the person asks again. The skipped items are not lost: the next request re-asks them.
- `history_unavailable` is also returned when the conversation has no stored WhatsApp message to anchor on. The copy ("o número precisa estar conectado") then blames the connection. The "Buscar mensagens anteriores" button still shows for such conversations and always fails.
- If the dialog's request comes back 400, `errorText('invalid_request')` shows "A mensagem precisa ter entre 1 e 4096 caracteres." The form only offers valid values, so this needs a hand-made request.
- If `processHistory` throws anything other than a fetch error (Redis, publish), the job is removed with `attempts: 1` and the state stays `requested`. The timeline shows "Sincronizando…" for up to 60 min, and the UI only sees `failed` on its next refresh.
- History media starts `on_demand` and downloads on "Baixar" (approved in Q6). The request's "baixar quando alguém abrir" is read as opening the file, not the conversation.
- The thumbnail WhatsApp sends with a message (optional in Q6) is not shown for `on_demand` one-to-one media. `MediaContent` renders a file row.
- A panel send whose `sent` update has not stored its `waMessageId` yet could be stored a second time by a history set that arrives in that window. This is a narrow race, and I did not probe it.
- `pickHistoryConversations` reads up to 500 conversations and runs one select per row. That is fine at the current sizes.
- The Must never rows on read receipts (`unmarkedInbound` excludes `payload.history`), bots (the history lane never calls `botOnInbound`), the 24 h wake, dedupe (`onConflictDoNothing` on `(wa_number_id, wa_message_id)`), no `groupMetadata` from history, the admin and visibility checks (`managed`, `getConversation`) and the ids-only logs all hold in the code I read.
- AD-045 in `.specs/STATE.md` names the 24 h wake exception (condition 3). README step 10 is present (condition 4).
