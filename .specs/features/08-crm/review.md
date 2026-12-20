verified_sha: c3e0e7844d3de781e7e6100b3d1d3cd55547fa99
fix_pass_sha: 92f1b604cf21ace9c128d8bd878f04702cf260bf

# Review: 08-crm

**Verdict: changes needed.** Probes confirmed three problems. An import can overwrite a name and field values an attendant saved while the import was running. The contact field editor sends back a colleague's old value and reverts it. A cell with a NUL character passes the dry run, makes the confirmed import fail whole, and in `PATCH /contacts/:id` puts the field value into the api error log. Everything else read or seen matches the request, the plan's criteria and the `## Answers` replies, apart from the notes below.

How it was checked: I read every commit after 5f17e1c (db `contacts.ts`, `contacts-csv.ts`, `phone.ts`, the `inbox.ts` change, migrations 0010/0011, `crm-routes.ts`, all web files). I read each Must never row against each path, and each PO answer Q1-Q12 sentence by sentence. I opened the running app with Playwright at 1280 and 390 px as ana (agent), bruno (admin) and mara (master): the list, the tabs, the contact page, the inbox with `?c=` and the "Contato" panel, and the import preview (dry run only). Probes ran in `/tmp/review08`, against throwaway databases from `createTestDatabase` (`*.probe.ts`) or with browser stubs (`stale.cjs`). I changed no app data. `crm-api.test.ts` (29 tests), `inbox.test.ts` and `crm-import.test.ts` (55 tests) pass.

Capture inventory: the plan cites no design captures ("Differences from the source: None - no binding capture"), so there are no capture tables. The screens were checked against the criteria' wording instead (see Notes).

## Findings

1. **An import overwrites an attendant's concurrent edit: Must never "An import wipes data a person typed", criterion 36, PO Q3.** `importContacts` reads each existing contact's `name` and `custom_fields` once, in `phoneIndex`, before any write. Later it writes `set.name = p.name` (if the snapshot had no name) and `custom_fields = {...snapshot, ...row}`. The advisory lock covers only imports and "Novo contato", not `PATCH /contacts/:id`. So any edit committed between the read and the import's update is lost, while the audit log still shows the attendant's change.
   - Probe `/tmp/review08/race.probe.ts` (throwaway DB). Contact phone-only `5511987654321`, no name; fields `cpf`, `plano`. Ana runs `updateContact({name: 'Maria Digitada', fields: {cpf: '123.456.789-00'}})` in a transaction that commits 1.5 s later. 300 ms after it starts, an admin confirms the import `nome,telefone,plano\nImportado,(11) 98765-4321,Ouro`.
   - Returned: `REPORT {"created":0,"updated":1}`, `AFTER {"name":"Importado","customFields":{"plano":"Ouro"}}`. Ana's name and CPF are gone.
2. **Saving one field reverts a field a colleague changed: criterion 48 ("keeping an edit the user is typing"), Must never on lost data.** `FieldsEditor.start()` copies every field into the draft. `save()` sends every key whose draft differs from the current `values`. If a realtime refetch changes a field the user never touched, the stale draft value is sent back. This applies on the contact page and in the inbox panel.
   - Probe `/tmp/review08/stale.cjs`: Playwright as ana on contact `5d627e92…`. `GET /api/contacts/:id` was stubbed so CPF changes to "999.999.999-99 (colega)" after "Editar campos" is opened, and `/api/events` was stubbed to reconnect so the page refetches. The logged GETs show the refetch with the colleague's value. Ana then changes only Plano to Prata and saves. The PATCH was intercepted and not sent to the api.
   - Returned: PATCH body `{"fields":{"plano":"Prata","cpf":"123.456.789-00"}}`. That would revert the colleague's CPF.
3. **A NUL character in a value: a passing dry run then a failed import (criteria 37 and 39, PO Q4), and the field value in the api log (criterion 42a, PO Q10b).** `parseFieldValue`, `cleanName` and the CSV path accept `\u0000`, but Postgres refuses it in `text` and `jsonb`.
   - (a) Probe `/tmp/review08/nulimport.probe.ts`. CSV `nome,telefone\nBoa,(11) 98111-0001\nRuim\u0000,(11) 98111-0002`. Dry run returned `{"created":2,"skipped":[]}`. The confirmed run threw `Failed query: insert into "contacts" …`, so nothing was imported, not even the valid row, and the counts differ from the preview. Q4 says "Uma linha inválida é ignorada inteira … e o resto é importado"; criterion 39 says dry run and confirmed run give the same counts.
   - (b) Probe `/tmp/review08/nul.probe.ts`. `updateContact(fields: {cpf: 'CPF-SECRETO-123\u0000'})`. The error the api handler logs (`app.log.error({err: {message: e.message, …}})` in `apps/api/src/routes.ts`) was `Failed query: update "contacts" set "custom_fields" = $1 … params: {"cpf":"CPF-SECRETO-123\u0000"},…`. The field value reaches the api logs, and the user gets a 500 instead of `422 invalid_field`. Commit 20b61b4 only cleaned this up for the import route.

## Notes

- 49: at 390 px the contacts list becomes stacked cards (name, phone, tags) instead of "scrolls horizontally for the rest". Name and phone stay visible.
- 7: "Mostrando 1-N de N" is shown even with 50 or fewer contacts. "Anterior"/"Próxima" only appear above 50, as the criterion says.
- 30: the activity sentence for a date field shows the raw ISO value ("preencheu Data de nascimento com '1990-05-17'"), while the field itself shows 17/05/1990.
- 33a / door 2: a custom field matches by key only with the exact case (`raw.trim() === key`). A "Telefone_Fixo" header is reported as unknown, though door 2 says headers are matched ignoring case.
- Import: a name over 120 characters is cut silently. `PATCH` answers 400 for the same name. The plan sets no rule for the import.
- Import: the same contact can be matched by two different rows, when its `phone` and `jid` digits are not variants of each other. It would be updated twice from one stale snapshot, and the second write drops the first row's fields. I found no path that creates such a contact today.
- Import: tags the CSV creates are not under the `tags:<company>` advisory lock, so a concurrent `POST /tags` could take the company past 100 tags.
- Import: rows are matched to the ids returned by a multi-row `INSERT … RETURNING` by position. That relies on Postgres returning rows in VALUES order (true in practice, not documented).
- `findOrCreateContact` also attaches a phone-only contact on a `fromMe` message (the business writing first from the phone). Criterion 45 speaks of the customer writing; this looks harmless.
- History timeline: after "Carregar anteriores" reaches the start, a refetch sets `hasMore` again, so the button comes back and the next click loads nothing.
- The contact page refetches on every `conversation`/`message` event of any conversation in the company, not only this contact's.
- The import report's "Linhas ignoradas" `<summary>` is drawn as a filled green pill that looks like a primary button.
- The plan says audit labels go in `apps/web/app/audit.tsx`. They were added to `apps/web/lib/accounts.ts` `auditSentence`, which `audit.tsx` uses, so the effect is the same.
- Seen and as specified: the "Contatos" link sits after "Conversas" and only for `canWork`. Agents see no tabs and no "Importar CSV". Masters get the company filter and tag labels with the company name. `<script>alert(1)</script>` shows as text on the list, the page, the inbox and the panel. `?c=` opens the conversation. The panel becomes a full-screen drawer at 390 px. The import preview shows the target company in its title and on the button, the fixed foreign-number hint, ignored columns, tags to be created and skipped lines with reasons.
