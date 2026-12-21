verified_sha: c8cac1a430264d0528b81afa551adb3b695b07d3

# Review, part 2 (S5-S8, criteria 14-22)

Scope: `git diff origin/main...HEAD` (6d93e94, c8cac1a); no uncommitted changes. Judged against
the request (`/home/user/request.txt`), plan criteria 14-22, the `## Answers` (Q5 binds S8), the
`## Must never` rows, `experience.md` and the published prototype it cites
(J6aoeTC1roE2CgKzZmsTfU), and the two 390x844 captures in `evidence/`.

How it was checked: a throwaway Playwright spec (`e2e/tests/zz-review48.spec.ts`, deleted after
the run) through `E2E_SKIP_BUILD=1 pnpm e2e -g rev48`, 12/12 passed, at 1280x800 and 390x844 on the
seeded e2e stack (its own compose project, removed on exit). Screenshots in `/tmp/rev48`. No data
stubbed; no database copy needed. Logged in as `ana@` (screens), `mara@` (Team) and `sara@` (Admin).

## Verdict

Pass with findings. S5-S8 are built, and the Q5 answer holds on the phone header. Nothing in this
part touches money, stock, deal positions or the api. The findings are small screen issues:

- criterion 22: a click outside the menu does not give focus back to "Mais opções"
- the new card-title CSS also changes Team › Companies and Admin › Agencies, which the plan
  leaves out of scope (two `differs` rows per capture)
- the phone contact page puts "Campos" first, which goes against the approved prototype's order
  and pushes "Atendimento" off the first screen.

## Findings

1. **Criterion 22: a click outside "Mais opções" closes the menu but focus does not return to
   the button.** Probe: at 390x844, on `/?c=<secondConversationId>` and the other two seeded
   conversations, click "Mais opções", then `page.mouse.click(200, 600)` (message area). Result,
   every time: `menu visible false`, `focused is more false`, and `document.activeElement` is
   `<body>`. Cause: `packages/ui/src/menu.tsx`. The popover's `toggle` handler for light dismiss
   only calls `setOpen(false)`. It never refocuses the button. Only Esc (`close(true)`) does.
   Esc works: the e2e test and the probe both show focus back on the button.
2. **Team › Companies capture (`evidence/team-companies-phone-before.png`): the card title row
   differs.** See the table below. The new rule `.page .ui-card-head h2 { margin: 0 }`
   (`apps/web/app/settings.css`) applies to every `Card` on every page. The plan says Team and
   Admin "only get switches".
3. **Admin › Agencies capture (`evidence/admin-agencies-phone-before.png`): the card title row
   differs.** Same cause as finding 2.

### Capture: Team › Companies, 390x844 (`mara@`, `/team`)

| Thing drawn                                  | Capture                                                    | Running screen                                                                              | Result  |
| -------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------- |
| Top bar (hamburger, logo, "SuperBaileys", MA, exit) | as captured                                         | identical                                                                                   | same    |
| Page title "Equipe"                          | 26 px bold, y≈99                                           | identical                                                                                   | same    |
| Tabs Empresas / Pessoas / Convites / Marca / Auditoria | two rows, "Empresas" selected (white pill)        | identical                                                                                   | same    |
| Card "Empresas" title                        | below the button, own row, y≈293                           | same row as the button, top-aligned at y≈261, about 8 px above the button's centre          | differs |
| "Adicionar empresa" button                   | right, y≈269                                               | right, y≈269                                                                                 | same    |
| Card height / bottom edge                    | bottom y≈735                                               | bottom y≈705 (30 px shorter, from the title row)                                             | differs |
| Company card "Romantize" + "Principal" badge | label "Empresa", name, green badge with dot               | identical, 30 px higher                                                                      | same    |
| "Pessoas" / "1"                              | label and value                                            | identical                                                                                    | same    |
| "Renomear" / "Arquivar" buttons              | pill buttons, left                                         | identical                                                                                    | same    |
| Company card "Outra Empresa"                 | as above, no badge                                         | identical                                                                                    | same    |
| Spacing between company cards, row heights   | ~12 px gap                                                 | identical                                                                                    | same    |
| Fits in the window                           | everything visible, no horizontal scroll                   | everything visible, no horizontal scroll                                                     | same    |

### Capture: Admin › Agencies, 390x844 (`sara@`, `/admin`)

| Thing drawn                                                  | Capture                                  | Running screen                                                             | Result  |
| ------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------- | ------- |
| Top bar (SA avatar)                                          | as captured                              | identical                                                                  | same    |
| Page title "Administração da plataforma"                     | one line                                 | identical                                                                  | same    |
| Tabs Agências / Pessoas / IA / Auditoria                     | two rows, "Agências" selected            | identical                                                                  | same    |
| Card title "Agência E2E"                                     | under "Editar", own row, y≈293           | same row as "Editar", top-aligned at y≈261                                 | differs |
| "Editar" button                                              | right, y≈269                             | right, y≈269                                                               | same    |
| Facts Status ("Ativa" green badge), Domínio "—", Empresas "2 / sem limite" | first facts row            | identical                                                                  | same    |
| Facts Números "1 / sem limite", Usuários "2 / sem limite"    | second facts row                         | identical                                                                  | same    |
| Card bottom / "Adicionar agência" position                   | card ends y≈447, button y≈476            | card ends y≈417, button y≈446                                              | differs |
| "Adicionar agência" button style                             | outlined pill, left                      | identical                                                                  | same    |
| Fits in the window                                           | yes                                      | yes                                                                        | same    |

## Reply Q5 and criteria, as run

- Q5 / criterion 21, phone: Bia Cliente, owned by ana. The header shows "Resolver" as the
  primary action, then "Mais opções". The menu reads [Negócios, Contato, Transferir, Devolver,
  Marcar como lida (`menuitemcheckbox`)]. On desktop the same conversation shows [Negócios,
  Contato, Transferir, Devolver, Resolver] plus the switch, so nothing is missing and the order
  is kept. Group "Clientes VIP" (resolved): "Reabrir" is the primary action and the menu holds
  [Grupo]. Desktop shows [Grupo, Reabrir]. Matches.
- Criterion 14: card titles in DOM order are Campos, Atendimento, Etiquetas, Negócios, Conversas,
  Atividade. On desktop, Campos is on the left and the other three are stacked on the right,
  which matches. On a phone it is one column, but Campos comes first (see Notes).
- Criteria 15-17: a card per number with the badge in the title and the facts Empresa, Telefone,
  Bot, Última atividade. The line reads "Histórico: Concluída · 1 conversa" with "Detalhes".
  The Detalhes modal shows the counters and "Sincronizar histórico recente". After Esc, focus is
  on "Detalhes" at both sizes. "Novo número" opens a modal with Empresa and Apelido, and there is
  no add form above the list.
- Criteria 18, 19: "Novo campo" and "Nova etiqueta" open modals, and the inline forms are gone.
  "Criar campo" sits in the modal footer (`form="field-create"`, outside the `<form>`). The
  must-never row "a typed word is not lost on save" still holds: `ChipsInput` listens for the
  click in the capture phase on `document`, and the existing e2e "Criar campo with an option still
  in the box" passes through the dialog.
- Criterion 20: on a phone the search box and "Filtros" share one row. The panel holds Empresa,
  the status buttons and "Meus negócios". At 1280 the filter row is unchanged.

## Notes

- Phone contact page order is Campos (12 fields, one per line) → Atendimento → Etiquetas →
  Negócios. The approved phone prototype has Atendimento → Etiquetas → Campos → Negócios, and the
  switches end up far below the first screen. Criterion 14 does not fix the phone order.
- Phone conversation header: the actions sit on a second row under the name. The prototype and
  the plan's "fits the conversation header ... on one row" show back, name, primary action and ⋯
  on one row. Criterion 21 itself does not require one row.
- `experience.md` says "the limit shows only when it blocks the button (disabled reason)". The
  "usa até 20" limit was removed and nothing replaced it: "Sincronizar histórico recente" is never
  disabled and never gives a reason (`apps/web/app/numbers/numbers.tsx`, `adminPerHour` is unused
  in the web app).
- The Detalhes modal's visible title is "Sincronização do histórico: Loja". Its accessible name
  is "Sincronização do histórico" as criterion 16 asks.
- The Numbers card line reads "Histórico: Concluída" with a capital letter mid-sentence. The
  prototype has lower case.
- The Numbers desktop prototype shows two cards per row with the company under the name. The
  build has one card per row with the company in the facts (criterion 15 wording); both are
  acceptable.
- On a phone the primary "Resolver" button loses the tick icon it has on desktop.
- `usePhone()` returns false on the first render, so on a phone the desktop header (and a second
  `ChatDeals` with its own fetch) mounts once before it switches.
- `Menu`: when the first item is disabled (for example while `busy`), opening focuses nothing,
  because `focus()` on a disabled button is a no-op.
- "Marcar como lida" in the menu closes the menu when toggled. Acceptable, but the switch state
  can only be seen by opening the menu again.
- The phone deals count now lives only in the menu item's name ("Negócios: n abertos"). There
  is no badge in the header.
- ui-guidelines item 10 mentions "a company" among the items created in a dialog. Team already
  does this (45-default-org), so the item is consistent.
- The throwaway spec was deleted; `git status` was clean apart from this file.
