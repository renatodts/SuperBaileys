# Chat voice and deals: one send button records a voice note, the contact's deals sit in the conversation header, and the contact panel keeps its header with many fields

**Approved**: 2026-12-20 - product-owner proxy: "APROVO, com quatro condições:" (1) the four new Must never rows enter, each with a criterion and a test - vitest for `composerAction` and the recorder for (a) and (b), a harness setup check for (c), an e2e assertion for (d) that with the panel scrolled to the end the last field's rectangle is inside the panel and below the header at 1280x800 and 390x844 (criteria 1, 9b, 16b, 17); (2) the deals dialog and "Novo negócio" use the conversation's `companyId`, with a test that an attendant of two companies sees only the conversation company's stages (criterion 11a); (3) the e2e voice test confirms through the api exactly one `POST /conversations/:id/media` for the open conversation after "Enviar" and none after "Cancelar" (criterion 18); (4) `pnpm e2e` ends leaving no `superbaileys-e2e` compose project or volumes, even when a test fails, proven by `docker compose -p superbaileys-e2e ps -a` empty after a failing run (criterion 16c) - Approved by proxy under Renato's standing authorization of 2026-12-20
**Settled mid-build:** none
**Review:** sent at 4d90244
**Fix pass:** done - no changes needed (review: 0 findings; notes not fixed are listed in review.md and in the backlog: open deals show no "Aberto" chip, attach and "Nota interna" are hidden rather than disabled while recording, the dialog and badge read the first 50 deals only, a pre-existing `clientMessageId` reuse after a failed 5xx text send)
**Break the plan:** round 1 - critical: 0 - high: 4 - H1 the harness shared the developer's Redis, S3 and the cluster-wide app-role password: it now runs its own compose project and an explicit environment (Must never row, criteria 16, 16a, door 1); H2 "Ver todos no funil" searched by name for a contact without phone and could show other customers' deals: the board gains a `contact` id filter (criteria 13, 13a, Surface); H3 links in the dialog navigated away and lost the typed draft: they open a new tab (Must never row, criteria 11, 13); H4 a double press opened two microphones and one stayed live: a `starting` state blocks the second press and a late stream is stopped (criterion 3a)

## Problem

An attendant in a conversation sees two send buttons. The composer has a microphone button next
to the attachment clip, and pressing it replaces the microphone with "Gravando 0:07 · Cancelar ·
Enviar": a second, separate "Enviar" sits beside the composer's own "Enviar", which stays on
screen, disabled, because the text box is empty. People reach for the big primary button they
use for text, it does nothing, and the voice note waits. Renato, 2026-12-20: "na hora de enviar
áudio, ele tem um botão de envio separado. O ideal seria que usasse o mesmo botão de envio na UI."

The contact's deals are also out of sight while chatting. They exist (09-sales put them in the
conversation's side panel), but only under "Contato", below tags and every custom field, so an
attendant talking to a customer does not see that a deal is open, in which stage, or for how
much, and creating a deal means opening the panel and scrolling to its end. Renato, 2026-12-20:
"não dá pra ver os negócios ali no chat com o cliente, ou criar um novo negócio. projete algo
melhor. quem sabe abrir em um modal e ter um botão pra ir ver todos os negócios, oq for melhor de
UX." Evidence: `apps/web/app/inbox.tsx` at `d397a36` (the `VoiceRecorder` component draws its
own "Enviar"; the header has only "Contato" and the conversation actions);
`apps/web/app/contacts/panel.tsx` (deals are the panel's last section).

Third, with many custom fields the contact panel beside the conversation breaks at the top: the
panel is a flex column that scrolls, its children shrink to fit, and the "Contato" title with
its close button is squeezed into a sliver that the scrolled content overlaps. Renato,
2026-12-20, with a screenshot of the panel (title cut in half behind the scrollbar, eight
fields below): "E com muitos campos personalizados, ali na sidebar do chat, o contato buga lá em
cima, tá vendo? rode um E2E pra arrumar e validar o fix". The repository has no browser
end-to-end test today; every screen was checked by hand.

When this ships, the composer has one primary button. With nothing typed and nothing attached it
is a microphone; pressing it starts recording, and while recording the same button reads
"Enviar" and sends the voice note, with "Cancelar" beside the timer. As soon as there is text or
a file it is the usual "Enviar". The conversation header shows "Negócios" with the number of the
contact's open deals; it opens a dialog listing the contact's deals (stage, value, owner, status),
where an open deal's stage can be changed in place, a new deal can be created already linked to
the contact and this conversation, and "Ver todos no funil" opens Vendas, in a new tab, filtered
to exactly this contact.
The contact panel keeps its title and close button fixed at the top however many fields it has,
and `pnpm e2e` runs browser tests of these screens against a seeded throwaway database.

## Must never

| Must never                                                                                           | Mechanism                                                                                                                                                                                                                                                                                       | Criterion    |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| A voice note goes out that the attendant did not mean to send (a cancelled recording, a double send) | `composerAction` maps state to one action; "Cancelar" discards the chunks; the recorder sends only from the stop the primary button asked for; the button is disabled while busy                                                                                                                | 3, 4, 5      |
| Text typed in the composer is lost or sent as part of a voice note                                   | `composerAction` returns `record` only when the text is blank and no file is attached; the text box is read-only while recording; every link in the deals dialog opens a new tab, so the chat and its draft stay                                                                                | 1, 6, 11, 13 |
| The microphone stays open with nothing on screen to stop it (a double press, a closed conversation)  | the recorder has a `starting` state that `composerAction` treats as busy, so a second press does nothing; a stream that resolves after the recorder was cancelled or unmounted is stopped at once                                                                                               | 3a, 9        |
| A voice note goes to a conversation other than the one where recording started                       | the send uses the conversation id captured when recording started, and switching conversation cancels the recording                                                                                                                                                                             | 9, 9b        |
| An internal note goes to WhatsApp, even as audio                                                     | with "Nota interna" on, `composerAction` never returns `record` or `send-voice`                                                                                                                                                                                                                 | 1            |
| The e2e run talks to the real WhatsApp                                                               | the harness never starts `wa-gateway`; seeded numbers are fictitious with no session; setup fails if a gateway process is configured                                                                                                                                                            | 16b          |
| The fixed panel header hides content                                                                 | the header is a non-shrinking row above a scrolling body; with the body scrolled to the end, the last field and "Negócios" are fully visible below it                                                                                                                                           | 17           |
| The funnel link shows another customer's deals as this contact's                                     | the board filters by the contact's id (`contact` filter in `filterSql`), never by its name or phone                                                                                                                                                                                             | 13, 13a      |
| A user sees deals of a contact or company they cannot see                                            | the dialog reads only `/deals?contactId=` and `/board?companyId=`, which already answer 404 for an invisible id (AD-018, 09-sales criteria 5, 33)                                                                                                                                               | 12           |
| The e2e run touches the developer's or production data, queues, files or database role password      | the harness starts its own Postgres, Redis and S3 in a separate docker compose project (`superbaileys-e2e`, random host ports, removed with its volumes at the end), runs the api and web with an explicit environment that never reads `.env`, and refuses to start when `NODE_ENV=production` | 16, 16a      |
| A stage change made in the dialog shows as done when the api refused it                              | the dialog keeps the previous stage on any error and shows "Não foi possível mover o negócio."                                                                                                                                                                                                  | 11           |

## External behavior

None - no third party is touched; the browser's MediaRecorder is used exactly as 04-inbox-media
already uses it.

## Shape

This reuses the 04-inbox-media voice upload (`sendFile(blob, 'voice')`), 09-sales'
`NewDealDialog`, `DealSummary`, `GET /deals?contactId=`, `GET /board` and `PATCH /deals/:id`, and
the board's filters. The rules that change an outcome (which action the primary button takes, how
many deals the badge counts, the funnel link) are pure functions in `apps/web/lib/composer.ts`
(new) and `apps/web/lib/sales.ts` (exists), covered by the web vitest suite; the board's contact
filter is in `packages/db/src/deals.ts` `filterSql` (exists), covered by the api tests.

1. attendant presses the primary button -> `Chat` composer (exists) asks `composerAction` (new) what it means: `send`, `note`, `record` or `send-voice`
2. `record` -> `VoiceSession` (new, `apps/web/lib/voice.ts`, replaces the `VoiceRecorder` component and its buttons) starts `MediaRecorder`; `send-voice` stops it and hands the blob to `sendFile(blob, 'voice')` (exists) -> `POST /conversations/:id/media` (exists)
3. `Chat` header (exists) -> `ChatDeals` (new) loads `GET /deals?contactId=` (exists), shows the open count from `openDealCount` (new, lib)
4. the dialog (new, uses `Modal`) lists the deals, `PATCH /deals/:id {stageId}` (exists) for a stage change with stages from `GET /board?companyId=` (exists); "Novo negócio" -> `NewDealDialog` (exists) -> `POST /deals` (exists)
5. "Ver todos no funil" -> `/sales?companyId=&contact=` (exists, page now reads the two parameters) via `funnelHref` (new, lib) -> `GET /board?companyId=&contact=` and `GET /deals?stageId=&contact=` (exist, gain the optional `contact` filter)
6. `pnpm e2e` -> `e2e` package (door 1) global setup starts its own compose project, migrates a database there, seeds an agency, company, user, number, contact with fields and a conversation, starts the api and web against it, and Playwright drives Chromium; teardown stops them and removes the compose project with its volumes

```mermaid
flowchart LR
    C["Chat composer (exists)"] -->|"1. composerAction (new)"| R{action}
    R -->|send / note| M["POST /conversations/:id/messages (exists)"]
    R -->|"2. record / send-voice"| V["VoiceSession (new)"] --> F["sendFile(blob, 'voice') (exists)"] --> FM["POST /conversations/:id/media (exists)"]
    H["Chat header (exists)"] -->|3| D["ChatDeals (new)"]
    D --> L["GET /deals?contactId= (exists)"]
    D -->|4| P["PATCH /deals/:id {stageId} (exists)"]
    D -->|4| B["GET /board?companyId= (exists)"]
    D -->|4| N["NewDealDialog (exists)"]
    D -->|"5. funnelHref (new)"| S["/sales?companyId=&contact= (exists)"]
    S --> BF["GET /board?companyId=&contact= (exists)"]
    S --> DF["GET /deals?stageId=&contact= (exists)"]
    E["e2e package (door 1)"] -->|6| T["compose project superbaileys-e2e (door 1)"]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| stored data | nothing to migrate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| readers     | the conversation header (new button), the Vendas page (reads `companyId` and `q` from the address)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| shared code | the `VoiceRecorder` component (with its own "Gravar áudio", "Cancelar" and "Enviar" buttons) is replaced by `VoiceSession`, driven by the composer's primary button - callers (`grep -rn "VoiceRecorder" apps/web`): `apps/web/app/inbox.tsx` only (criteria 1-7); `SalesBoard` gains optional initial `companyId` and `contact` - callers: `apps/web/app/sales/page.tsx` only (criterion 13); `filterSql` / `DealFilters` gain `contact` - callers: `getBoard`, `listDeals` (`packages/db/src/deals.ts`), routes `/board` and `/deals` in `apps/api/src/sales-routes.ts` (criterion 13a); `ContactPanel` keeps its "Negócios" section unchanged (criterion 14); `.chat header` and `.chat .actions button` rules in `apps/web/app/inbox.css` are scoped to `.chat > header` (AD-031): they matched the contact panel's own header (squeezed to `max-height: 35%` with padding, the reported bug) and the deals dialog rendered inside the chat - readers: the conversation header (unchanged look), `ContactPanel`, the deals dialog (criteria 11, 17) |

Data: none - read and written only through existing routes.

```mermaid
stateDiagram-v2
    [*] --> Record : nothing typed, nothing attached
    Record --> Send : text typed or file attached
    Send --> Record : text cleared and file removed
    Record --> Recording : primary button (microphone allowed)
    Recording --> Record : Cancelar (nothing sent)
    Recording --> Uploading : primary button "Enviar"
    Uploading --> Record : sent, or error shown
    Send --> Note : Nota interna on
    Record --> Note : Nota interna on
    Note --> Record : Nota interna off
```

## Surface

| Route                               | In                                                         | Out                                        | Status                                                                         | Who                               |
| ----------------------------------- | ---------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------- |
| `GET /board`, `GET /deals?stageId=` | new optional `contact` (uuid) beside `status`, `mine`, `q` | unchanged shape, only that contact's deals | `200`; `400` for a non-uuid; `404` as before for an invisible company or stage | members of the company, as before |

The Vendas page reads two optional address parameters, `companyId` (ignored unless it is one of
the user's companies) and `contact` (a contact id; the page shows "Contato: <name>" with a button
to clear it).

## Landing

| One-way door                                                          | Literal shape                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Alternative rejected                                                                                                                                                 |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Browser e2e tests as a workspace package with a new dev dependency | `e2e/` package `@superbaileys/e2e`, devDependency `@playwright/test` pinned exactly; `pnpm e2e` at the root; specs `e2e/tests/*.spec.ts`; `e2e/compose.e2e.yml` (project `superbaileys-e2e`, no fixed host ports, removed with `down -v`); global setup migrates and seeds through `@superbaileys/db` functions, starts the built `apps/api` and `apps/web` (`next start`) on free ports with an explicit environment; not part of `pnpm test` or CI in this feature | a hand-run script per feature: nothing a later feature can rerun; Playwright inside `apps/web` vitest: needs the api and a database, which only the harness provides |

- Nothing else in this change is hard to reverse

## Criteria

### S1: one send button records and sends a voice note (P1)

The composer's primary button is the microphone, the recorder and the send of the voice note.

**Acceptance Criteria**

1. The composer SHALL show one primary button whose action `composerAction` decides: `note`
   ("Salvar nota") WHILE "Nota interna" is on; `send-voice` ("Enviar") WHILE recording; `send`
   ("Enviar") WHEN the text is not blank or a file is attached; `record` (microphone icon, label
   "Gravar áudio") otherwise
   - blank text " " and no file → `record`; "oi" → `send`; file and no text → `send`; note on
     and recording false → `note` even with no text; recording true → `send-voice`
2. The composer SHALL NOT show a separate microphone button or a second "Enviar"; the attachment
   button and "Nota interna" stay where they are
3. WHEN the attendant presses the primary button in `record` THEN the system SHALL ask for the
   microphone and, once allowed, show "Gravando m:ss" with a red dot and a "Cancelar" button in the
   bar, and the primary button SHALL read "Enviar"
   Starting takes a moment while the browser opens the microphone.

3a. WHILE the microphone is being opened, the primary button SHALL be disabled, so a double press opens one microphone only; IF the recording was cancelled or the conversation closed before the microphone opened THEN the system SHALL stop that stream at once
4. WHEN the attendant presses "Enviar" while recording THEN the system SHALL stop the recording
and send it as a voice note to this conversation, exactly once, and the button SHALL return to
the microphone
5. WHEN the attendant presses "Cancelar" while recording THEN the system SHALL stop the
microphone and send nothing
6. WHILE recording, the text box, the attachment button and "Nota interna" SHALL be disabled
7. IF the microphone is refused or the browser cannot record THEN the system SHALL show
"Microfone indisponível" and stay in `record`
8. The primary button SHALL be disabled WHILE an upload or a send is running, and WHILE the
attendant may not reply (another person owns the conversation) unless "Nota interna" is on

- may not reply, note off → disabled; may not reply, note on with text → enabled

9. WHEN the conversation is closed or another one opened while recording THEN it SHALL stop
   the microphone and send nothing

A voice note belongs to the conversation where it was recorded.

9b. WHEN a recording is sent THEN the upload SHALL go to the conversation id captured when the recording started

### S2: the contact's deals in the conversation (P1)

The header shows the contact's open deals; a dialog lists, moves and creates them.

**Acceptance Criteria**

10. The conversation header SHALL show a "Negócios" button with the number of the contact's open
    deals (`openDealCount` counts `status = open` in the contact's deal list), and no number
    when there are none; it SHALL refresh when a `deal` realtime event for this contact arrives
    - deals open, open, won → "Negócios 2"; only lost → "Negócios"
11. WHEN the attendant presses "Negócios" THEN the system SHALL open a dialog titled "Negócios de
    <contact name or phone>" listing every deal of the contact, open first then newest change,
    each with title, stage, value, owner and status, the title linking to the deal page in a new tab; an open
    deal SHALL have a stage select that moves it (`PATCH /deals/:id`); IF the api refuses THEN the
    select SHALL go back to the previous stage and the dialog SHALL show "Não foi possível mover o
    negócio."
    The dialog works only in the conversation's company.

11a. The dialog's stage select and "Novo negócio" SHALL use the funnel of the conversation's company, never another company of an attendant who works in several - attendant in companies A and B, conversation of B → stages of B only
12. The dialog SHALL show "Carregando…" while loading, "Nenhum negócio ainda." when the contact has
none, and "Não foi possível carregar os negócios." with "Tentar de novo" on an error
13. WHEN the attendant presses "Novo negócio" in the dialog THEN the system SHALL open the 09-sales
form with the contact and this conversation filled in, and after "Criar negócio" the dialog
list and the header count SHALL show the new deal; WHEN the attendant presses "Ver todos no
funil" THEN the system SHALL open, in a new tab, `/sales` with the conversation's company
selected and only this contact's deals, under "Contato: <name or phone>" with "Limpar" to see
every deal; `funnelHref` builds the address - contact c1 of company k1 → `/sales?companyId=k1&contact=c1`; the Vendas page ignores a
`companyId` that is not one of the user's companies and keeps its first company

The board filter is by id, never by text.

13a. WHEN `GET /board` or `GET /deals?stageId=` gets `contact=<id>` THEN it SHALL return only deals of that contact, with counts and totals of those deals only; a contact of another company or an unknown id SHALL give empty stages, not another contact's deals - contacts "Ana" and "Mariana" with one deal each, `contact=<Ana>` → only Ana's deal, stage count 1; `contact=abc` → 400
14. The contact side panel SHALL keep its "Negócios" section as it is
15. WHILE the window is 390 px wide the header button SHALL show the icon and the count without the word, and the
dialog SHALL fit the screen with its list scrolling

### S3: the contact panel keeps its header, proven by a browser test (P1)

The panel scrolls under a fixed header with any number of fields; `pnpm e2e` proves it and the S1 and S2 screens.

**Acceptance Criteria**

16. WHEN a developer runs `pnpm e2e` THEN the system SHALL start Postgres, Redis and S3 in its own docker compose project on random host ports, migrate and seed a database there, start the api and web against them with an environment that does not read `.env`, run the browser tests in Chromium and remove the project with its volumes, exiting 0 when they pass and non-zero otherwise

The harness never reaches outside its own project.

16a. IF `NODE_ENV` is `production` THEN `pnpm e2e` SHALL refuse to start and exit 1 before starting anything
16b. The harness SHALL NOT start `wa-gateway` or any Baileys session; seeded numbers have no session
16c. WHEN `pnpm e2e` ends, passing or failing, THEN `docker compose -p superbaileys-e2e ps -a` SHALL list nothing and its volumes SHALL be gone
17. WHILE the contact panel holds a contact with 12 custom fields, the panel header ("Contato" and the close button) SHALL keep its full height and stay at the top of the panel when the panel is scrolled to the end, and no section SHALL be squeezed below its content height - e2e: at 1280x800 and at 390x844, after scrolling the panel to the bottom, the header's height equals its height before scrolling, its top equals the panel's top, and the last field's rectangle is inside the panel and below the header
18. The e2e suite SHALL cover criteria 3-5 (with a fake microphone), 10, 11 and 13 in the browser, and confirm through the api exactly one voice note in the open conversation after "Enviar" and none after "Cancelar"

## Out of scope

| Excluded                                            | Why                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------- |
| Marking a deal won or lost from the dialog          | the deal page does it with the lost reason; the title links there |
| Running the e2e suite in CI                         | needs the full stack in the CI job; a later change                |
| Pausing a recording or previewing it before sending | not asked; WhatsApp-style record-and-send is the request          |

## Assumptions

| Assumption                                       | Chosen default                                                                     | Rationale                                                                         | Confirmed? |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| Where the deals live in the chat                 | a header button with the open count, opening a dialog                              | Renato suggested a modal; the count makes an open deal visible without opening it | y          |
| What "ver todos os negócios" opens               | Vendas in a new tab, filtered by the contact's id, with "Limpar" to see every deal | the board is where deals are worked; an id filter never mixes customers           | y          |
| The panel's "Negócios" section                   | kept                                                                               | the contact page and panel share it; removing it is a separate decision           | y          |
| A browser e2e harness (new dev dependency, free) | `@playwright/test` package `e2e/`, run by hand with `pnpm e2e`                     | Renato asked for an E2E; Playwright is already the sandbox's browser              | y          |
| The microphone button with text typed            | the button becomes "Enviar"; recording needs an empty text box                     | WhatsApp behaviour; text is never mixed into a voice note                         | y          |

**Open questions:** none - all resolved or logged above.

## Answers

- Q1 deals in the chat: "Aceito o padrão. O botão "Negócios" fica no cabeçalho, com a contagem de negócios abertos, e abre um diálogo com a lista, a troca de etapa no lugar, "Novo negócio" e "Ver todos no funil". As etapas do select e o formulário de "Novo negócio" usam sempre o funil da empresa da conversa, nunca o de outra empresa do atendente omnichannel." - criteria 10, 11, 11a, 13 / Assumptions
- Q2 ver todos: "Aceito o padrão. Vendas abre numa nova aba, filtrada pelo id do contato, com "Contato: <nome>" e "Limpar"." - criteria 13, 13a / Assumptions
- Q3 panel section: "Aceito o padrão. A seção "Negócios" do painel lateral do contato fica como está." - criterion 14 / Assumptions
- Q4 one button: "Aceito o padrão. Com texto digitado ou arquivo anexado, o botão único é "Enviar". Gravar exige a caixa vazia, como no WhatsApp. Com "Nota interna" ligada, o botão é "Salvar nota" e não grava áudio." - criterion 1 / Assumptions
- Q5 e2e harness: "Aceito o padrão. Entra o `@playwright/test` gratuito, com versão exata, no pacote `e2e/`. Roda à mão com `pnpm e2e`, com projeto compose próprio (`superbaileys-e2e`), e fica fora do CI por enquanto. O harness não sobe o `wa-gateway` nem nenhuma sessão Baileys." - criteria 16, 16b / door 1 / Assumptions
- Q6 must never: "A tabela está quase completa. Acrescentar estas quatro linhas" (a) voice to the conversation where recording began, (b) a note never goes to WhatsApp, (c) e2e never talks to real WhatsApp, (d) the fixed header never hides content - Must never rows, criteria 1, 9b, 16b, 17

## Differences from the source

None - no binding capture; the request is text.

## Sources

- Renato's screenshot of the contact panel with many fields, 2026-12-20 - binding - the broken header (the bug, not a design)
- Renato's request in the project thread, 2026-12-20 - binding - the two problems and the modal idea
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV - binding - "Um negócio pode ser criado de dentro do chat"
- 09-sales plan - binding - deal rules, routes and the form reused here
