verified_sha: 35c46f8fb737cfd6ff9102968b23c4e12cb58a28
fix_pass_sha: 122ca1f3b0adee610d493220971d7c84774f1c31

# Review: 09-sales (commits 5ed733e..35c46f8, nothing uncommitted)

**Verdict: passes with one finding.** The funnel works: the api, the rules and the screens do
what the request, the vision line and the plan ask. The approval conditions (1)-(3) and every
`## Must never` row hold on every path I read. One finding: after you create a deal on a
contact's page, that page still offers "Excluir" for the contact (criterion 34, Q9 reply). The
api refuses the delete, so no data is lost.

How it was checked:

- I read the request, the vision line, each `## Answers` reply and the approval conditions,
  sentence by sentence, against the code.
- I ran `apps/api/test/sales-api.test.ts` (25 passed) and `packages/db/test/deals.test.ts`
  (5 passed).
- I drove the running app with Playwright at 1280x800 and 390x844, as ana@demo.com (admin) and
  bia@demo.com (agent). Pages tried: `/sales` (both companies, Abertos and Perdidos), the deal
  page, the inbox side panel, and a contact page.
- Every write in the browser was stubbed with `page.route`. No PATCH, POST or DELETE reached the
  api, so the dev data was not changed. Before opening `/sales` I checked that both companies
  already had their funnels, so GET /board created nothing.
- One concurrency probe ran in a throwaway Postgres database, through the db test helper.
- The plan says no capture binds, so this review has no inventory tables.

## Findings

1. **After a deal is created on a contact's page, that page still offers "Excluir"** (criterion
   34: "the contact page SHALL not offer 'Excluir' for it"; Q9: "Um contato com negócios também
   não").
   - Cause: `ContactDeals` reloads only its own deal list after a create. The contact page's
     `useRealtime` handler ignores kind `deal`. So `canDelete` from `GET /contacts/:id` stays
     true until the page is reloaded.
   - What happens: the server still refuses the delete with `409 contact_has_deals`.
     `crmErrorText` has no case for that code, so the person sees the generic "Algo deu
     errado. Tente de novo."
   - Probe (browser, as ana at 1280x800, writes stubbed):
     - Opened `/contacts/22222222-2222-4222-8222-222222222223` (Carla Dias: no jid, no
       conversation). Count of "Excluir" buttons: 1. Negócios section: "Nenhum negócio".
     - Clicked "Novo negócio", then "Criar negócio". `POST /deals` was stubbed to 201, and the
       next `GET /deals?contactId=` was stubbed to return that one deal.
     - Result: Negócios listed "Carla Dias · — · Novo · Ana Souza", and the count of "Excluir"
       buttons was still 1.

## Notes

- Concurrency probe, no loss: moving a deal into a stage while that stage is being deleted keeps
  the deal. In a throwaway DB, `updateDeal(stageId=Extra)` held its transaction open for 300 ms
  while `deleteStage(Extra)` started 100 ms later. Result: the move succeeded, the deal stayed in
  "Extra", and the delete failed with a raw FK error (`Failed query: delete from "stages" ...`).
  Through the api that is a 500, not `409 stage_not_empty`. The same race between `createDeal`
  and `deleteStage` would also give a 500.
- Criterion 25 says the form comes "filled with ... the member as owner". The chat and contact
  "Novo negócio" forms have no owner field. The api defaults the owner to the caller, so the
  stored deal is right, but the form neither shows nor lets you change the owner at creation (Q6
  "Pode ser qualquer pessoa..." is reachable only by editing afterwards). The board's form has no
  owner field either.
- Criterion 29 text: with exactly 1 deal the message is "Mova o negócio desta etapa antes de
  excluí-la." (a singular form). The N>1 text matches the spec.
- If a deal is deleted while its page is open, the realtime reload gets 404. The code then sets
  `missing` but keeps the old `deal`, so "Negócio não encontrado." and the stale body would show
  together. Found by reading the code, not run.
- Board "Carregar mais" computes the page as `floor(items.length/50)+1`. After optimistic moves
  into or out of the column this can refetch an already-loaded page. Duplicates are filtered, so
  this costs an extra request at most. Read only; not run in the browser.
- Board company switch: a slow `/board` response for the previous company can land after the
  switch and overwrite the board (there is no stale-response guard). Read only.
- `ContactDeals`' realtime handler does not check `companyId`. A stage change in another company
  (an event with no `contactId`) refetches the list. This is harmless.
- The default company for `GET /board` without `companyId` is `auth.access.companies[0]`. The web
  always sends `companyId`, sorted by name, so the selector matches criterion 6.
- Verified in the running app:
  - Top bar: "Vendas" appears.
  - Board at 1280: four fixed 280 px columns, scrolling sideways. Each column shows its count,
    its BRL total and "Nenhum negócio" when empty. Example: Padaria Doce "Novo": 1, R$ 350,00.
  - Board at 390: 78vw columns, scrolling sideways. The cards scroll under a static header
    inside each column.
  - Errors: a drag refused (stubbed 422) put the card back with "Não foi possível mover o
    negócio.". A failed board load (stubbed 500) shows "Não foi possível carregar o funil." with
    "Tentar de novo".
  - Value field: "12,345" and "-5" are refused before sending; "1.234,56" is sent as 123456.
  - Text only: the title `<img src=x onerror=alert(1)>` shows literally on the board, the deal
    page and the side panel.
  - Agent (bia): no "Editar etapas" and no "Excluir" on the deal page.
  - Chat side panel at 1280 and 390: lists the contact's deals, open first. Its "Novo negócio"
    opens with the contact, the contact's name as title and the first stage. It posts
    `conversationId` and stays in the conversation.
  - Deal page: shows contact, conversation link (`/?c=`), value, dates, stage select,
    Ganho/Perdido, "Histórico" and "Excluir" for admins.
- The database's collation (en_US.utf8) makes `lower()` case-fold accented letters, so the
  unique index on stage names refuses "NEGOCIAÇÃO" next to "Negociação". On a cluster with C
  collation it would not.
