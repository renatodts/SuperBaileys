verified_sha: ffe63c9b8e03bde555787855f1bde09d1ab1eebe

# Review: 10-chat-voice-deals

**Verdict: passes.** No probe confirmed a problem. Every sentence of the request and of the six
quoted replies is met by what was built; the notes below are small.

## How it was checked

- Read the request, the plan and every reply in `## Answers` against the diff `9b6e391..HEAD`
  (nothing uncommitted).
- `pnpm e2e` (full build): 6/6 passed at 1280x800 and 390x844; afterwards
  `docker compose -p superbaileys-e2e ps -a` listed nothing and no `superbaileys-e2e` volume was left.
- `pnpm --filter @superbaileys/web test`: 68 passed. `pnpm --filter @superbaileys/api test -- sales`: 160 passed.
- A throwaway Playwright spec, put in `e2e/tests/zz-review.spec.ts` only for the run and then
  deleted, ran through `E2E_SKIP_BUILD=1 pnpm e2e zz-review` against the harness's own throwaway
  database (nothing in the dev database was changed). It took screenshots at both sizes (saved to
  `/tmp/review-shots/`) of: the composer idle, recording, with text; the deals dialog; the contact
  panel at the top and scrolled to the end; Vendas filtered by contact.

## Captures

None. The plan cites no design captures, and the only image (the user's screenshot of the bug)
shows the bug, not a design, so there is no capture table. What the running screen shows against
the screenshot's bug: at both sizes, with 12 fields scrolled to the end, "Contato" and its close
button keep their full height pinned at the top of the panel, and the last field, "Negócios",
"Novo negócio" and "Ver contato" show whole below it.

## Request and replies, sentence by sentence

| Clause                                                                                                                           | Built                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "ao enviar áudio ... botão de envio separado ... usasse o mesmo botão de envio"                                                  | one `.primary` button: a microphone when empty, "Enviar" while recording; the old second "Enviar" and the separate mic button are gone (screens: recording shows only "Cancelar" and the one "Enviar")    |
| "não dá pra ver os negócios ali no chat ... ou criar um novo negócio"                                                            | header "Negócios" button with the open count; the dialog lists deals and has "Novo negócio"                                                                                                               |
| "abrir em um modal e ter um botão pra ir ver todos os negócios"                                                                  | dialog plus "Ver todos no funil", new tab, `/sales?companyId=&contact=`                                                                                                                                   |
| "com muitos campos ... o contato buga lá em cima"                                                                                | `.contact-panel > *` no longer shrink; header sticky; e2e criterion 17 passes at both sizes                                                                                                               |
| "rode um E2E pra arrumar e validar o fix"                                                                                        | `pnpm e2e` exists and passes                                                                                                                                                                              |
| Q1 count in the header, list, stage change in place, new deal, funnel link; stages and form always of the conversation's company | `ChatDeals` gets `detail.company.id`; `/board?companyId=` and `NewDealDialog companyId` use it; e2e checks the other company's stage never appears                                                        |
| Q2 new tab, filtered by contact id, "Contato: <nome>" and "Limpar"                                                               | as asked; filter is `d.contact_id = $1::uuid`                                                                                                                                                             |
| Q3 panel section stays                                                                                                           | unchanged                                                                                                                                                                                                 |
| Q4 text or file → "Enviar"; recording needs an empty box; "Nota interna" → "Salvar nota", no audio                               | `composerAction` checks note first, so note mode never returns `record`/`send-voice`                                                                                                                      |
| Q5 Playwright exact version, `e2e/`, by hand, own compose project, out of CI, no wa-gateway                                      | as asked                                                                                                                                                                                                  |
| Q6 four Must never rows                                                                                                          | voice goes to the start conversation id (`start(id)` captured, `Chat` is keyed by conversation so a switch disposes); note never audio; harness starts only api and web; header never hides content (e2e) |

## Findings

None. The one probe run found nothing wrong:

- **Stage change refused by the api (Must never "shows as done when the api refused it")** -
  probe: in the deals dialog, `page.route('**/api/deals/*')` answered every `PATCH` with
  `409 {"error":"stage_conflict"}`, then the stage select was changed from "Novo" to the second
  stage. Returned: 1 PATCH sent; "Não foi possível mover o negócio." shown; the select's value
  before and after was the same stage id (`33f45d76-…`), showing "Novo". Correct, at both sizes.

## Notes

- Criterion 11 says each deal shows its status; open deals show no "Aberto" label (only won/lost get a chip), the stage select stands in for it.
- Criterion 6 says the attachment button and "Nota interna" are disabled while recording; they are hidden instead (the bar shows the timer and "Cancelar"), which also prevents their use.
- At 390 px with no open deals, the header button is a bare funnel icon (accessible name "Negócios"), which is easy to miss; meets criterion 15 as written.
- The dialog and the badge read only the first page of `/deals?contactId=` (50); a contact with more than 50 deals would show a partial list and could miscount open ones.
- `sendFile` reuses `clientId.current` left over from a text send that failed with a 5xx, so a voice note sent next carries that message's `clientMessageId` (behaviour from before this change, now reached from the primary button).
- After `finish(true)` the button still reads "Enviar" until the recorder's `onstop` fires; a second press there only releases early and still sends once (read, not probed).
- The scratch run removed `e2e/.results/` (gitignored Playwright output) after deleting the throwaway spec; `git status` is clean.
