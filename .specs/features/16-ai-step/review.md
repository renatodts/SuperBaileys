verified_sha: cca4a7df541379a840debab25fe89f41785c4b86
fix_pass_sha: 805f259c521ea5d8eda50426e692bd590b31af61

# Review: 16-ai-step ("Chat com IA" step, routes, bridges)

**Verdict: not ready.** Five problems are confirmed by probes. Most of the feature does what the request asks: an AI step answers turn by turn, routes act as tools, "Atendente" is always offered, bridges carry variables to another flow, there are limits, and "Testar" calls the real model. The bugs:

- Retried inbound jobs make the AI speak with no new customer message. This breaks two `## Must never` rows ("two AI replies for one customer turn" and "an offline-batch message gets an AI reply") and criteria 5, 13 and 38.
- The flow "Testar" ignores "Máximo de respostas da IA" and "Sem decisão".
- After a route is removed, the editor saves the next route with the removed route's fields.

How it was checked:

- The plan, the request and each reply in `## Answers` were read sentence by sentence against the diff `563dad2..cca4a7d`. The worktree had no uncommitted changes.
- The db, worker and engine tests of the feature pass: db `bot-ai.test.ts` 25/25 and worker `bot-ai.test.ts` 5/5.
- Probes live in `/tmp/review14`, outside the repository:
  - `probe.test.ts` is vitest against a throwaway test database on the dev postgres, the same way the db suite creates and drops its own.
  - `ui.cjs`, `ui2.cjs` and `ui3.cjs` are Playwright scripts against a throwaway compose project, `review14scratch`. It ran the built api and web on ports 4711/4712, was seeded with `e2e/seed.ts`, used a fake OpenAI-compatible provider on 127.0.0.1, and was removed with `down -v`.
- The inbox labels were checked by inserting rows into that throwaway database only.

## Findings

1. **A retried inbound job makes the AI reply a second time to the same customer turn.**
   - Breaks the `## Must never` row "Two AI replies for one customer turn" and criterion 13 ("so the customer is answered once").
   - Cause: `requeueAi` in `packages/db/src/bot.ts` re-queues `bot-ai` for the run's _current_ `turn` whenever the retried message is the latest customer message and the run's step is an `ai` step. It does not check that the run is still waiting on the AI. After the AI has replied, `turn` has moved on, so the job id `bot-ai-<runId>-<turn+1>` is new and the turn passes every check.
   - `wa-inbound` retries 8 times with 2 s doubling, on any error after the bot transaction (`enqueueSend`, `enqueueBotJob`, `enqueueBotAi`, realtime).
   - Probe P1 (`probe.test.ts`):
     - Input: customer "oi" → `applyAiTurn` reply "Olá, como posso ajudar?" (run turn now 2) → `botOnInbound` again with the same event.
     - Returned: `schedule.ai {turn: 2, delayMs: 4000}`.
     - `prepareAiTurn` then returned `call` with messages `[user "oi", assistant "Olá, como posso ajudar?", user "(O cliente ainda não respondeu. …)"]`.
     - `applyAiTurn` then sent `['SEGUNDA RESPOSTA']`.
2. **An offline-batch message gets an AI reply when its inbound job is retried.**
   - Breaks the `## Must never` row "An offline-batch message … gets an AI reply" and criterion 38.
   - Same cause: `requeueAi` does not apply the freshness rule (offline / older than 10 min) that the first attempt applied.
   - Probe P2:
     - Input: run after one AI reply → customer "mensagem do lote offline" with `offline: true`.
     - First attempt: `schedule.ai null`, which is correct.
     - Retry of the same event: `schedule.ai {turn: 2}`.
     - `prepareAiTurn` → `call`; `applyAiTurn` sent `['RESPOSTA AO LOTE OFFLINE']`.
3. **An `ai` step with an opening: a retried inbound job makes the AI speak before the customer answers the opening.**
   - Breaks criterion 5 ("send the opening … and wait for the customer").
   - Same cause.
   - Probe P3:
     - Input: flow whose start `ai` step has `opening: 'Oi! Em que posso ajudar?'`; customer "oi" → sends the opening, `schedule.ai null` (correct). The opening is marked `sent`, then the same event is retried.
     - Returned: `schedule.ai {turn: 1}`.
     - `prepareAiTurn` → `call` with `[assistant "Oi! Em que posso ajudar?", user "(O cliente ainda não respondeu. …)"]`.
4. **"Testar" ignores the step's "Máximo de respostas da IA" and never follows "Sem decisão".**
   - Breaks criterion 33 ("stop … exactly as the real run does") and, inside the tester, criterion 9.
   - Each further customer line is another paid model call.
   - Cause: `prepareSimAi`, `simulate-ai` and `simulateAiChoice` never compare `state.run.ai.turns` with `maxTurns`. Only the worker's `prepareAiTurn` does.
   - Probe (`ui.cjs`, browser 1280x800):
     - Input: flow `ia` (ai, `maxTurns: 1`, `noDecision: 'fim'`) → `fim` (end "fim sem decisao"). "Começar teste", then the customer lines "oi", "quero", "e agora".
     - Tester lines: `["Resposta 1","oi","Resposta 2","quero","Resposta 3","e agora","Resposta 4"]`.
     - The fake provider received 4 calls.
     - The real run would follow `fim` at the first customer line, with no call.
5. **The flow editor: after "Remover" on a route, the route that moves up shows and saves the removed route's fields.**
   - Breaks criterion 36 ("add, edit and remove a route").
   - The saved flow silently changes which variables a route collects.
   - Cause: in `apps/web/app/bots/[id]/ai-step.tsx`, "Campos que a rota pede" is uncontrolled (`defaultValue`, key `${id}-r${i}`), so after a removal the DOM input keeps the old index's text and `onBlur` writes it back.
   - Probe (`ui.cjs`):
     - Input: routes `primeira` (fields `campo_a`) and `segunda` (fields `campo_b`). Click "Remover" on Rota 1, focus then blur "Campos que a rota pede", then "Salvar".
     - On screen, Rota 1 showed name `segunda` with fields `campo_a`.
     - Saved: `[{"name":"segunda","next":"ponte","when":"b","fields":[{"name":"campo_a"}]}]`.

There are no `differs` rows. `.specs/features/16-ai-step/captures/` does not exist: the plan cites no capture files, so there was no capture to inventory. The screens were instead checked against the criteria texts at both sizes (below).

### Screens checked (no captures; against criteria 1, 2, 26, 31, 36, 40), 1280x800 and 390x844

| Thing                                                                                                                                                                                                                                                                | 1280x800                                              | 390x844                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------- |
| Type list offers "Chat com IA" and "Ir para outro bot"                                                                                                                                                                                                               | same                                                  | same                               |
| Fields: "Agente de IA" (agent names), "Objetivo desta etapa", "Mensagem de abertura (opcional)", "Rotas" with "Nome" / "Quando usar" / "Campos que a rota pede" / "Vai para", "Máximo de respostas da IA" (20), "Sem decisão vai para" ("Transferir para atendente") | same                                                  | same, one column                   |
| Fixed line "Atendente: sempre disponível, transfere para um atendente"                                                                                                                                                                                               | same                                                  | same                               |
| "Adicionar rota" and "Remover"                                                                                                                                                                                                                                       | present                                               | present (removal bug: Finding 5)   |
| No agent: "Nenhum agente de IA nesta empresa. Crie um em Agentes de IA." with link `/bots/ai`                                                                                                                                                                        | same                                                  | same (prefixed by "Agente de IA:") |
| Warning "O limite de mensagens do bot (5) é menor que o máximo de respostas desta etapa."                                                                                                                                                                            | same                                                  | same                               |
| Bridge: flow select of other flows; "A conversa continua no fluxo Suporte RV, com as variáveis."                                                                                                                                                                     | same                                                  | same                               |
| Horizontal overflow                                                                                                                                                                                                                                                  | 0 px                                                  | 0 px                               |
| `DELETE /ai-agents/:id` of an agent in use                                                                                                                                                                                                                           | 409 `{"error":"agent_in_use","flows":1}`              | -                                  |
| Inbox: "Bot · Vendedor RV" label, "Bot Loja RV: IA Vendedor RV escolheu a rota pedido_fechado", "Bot Loja RV: passou para o fluxo Suporte RV" (rows inserted in the throwaway db)                                                                                    | same                                                  | -                                  |
| "Testar": "IA escolheu a rota …", replies, "aguardando" between turns                                                                                                                                                                                                | covered by e2e `ai-step.spec.ts`; maxTurns: Finding 4 | -                                  |

## Notes

- Criterion 5: when an `ai` step without an opening is reached in a turn that a customer message started (a menu answer, or the first message), the AI turn is queued after 4 s (`delayMs: input.inputId ? 4000 : 0`), not "at once".
- Criterion 24: only `reply` texts carry `aiAgentName`, so the text the model sends together with a route call is labelled "Bot", not "Bot · <agente>" (code read, not probed).
- Must never "budget checked before every call": `prepareAiTurn` checks the budget once per turn; the retry and empty-answer calls of the same turn are not re-checked.
- Criterion 20a: the 60-call cap is checked once per turn, so a run can reach 62 calls.
- Criterion 40: when `messages_sent` already equals `max_messages`, the next AI turn still calls the model, then drops the reply and ends as `limit` (one paid call wasted).
- Criterion 10: the context takes every `out` row, including messages that failed to send (`bot_cancelled`) or were deleted, which the customer never saw.
- `applyAiTurn` on a non-1:1 conversation returns without ending the run. No reply is sent (criterion 39 holds); `prepareAiTurn` ends it as `agent_off` on the next turn.
- The editor's "Vai para" and "Sem decisão vai para" leave out the step itself, though the engine accepts a route back to the same `ai` step.
- The tester caps AI turns in a row at 5 only in the browser loop; `simulate-ai` itself does not enforce the chain limit.
- The `bot_route` event for "Sem decisão" reads "… ficou sem decisão" (not in the spec, harmless).
- A pre-existing `next-server` process (pid 17444, not on the review ports) was left running; it was not started by this review.
