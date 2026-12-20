verified_sha: 7ecf4e3fafd48b7f387823eab78ec7353f9bd94a
fix_pass_sha: ae0c14fb2d6e6f93fe4f76be9b40f6292acdcc35

# Review: 03-inbox (commits b639e5b, 9b36ed8, 7ecf4e3 after 718a099; nothing uncommitted)

**Verdict: changes needed.** Most of the feature works end to end: login, the tenant-scoped list, live
updates over SSE through the web proxy, take/reply/transfer/release/resolve, notes, the quoted send,
statuses that only move forward (a `read` followed by `delivered` stays "Lida"), edit/delete/reaction,
the numbers page with the QR, the accounts CLI, the boot retry, and the edit-carrier drop. Two probes
confirmed real problems: a reply that quotes a long customer message gets stuck forever, and an agency
master still sees an archived company's conversations.

How I checked: `pnpm build`, then worker, api and web started against a **throwaway copy of the dev
database** (`sb_review`, created from `superbaileys`, dropped afterwards) and **Redis db 9** (flushed
afterwards), on api 3101 and web 3100. Gateway events came from `/tmp/fx/fakegw.mjs`, run with that env.
I used Playwright at 1280x800 and 390x844, curl through the web proxy, and the CLI against the copy.
`pnpm test` passed. The dev database and Redis db 0 were never touched. Scratch files are in `/tmp/rv`.

## Captures

`.specs/features/03-inbox/captures/` does not exist, and the plan says "Differences from the source:
None - no capture binds". The only image, `screens/inbox-desktop.png`, is a screenshot the builder took
of the app (`/tmp/fx/shot.cjs`), not a design. So there are no capture tables. I brought the running app
to the same state (Ana, "Resolvidas", Maria Souza, 1280x800): it draws the same thing, with one
"Reabrir" action. I also checked the 390 px layout: list, then the conversation full screen with
"← Conversas", and no horizontal scroll (scrollWidth 390).

## Findings

1. **A reply that quotes a customer message longer than 4096 characters is never sent and stays
   "Enviando" forever. The conversation is taken anyway.** `postMessage` (packages/db/src/inbox.ts
   ~742) copies the quoted message's full text into `quoted.text`. Inbound text has no length limit
   (`waInboundSchema.text: z.string()`), but `waSendSchema.quoted.text` is `.max(4096)`. `enqueueSend`
   runs after the commit, its zod check throws, and the error handler answers 400. By then the take, the
   history line and the `pending` row are already committed. A repost of the same `clientMessageId`
   tries again and fails the same way, so nothing is ever queued. The agent sees "A mensagem precisa ter
   entre 1 e 4096 caracteres." although their own text is 16 characters. Breaks criterion 16 and
   criterion 19 (repost re-queues a pending row).
   - Probe: injected `in X 5511900000077 Longo LONG-1 text <5000 × "a">`. As Ana, posted
     `{"text":"Resposta citando","clientMessageId":<uuid>,"quotedMessageId":<that message>}` twice to
     `/api/conversations/<id>/messages`.
   - Returned `{"error":"invalid_request"} HTTP 400` both times. Timeline: `in text`,
     `internal event` (Ana assumiu), `out text pending "Resposta citando"`. No `bull:wa-send-<number>`
     key exists in Redis. The list shows the conversation owned by Ana with preview "Resposta citando".
2. **An agency master sees an archived company's conversations and messages.** `loadAccess` lists only
   active companies in `/me`, but it gives a master `ctx.companyIds = '*'`, and `app_company_visible`
   then lets every company of the agency through, archived ones included. `GET /conversations` and
   `GET /conversations/:id/messages` therefore return the archived company's data, while
   `GET /conversations/:id` answers 404 (because `roleOf` uses the active list). SSE `visibleTo` also
   passes `'*'`, so a master gets that company's realtime events. This breaks criterion 4 ("master of X
   -> every active company of X") and the Must never row "an archived company ... keeps using the
   panel".
   - Probe, on the throwaway copy: made carla a master of Agência Demo and set Oficina do Zé to
     `archived`. Logged in as carla.
   - `/me` companies = `['Padaria Pão Quente']`, `isMaster: true`.
   - `GET /api/conversations?view=all` returned `Oficina do Zé Zeca` and `Oficina do Zé Carlos`.
   - `GET .../messages` on Zeca's conversation returned `"text":"Oi oficina"`.
   - `GET /api/conversations/<same id>` returned `404`.
   - `GET /api/numbers` listed `Oficina do Zé Atendimento`.

No `differs` rows: there are no captures (see above).

## Notes

- Disproved with a probe: the login throttle does not lump all browsers onto the web server's IP. Next
  fills `x-forwarded-for` itself. 10 failures from 127.0.0.1 → 429 there, and the right password from
  127.0.0.2 → 200. A forged `x-forwarded-for` gets past the per-(ip, e-mail) limit by design. The
  per-e-mail limit of 30 still holds.
- Verified live:
  - criteria 1, 3: e-mail in any case; cookie flags; 401 without a session; 403 `csrf`.
  - criterion 12: a live inbound moved Ricardo to the top without a reload.
  - criterion 13: empty and error states, using browser stubs (`page.route`) returning 500 and then
    empty.
  - criterion 14: redirects to `/login`, "E-mail ou senha incorretos.", "Sair".
  - criteria 16-18: pending shown at once; the quoted job carries `{id, fromMe:false, text}`; reply-take
    plus history line; 409 `not_owner` with nothing queued.
  - criterion 20: sent → read → delivered stays "Lida".
  - criterion 21: an edit gives "editada" and the new text; a reaction shows 👍 1; an update for an
    unknown id is retried.
  - criteria 25-31: as Ana on a conversation Bruno owns, take 409, transfer/release/resolve 403, note
    202; views and the company filter behave.
  - criteria 32-34: an agent gets 403 on start/stop/qr and POST /numbers; for an admin, add creates the
    number `stopped`, "Conectar" sets running and bumps the version, the QR SVG refreshes every 3 s
    until "Conectado!", and "Parar" sets stopped.
  - criteria 36-37: the CLI exit codes and messages.
  - criterion 40: the worker logged "database not ready, retrying" once, then ran.
- No message text appeared in the worker or api logs while I tested (criterion 24).
- Criterion 22: a `fromMe` message that starts a new chat creates the conversation as `resolved`
  (inbox.ts ~203). The plan's state diagram only covers a customer's first message, so this is a
  builder choice the plan does not state.
- A late `sent` (with its `clientMessageId`) turns a `failed` message into `sent`: `advanceTo` ranks
  `failed` as 0. That is arguably the truth, but the plan only draws `pending -> failed`.
- A quote of a deleted message still sends the original text to WhatsApp as the quote. The panel shows
  "Mensagem apagada" in its place.
- In the timeline, the quote shows the quoted message's current (edited) text, not the text the
  customer saw quoted.
- "responder" is offered on own pending messages. Quoting one is silently dropped, because the message
  has no `wa_message_id` yet.
- An edit of a media caption rewrites the list preview as plain text without the kind label
  (`previewOf({kind:'text'})`).
- A worker `realtime` publish failure after the commit makes the job retry. The retry is a no-op
  (idempotent), so that event is never sent; the panel catches up on the next event or reconnect.
- At 390 px the top bar wraps "Sair" onto a second line. It still works.
- The banner flags Balcão (desired running, status idle) while the numbers page shows it as "Parado",
  which reads oddly next to "está desconectado". This rule (`isProblemNumber`) predates the feature.
- `.gitignore` now covers `apps/web/AGENTS.md`, as the coordinator asked.
