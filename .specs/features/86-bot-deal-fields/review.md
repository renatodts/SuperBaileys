verified_sha: 667c3263bbf80e3cbe8d2f8636bef14b41672f25
fix_pass_sha: 18909ed03225dc02795d1dd31ecd963ba060a5cb

# Review: bots and AI fill the owner, the close date and the deal fields

**Verdict: changes needed.** The four items of the request are built and work on the paths read, and the deal page is untouched. Three
problems were confirmed by a probe: one breaks the reply to Q6, one loses a write that criterion 13 keeps, one leaves part of criterion 12 undone.

How it was checked: the whole diff after 011c0d1 read against the request, the plan's criteria, `## Must never` and `## Answers`, and AD-072,
AD-073, AD-082 and AD-105 (now AD-106); four throwaway tests on the real Postgres, in a copy of the repository outside it. The screens were judged by
their code only, never opened. The project's own suites and `pnpm e2e` were not run.

## Findings

### 1. The owner's name reaches an AI agent that did not pick the owner (medium)

Reply Q6: "names of people go to the AI only where the owner is left to it, picked, or in the builder". Must never: the run's actions "name
fields, never their values". `filledText` (`packages/db/src/bot-deal-data.ts`) writes the owner's name and the date into the run's action line, and
`dealActionText` gives that line to every later AI turn of the run, in the system prompt and in `ler_contato`.

- Probe: a flow with a Deal block (owner = the fixed person Rui Sá, close date in 7 days, nothing left to the AI), then a "Chat com IA" whose agent
  has `ler_contato` and `criar_negocio` and no deal data picked. `prepareAiTurn`, then `ler_contato`.
- Returned: both the prompt and `ler_contato` hold `- Negócio criado: Pedido de Bia (funil Funil de vendas, etapa Novo). Dados: responsável Rui Sá, previsão 2026-12-29`.
- Expected: the line says at most that the owner and the date were filled.

### 2. A waiting write of data alone is lost when a person moves the deal to another funnel (medium)

Criterion 13 drops the write only when a person changed one of _these data_, and the code itself says "data alone do not care where the deal is
by now". But `moveDeal` (`packages/db/src/ai-crm.ts`) looks for the deal's present stage inside the funnel kept from the dry run
(`w.pipelineId`), does not find it and answers an error. By the code, a funnel deleted after the move ends the same way (`noFunnel`).
It needs "Simulate attendant" and two funnels. The internal note tells the team that `mover_negocio` was not applied, but the customer was already answered.

- Probe: two funnels; `mover_negocio {campo_cep: 'novo'}` deferred by `dryRunCrmTool`; a person moves the deal to a stage of the other funnel; `commitCrmCall`.
- Returned: `ok: false`, `erro: etapa não existe no funil Funil de vendas. Etapas: Novo, Qualificação, Proposta, Negociação`; the deal's fields stay `{}`.
- Control: the same with a move inside one funnel returns `ok: true` and stores `{"cep":"novo"}`.

### 3. A web search is not refused for the picked owner or close date (low)

Criterion 12: `ler_contato` shows the picked data, and "the web search SHALL refuse a query with one of these values". `dealPrivacy` drops the
picks that begin with `$`, so only deal fields are guarded.

- Probe: agent with owner, close date and CEP picked; a deal with owner Rui Sampaio, date 2026-12-31 and CEP 01310-100; the list `prepareAiTurn` builds, given to `leaksContact`.
- Returned: the list is `["01310-100"]`. "quem é Rui Sampaio" and "eventos em 2026-12-31" pass; "frete 01310-100" is refused.

## Notes

None of these was probed.

- `packages/bot-engine/src/deal-data.ts`: the owner's list for the model is cut at 100 names with nothing said; in a larger company the others are never offered.
- `packages/db/src/ai-crm.ts` `misfit`: when the lock of deal fields is not had in a second, the AI is told the value is invalid, though it is fine.
- `packages/db/src/ai-crm.ts` `fillDeal`: if the deal already had the owner the AI named and a person removed them before the commit, the commit puts them back.
- `packages/bot-engine/src/builder.ts` `tidyStep`: a bare `closeOn: 7` or `owner: "P1"` from the model becomes a text, so it is accepted and left out only when the deal is created.
- `packages/bot-engine/src/builder.ts` `problemForModel`: `invalid_deal_step` does not mention the days limit or a repeated field, so the model is not told what to correct.
- `apps/web/app/bots/ai/[id]/tools.tsx`: the line under "Deal data" still says the AI does not read deal values, while a picked money field is read.
- `apps/api/src/ai-tools-exec.ts`, `apps/web/lib/server-text.ts`: the agent's test chat names a deal field by its key, not its label.
- `apps/web/app/bots/[id]/deal-step.tsx`: clearing "Days from today" turns it into 0, which saves as today.
- `apps/worker/src/main.ts`: the shutdown waits for the Redis `del` before closing the rest; with Redis down it may hold the clean stop.
- `packages/shared/src/flow-reads.ts`: one key for all workers; if a deploy ever runs old and new workers together, the new one's announcement also speaks for the old.
