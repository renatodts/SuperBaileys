verified_sha: ce8244cf09123e7a4bf14ad8d2b905e1cbf5d440

# Review: 11-bot (commits 869c625..ce8244c, nothing uncommitted)

**Verdict: not ready. Two problems need fixing.** The flow engine, the entry rule, ownership, the limits, the re-entry window, retries, the timeout and idle jobs, the routes, RLS, the audit rows and the screens otherwise do what the request, the plan and the quoted replies ask. The two problems are:

1. A question that saves to a **text** (or select) custom field rewrites any answer shaped like `DD/MM/AAAA` into `AAAA-MM-DD` before it stores it, so the contact gets a different value from the one the customer typed and the one the summary shows.
2. Criterion 4 says an unreachable step is "accepted (warning only, shown in the editor)". The editor shows no warning.

How it was checked:

- I read every changed file in `packages/bot-engine`, `packages/db/src/bot.ts`, `bot-agents.ts`, the `inbox.ts`/`contacts.ts` changes, the migrations, `apps/worker/src/wa.ts`, `packages/shared/src/{bot,wa}.ts`, `apps/api/src/bot-routes.ts`, the `crm-routes.ts`/`routes.ts` changes and the web screens.
- I ran api, worker and web and drove them with Playwright at 1280x800, plus 390x844 for the editor:
  - `/bots` and `/numbers` used live data. Both are read-only: nothing was created, linked or switched.
  - The agent page used a stubbed `GET /bot-agents/:id`. `PATCH` was stubbed too, so "Salvar" wrote nothing.
  - "Testar" called the real `simulate`, which writes nothing.
  - The inbox timeline used stubbed `/api/conversations*` responses.
- No data in the dev database was changed.

## Captures

`.specs/features/11-bot/captures/` does not exist. The plan says: "None - no capture binds; the screens follow the Glass UI already on `main`". So there is no capture to inventory and no table here. The screens I opened (`/bots` list, agent editor with Testar, numbers page with the "Bot" column, inbox timeline with bot labels) follow the Glass UI. The editor has no horizontal overflow at 390 px (scrollWidth 390).

## Findings

1. **A text-field answer that looks like a date is stored rewritten, and the summary disagrees with the contact.**
   - Cause: `normaliseAnswer` in `packages/bot-engine/src/run.ts` runs on every `save.to === 'field'` answer, whatever the field's type. Only after that does it call `parseField`, which is `parseFieldValue` and accepts any text.
   - Breaks criterion 26 ("parsed with `parseFieldValue` for the field's type") and Must never row "The bot writes … a value of the wrong type". It also breaks Must never's "data … misstated" bar.
   - Probe: `/tmp/rv/probe/date.ts`, run with tsx against `packages/bot-engine/src`.
     - Input: a `question` saving to field `pedido`, where `parseField` behaves like a text field and returns the raw value. The answer is `12/05/2024`.
     - Output: `effects: [{type:'setField', key:'pedido', value:'2024-05-12'}]` and `answers: [{question:'Qual o código do seu pedido?', answer:'12/05/2024'}]`.
     - So the contact stores `2024-05-12` while the "Resumo do bot" says `12/05/2024`.
   - A select field whose option is written `DD/MM/AAAA` would refuse its own option for the same reason. I read this in the code but did not probe it.
2. **No warning for unreachable steps (criterion 4: "a step unreachable from start -> accepted (warning only, shown in the editor)").**
   - Observed in the running editor: a stubbed agent whose flow has a step `solto` that no step leads to. "Salvar" sent the flow and showed only "Salvo.". No card or line mentions the unreachable step.
   - `checkFlow` computes `unreachable`, but:
     - `PATCH /bot-agents/:id` returns only `{id}`;
     - `apps/web` has no "unreachable" text or check anywhere (grep).

## Notes

- Door 1's literal shape lists `bot_runs.step_id`, `vars` and `retries` columns. The migration stores them in one `state jsonb` instead. This is a deviation from the approved one-way door that "Settled mid-build: none" does not record.
- Door 4 says `bot_agent.update` records "`changes` keys only for `flow`". The code writes `detail: {name, fields: [...], active?}`, with no `changes` key.
- PO Q13 gave this reason for its change: "uma conversa resolvida às 18h ficaria sem bot a noite toda". The code applies both rules of criterion 40 (12 h after a run's end, 2 h after a human/phone message). So a conversation the bot handed off at 17h and an attendant resolved at 18h still gets no bot overnight. This matches criterion 40's wording but only part of the reply's reason. Worth confirming with the proxy.
- `idle` shows as "cliente sem resposta". That wording is not in criterion 31's list of motivos, which predates criterion 41.
- `endRunsWhere` selects active runs without a lock and then locks each conversation. A run that ended between the select and the lock (a concurrent inbound or take) would be ended again, with a second summary note and a second `bot_end`. This is a race I read in the code; I did not probe it.
- Criterion 19 retry while a user owns the conversation: bot messages still `pending` become `failed bot_cancelled`, even if `enqueueSend` already queued one before the crash. The gateway may still deliver it, so the status could misstate a message that was sent. This is a rare crash window.
- When a run reaches `max_messages` exactly while waiting on a menu or question, it ends `limit` only on the customer's next message, after an answer the bot ignores. This is allowed by "before sending more", but the customer gets silence.
- A keyword message ("quero falar com um atendente") that is the **first** message of a conversation starts the bot and gets the greeting. Criterion 24 only covers active runs, so this is a spec gap, not a deviation.
- Every inbound message is stamped `bot_turn_at`, even on numbers with no agent. Criterion 15 says "nothing SHALL be written besides the inbox's own rows". This is harmless, but it is a write.
- The `bot_linked_at` comparison uses WhatsApp's second-precision timestamp. A message sent in the same second as the link, but after it, counts as before the link and is not answered.
- In `bot.timeout`, the window and freshness are re-checked at firing as well as at scheduling. In practice this cannot refuse anything criterion 32 lets through, because a human message is already excluded.
- `setOwner` sets `bot_hold = false` on any change to owner `none` (release, resolve). This matches criterion 14.
- An attendant release of a bot-owned conversation ends the run `human`. The 12 h window then keeps the bot out.
- The inbox renders bot messages ("Bot" label), notes ("Nota interna · Bot") and `bot_start`/`bot_end` lines as React text. A `<b>` typed in a bot text showed literally (criterion 39 holds).
- The dev database already holds an active agent "Atendimento Padaria" linked to "Loja". It has no runs and no messages. I left it untouched.

## Fix pass

- Finding 1 fixed in `packages/bot-engine/src/run.ts`: the answer is first parsed as typed; the `DD/MM/AAAA` to `AAAA-MM-DD` conversion is tried only when the typed answer does not fit the field. Test "answers saved to a field (criterion 26)".
- Finding 2 fixed in `apps/web/lib/bots.ts` (`unreachableSteps`) and the editor: each unreachable step card shows "Nenhum passo leva a este. Ele fica salvo, mas o bot nunca chega aqui." Test "unreachable steps (criterion 4)".
- Notes: the `state jsonb` and audit detail shapes are recorded under "Settled mid-build" in plan.md; the behavioural notes are in the STATE.md backlog ("Bot phase 2").
