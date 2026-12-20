verified_sha: b20540d91930cf09a09ac4bdcd504bdf283523db

# Review: 07-read-receipts

**Verdict: passes, with one minor finding (16a).** The request does what Renato asked. Only the person the conversation is assigned to, with "Marcar como lida" checked, sends a WhatsApp read receipt. Viewing someone else's conversation, a waiting or bot conversation, or a reply never sends one. The box is per person, starts unchecked and shows only to the owner. Checking the box marks the conversation at once. A hidden tab marks nothing. Making the tab visible again marks it. Every Answers clause Q1–Q8 holds in the code and in the running panel. The only exception is one extra `/read` call after a 503, described below.

How it was checked:

- Read the diff from 15e5725 to HEAD (nothing was uncommitted).
- Ran the feature's tests: api `read-receipts-api.test.ts` 13/13, wa-gateway `read-receipts.test.ts` 7/7, web 31/31.
- Ran the api and web (`tsx src/main.ts`, `next dev`) against a **throwaway copy of the database** (`sb_review07`, made with `CREATE DATABASE … TEMPLATE superbaileys` and dropped afterwards) and Redis db 7 (flushed afterwards).
- Seeded extra inbound rows into the copy with SQL.
- Drove the panel as ana@demo.com with Playwright at 1280×800.
- The `/read` 503 and the failed `PATCH` were reached two ways: a browser stub (`page.route`), and a real 503 (see the probe).

No captures: the spec has none, so there are no inventory tables.

## Findings

1. **Criterion 16a / PO proxy condition 3: after a 503 the panel calls `/read` once more, prompted by its own event.**
   - What happens: when the panel count is above 0, `POST /read` first zeroes it and publishes a realtime event (`if (wasUnread) await publish(...)` comes before the enqueue). Then it answers 503. The panel receives its own event, refreshes, sees `whatsappUnread > 0` and calls `/read` again.
   - Why it breaks the spec: 16a allows another call only on the next trigger: "a live refresh caused by **another** event". Condition 3 says "nem gerar novas chamadas fora dos gatilhos do critério 16".
   - It is bounded: the second call finds the panel count at 0 and publishes nothing, so the calls stop there. No loop.
   - Probe (throwaway DB copy):
     - Input: inserted an inbound row with `payload.chatJid = '123-456@g.us'`, which `enqueueRead`'s zod regex rejects, so the api returns a real 503. Set `unread_count = 1`, then opened the conversation as Ana with the box checked.
     - Result: `POST /read 503` at 2889 ms and at 2916 ms (React StrictMode mounts twice in dev). Then `GET /conversations/:id` and `GET …/messages` at 2922 ms, the refresh caused by the api's own event. Then a third `POST /read 503` at 2939 ms. Nothing more in the following 8 s.
   - No error line showed. That part of 16a holds; it was also checked with a stubbed 503.

## Notes

- With the box checked, opening the conversation queued one `wa.message.read` on `wa-read-<numberId>` with the 2 unmarked keys and stamped both rows. With the box unchecked, opening still called `/read` (panel count 2 → 0) and queued nothing.
- The preference persisted across logout and login. A failed `PATCH /me/preferences` (stubbed 500) put the box back and showed "Não foi possível salvar. Tente de novo."
- Tab visibility, forced in the page with `visibilityState`: opening the conversation while hidden made 0 `/read` calls. Making the tab visible made 1 call (204), and the row was stamped.
- Two `/read` calls in parallel (two tabs, or StrictMode in dev, as seen above) both collect the same unstamped rows. `stampReadReceipts` runs after the enqueue, so the same receipt can be queued twice. The plan assumes duplicates are harmless; that assumption is "blocks go-live" (README step 6).
- When the 5 s queue timeout fires but `queue.add` still succeeds later, the api answers 503, the rows stay unstamped and the next open sends the receipt again. Same duplicate assumption.
- A row whose `payload.chatJid` fails `waReadSchema`'s regex would make every `/read` for that conversation answer 503, and no receipt would ever go out. Real ingest cannot store such a row: `ingestInbound` stores only `formOf`-valid chat ids, the same pattern, otherwise there is no contact and nothing is stored. So the probe needed hand-made data.
- The receipt worker starts with the session, before the socket opens. It polls in 5 s delays until the socket opens or the job is 24 h old. `DelayedError` does not use up attempts, which matches criterion 13. Failed jobs are kept for 1 day (`removeOnFail: {age: 86400}`), so "kept as failed" means one day.
- The read worker is a separate `Worker` with no limiter, created next to the send and media workers in the same lock-held session. That satisfies criteria 11 and 12 by construction (I did not re-probe it outside the gateway tests).
- The panel count is no longer zeroed while the tab is hidden; before this change it was zeroed on any refresh. Criterion 16 approves this.
- The checkbox appears in the header next to Transferir/Devolver/Resolver only when the conversation is open and owned by the viewer. The visibility rule is client-side; the server rule (`mayMarkOnWhatsapp`) is what actually limits who can send receipts.
- `GET /me` and `POST /me/agency` now make one extra query each to read the preference; `PATCH` returns the value from the request without reading it back.
- README step 6 (criterion 19) is present. Real-phone blue ticks were not verified: WhatsApp cannot be reached from the sandbox.
