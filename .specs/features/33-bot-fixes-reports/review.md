verified_sha: 6f2b0b9c0e1ea7c36a9a9c01a804d63e2ca46dbd
fix_pass_sha: 26e6d3b3f3014148afc98f5bb0d8c11e523fa3f5

# Review: 33-bot-fixes-reports

Scope: every commit after `95fff7e` up to `6f2b0b9` (nothing uncommitted). I read the request, the
Ingest note and each reply in the plan's `## Answers` against the code. I read `bot.ts`, `bot-agents.ts`,
`bot-reports.ts`, `bot-routes.ts`, the reports page and the editor field. I then probed the suspicions
listed below in throwaway databases (`createTestDatabase`) and in the e2e compose stack, all from
`/tmp/probe33`. No data of a running app was touched, and the repository was not changed except
for this file.

## Verdict

**Not ready: 2 findings.** The engine fixes S1 and S2 work as written. One quoted reply is still
broken on the `after_minutes` path. The reports screen can also show numbers under the wrong
grouping. Separately, the delivered e2e test fails on the phone project every time (see Notes). That
is not a product bug, but it turns CI red.

## Findings

1. **A customer who asked for a person gets the bot greeting and menu (Must never row 1; reply
   Q1: "A customer who asks for a person should get the same answer they would get inside a run,
   never silence").** On an agent in `after_minutes`, `botOnTimeout` reads only the newest customer
   message as the turn's input (`bot.ts`, `botOnTimeout`, `latest`). If the customer's first message
   asks for a person and a second message arrives before the timeout fires, the run starts the flow.
   The criterion 2 wording ("the newest customer message") allows this, but the Must never row and
   the Q1 reply do not.
   - Probe: copy of `packages/db/test/bot.test.ts` with an extra test, run from `/tmp/probe33` against
     a throwaway database. Agent `entry: after_minutes 5`. Customer sends "quero falar com um
     atendente", then "oi". Then `botOnTimeout` runs for the first message's timeout.
   - Returned: first message sends `[]` and schedules the timeout; second message sends `[]`. The
     timeout sends `["Olá, Bia!\n\nEscolha:\n1. Idade\n2. Falar com atendente\n3. Fim"]`. The run is
     active (`endReason: null`, `messagesSent: 1`) and the conversation is
     `{status: open, owner: bot, hold: false}`.
2. **"Agrupar por" and the company picker do nothing under a custom period, so the table shows
   numbers for a grouping (or company) the filters no longer name.** This breaks criterion 19 ("WHEN
   the admin picks ... 'Agrupar por' ... and the company ... THEN the page SHALL reload the report").
   In `reports.tsx` the reload effect is `if (preset !== 'custom') void load(...)`. Under
   "Personalizado" only "Aplicar" reloads.
   - Probe: a scratch Playwright spec run with `pnpm e2e --config /tmp/probe33/pw/pw.config.ts`
     against the e2e stack and its seed, at 1280x800 and 390x844. Steps: open Relatórios, pick
     Romantize, pick Período "Personalizado", then pick Agrupar por "Fluxo final".
   - Returned, on both sizes: no `/bot-reports` request after either pick (`reqs []`). The select
     reads `end`, but the table still shows the `by=start` numbers: `Triagem 7 3 2 1 1 0 0 43%`,
     `Vendas 1 0 0 1 0 0 0 0%`, `Total 8`. With `by=end` the e2e expects Triagem 6 and Vendas 50%.

## Captures

The plan says no capture binds, and `.specs/features/33-bot-fixes-reports/captures/` does not exist.
There are no capture inventories. I checked the screens against criteria 18-21 and 12 in the e2e
stack at 1280x800 and 390x844 (screenshots in `/tmp/probe33/shots`):

- Tabs, filters, period line ("Romantize: 15/12/2026 a 21/12/2026 (America/Sao_Paulo)"), columns
  and "% concluídas" all appear as criterion 18 asks. "Ver motivos" sits under the flow name, as the
  plan settled mid-build.
- At 390 px the table becomes one card per flow instead of the sideways scroll criterion 21 asks
  for. The plan header records this as "Settled mid-build". The PO proxy approved the plan before
  that line was added, and the plan shows no separate approval for it.
- The editor field "Voltar a atender depois de (horas)" shows 12 by default. A 0 shows "Informe de 1
  a 168 horas, em número inteiro." and keeps the field. A 6 saves: on both sizes the PATCH returned
  200 and `reentryHours` read back as 6.

## Notes

- **The e2e `tests/reports.spec.ts` fails on the phone project in 2 of 2 runs** (`Expected: 6,
  Received: 12`). The app is right. `getByText('Salvo.')` is a case-insensitive substring match and
  already matches "Simula o fluxo como está na tela. Nada é enviado nem salvo.", so the test reads
  the agent before the PATCH lands. The probe logged the same element after the 422. CI will be red
  until the locator is exact.
- Request, "decisão do Renato no spec" (12 h window): Renato did not decide it. The PO proxy did,
  under the standing authorization, and the plan says Renato must be told at delivery. That still
  needs doing.
- Request, WhatsApp Business auto-replies: the real-phone test was not run (sandbox). It is left
  to Renato as README step 7. The Backlog `ideia` item from approval condition 5 is not in the
  repository, so I could not check it.
- `.specs/STATE.md` line about bot phase 2 still lists the five 11-bot review notes as open.
- The Q4 reply's claim holds: with a 12 h window counted after `bot_since`, at most 2 runs start in
  a rolling 24 h, so the brake of 3 blocks nothing allowed today.
- `by=end`: each deleted final flow gets its own row, all named "Fluxo excluído". They share the
  React key `name:Fluxo excluído`, so "Ver motivos" opens all of them at once. Two deleted entry
  agents with the same stored name merge into one row.
- A user who manages no company gets "Carregando…" forever on Relatórios (`companyId` empty, `load`
  returns early with `loading` still true).
- While a report reloads over an existing one, the only loading signal is `aria-busy`. Nothing
  visible changes.
- The preset labels read "Últimos 7/30/90 dias"; criterion 19 names them "7 dias", "30 dias",
  "90 dias".
- `capTurn` still replaces `customer_asked`/`end` with `limit` when the turn's texts go past the
  limit, or when a group's hourly cap cuts them. This is as before the change.
- `endRun` now returns `false` for an already-ended run. Its callers that write afterwards (the
  phone-message path sets `botHold`) ignore the result, but they run under the conversation lock on
  a freshly read run, so the guard does not change them.
- `bot_turn_at` is no longer written on numbers without an agent. A retried job for such a
  message is re-evaluated, which is harmless: a later-linked agent's `botLinkedAt` makes the message
  not fresh.
- An invalid `companies.timezone` would make `todayIn` throw (500). The column defaults to
  America/Sao_Paulo, so this is only theoretical.
