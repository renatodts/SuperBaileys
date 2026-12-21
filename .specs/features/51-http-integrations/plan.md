# HTTP integrations: credentials, the HTTP request step, webhook triggers

**Approved**: 2026-12-21 - product-owner proxy sub-agent: "APPROVE with the 12 conditions above" (Approved by proxy under Renato's standing authorization of 2026-12-20). The conditions are written into the criteria; the changes from the break-the-plan round came after this approval and the proxy did not review them.
**Break the plan:** round 1 - critical: 2 - high: 8 - C1 the web proxy drops signature headers and the api the raw body (criterion 23, Shape 7); C2 a number without a flow never hears the customer (criterion 30); H3 lost or doubled events (criterion 25); H4 a crash between commit and enqueue strands the run (criterion 16); H5, H6 conversations waiting for a person, notification flows blocking themselves (criteria 27, 29, 32); H7 `..` or an empty variable changes the endpoint (criterion 11); H8 one person split in two contacts (criterion 28); H9 lookups outside the cap, late starts (criteria 28, 31); H10 a request leaving without its credential (criteria 4, 13); 5 medium in criteria 14, 15, 34, 37 and door 7
**Side effects check:** part 1 (S1, S2): audit sentence, isolation, access, error texts, queue, migration, screen, copy, contact data (values stay in the run, deleted with it), logs, deploy, docs, decisions - fixed: the tester said nothing is sent
**Docs check:** part 1: README, user guide, architecture, decisions, STATE, side effects, AGENTS of api, worker, web, db, ai, bot-engine, shared, e2e - all updated but side effects and e2e, where nothing was false

**Side effects check:** part 2 (S3): audit sentences, isolation (RLS on both tables, one definer function), access, error texts, queues, realtime, migration, screen, copy, first contact on the real-phone list, contact data (a call's phone, name and variables erased once processed), logs, deploy, docs, decisions - fixed: actions of a webhook cut in the side panel
**Docs check:** part 2: user guide, self-hosting (access logs, real-phone step 12), architecture, decisions, STATE, AGENTS of api, worker, db, shared, wa-gateway - all updated; README and AGENTS of web, bot-engine and e2e re-read, nothing false. The browser test stops at the accepted call, because the e2e stack runs no worker; the start is proved from the queue in `apps/worker/test/bot-hooks.test.ts`

## Problem

A flow can only use what the customer types and what the CRM holds. An agency whose client has an
ERP, a shop or a scheduling system cannot let the bot look up an order, book a slot, or greet a
buyer the moment an order is paid: today only an AI agent with an MCP server reaches another
system, and nothing outside can start a flow. The canvas shows the HTTP block as "coming soon".
Renato confirmed the scope on 2026-12-21 16:09 UTC (backlog item `http`): a per-company credential
vault, an HTTP step that only picks a credential, webhook triggers with their own rotatable secret
and an optional HMAC signature, and the network guard of `packages/ai`.

When this ships, a company admin saves a credential once, adds an "HTTP" block to a flow, sees the
answer of the other system in "Testar" and stores parts of it in variables; and creates a webhook
whose address starts a flow with the person whose phone came in the request.

## Must never

| Must never                                                           | Mechanism                                                                                                                                                                                                                             | Criterion |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A saved credential is shown, returned by the api, logged or audited  | sealed with AES-GCM (HKDF of `APP_SECRET`, info `http_credentials/v1`); no route selects the column into an answer; not even a hint of the value                                                                                      | 2, 5      |
| A credential is sent to another site, or a request leaves without it | it carries its host; any mismatch means no request; changing the host requires typing the secret again; redirects are never followed                                                                                                  | 3, 13     |
| A credential comes back through an answer                            | `sendHttp` masks every form of it before anything reads the answer                                                                                                                                                                    | 14        |
| The step reaches the instance's own network                          | the guarded agent of `packages/ai` (AD-034), `AI_PRIVATE_HOSTS` names refused, the host part of the URL takes no variables                                                                                                            | 12        |
| A call that changes data is sent twice by a retry                    | the run records the call before it leaves; a retried job that finds the record takes the error output                                                                                                                                 | 16        |
| Customer text changes the shape of the request                       | variables are URL-encoded in the address, a path part that ends up empty, `.` or `..` stops the call, JSON-escaped in the body, stripped of line breaks in headers                                                                    | 11        |
| An answer that arrives late speaks over a person                     | the result applies under the conversation lock only if the run, turn, owner and switches are the same                                                                                                                                 | 15        |
| A stranger starts a flow                                             | 256-bit secret in the address, stored as a SHA-256 hash, compared in constant time; optional HMAC over the raw body; wrong id and wrong secret answer the same 404                                                                    | 22, 24    |
| A webhook crosses companies                                          | one `SECURITY DEFINER` lookup by id returns the tenant and the hash; everything after runs under `withTenant`                                                                                                                         | 22, 36    |
| A webhook interrupts a person's service                              | it starts only in a new or resolved conversation with no attendant or phone message in the last 2 h, the bot not off there and the contact not marked never to use the bot                                                            | 27        |
| The number is banned for writing to strangers                        | people who never wrote only with the webhook's switch on (off by default), after WhatsApp confirms the number, at most 20 a day per WhatsApp number counted before the lookup, 10 starts a day per conversation; the send limit stays | 28, 29    |
| The same event starts a flow twice                                   | the call is checked and stored under a lock on webhook and dedupe key before the 202; its job id is fixed                                                                                                                             | 25        |
| Bodies, addresses, phones or secrets in logs                         | logs carry ids, status numbers and codes; the api never logs the request address                                                                                                                                                      | 34        |

## External behavior

| Behavior relied on                                                                                               | Verified by | Evidence                                                                                    |
| ---------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| `sock.onWhatsApp(phone)` answers `[{jid, exists}]` with WhatsApp's own form of the number (ninth digit included) | read        | `baileys@7.2.4 lib/Socket/socket.js:351`; the real-phone check goes to the go-live list     |
| Senders sign the raw body with HMAC-SHA256 in a header, hex or base64, sometimes with a `sha256=` prefix         | read        | GitHub `X-Hub-Signature-256`, Shopify `X-Shopify-Hmac-Sha256`; test vectors in the api test |
| Senders repeat an event when the answer is slow or not 2xx                                                       | read        | the 202 comes before the flow runs; dedupe (criterion 25)                                   |

## Shape

Reuses the `bot-ai` pattern (AD-036): the engine stops at the step, `applyTurn` schedules a job, the
job calls outside any transaction and applies the result after re-checking. Reuses
`createSecretCipher`, `createGuardedAgent`, `startRun`, `takeSlot`, the MCP screens' form pattern.

1. `packages/bot-engine/src/http.ts` (new, pure) - step rules, building the request from the
   template and the variables, reading the answer into variables
2. `packages/bot-engine/src/run.ts` - an `http` step stops the turn with `awaitHttp`; `httpTurn` goes on
3. `packages/ai/src/http.ts` (new) - `sendHttp`: one guarded request, no redirects, 15 s, 256 KB
4. `packages/db/src/http-credentials.ts` (new) - the vault; `packages/db/src/bot-http.ts` (new) -
   `prepareHttpTurn` / `applyHttpTurn`; `packages/db/src/bot-webhooks.ts` (new) - triggers, calls, start
5. queue `bot-http` -> `apps/worker/src/bot-http.ts` (new); queue `bot-hooks` -> `apps/worker/src/bot-hooks.ts` (new)
6. queue `wa-lookup-<numberId>` -> the gateway's lock holder asks WhatsApp -> `bot-hooks` again with the jid
7. `apps/api/src/http-routes.ts` (new) - credentials, webhooks, "Testar" of a call; `hook-routes.ts`
   (new) - the public receiver `POST /hooks/:id/:secret`, in its own scope with a raw-body parser and
   no CSRF check; `apps/web/lib/proxy.ts` passes every header of `/hooks/*` but cookies, hop-by-hop and
   forwarding ones
8. `apps/web` - Bots › Credenciais, the HTTP block's fields, the "Webhooks" section in the canvas's trigger block panel, the tester

```mermaid
sequenceDiagram
    participant W as worker
    participant D as packages/db
    participant X as other system
    W->>D: applyTurn: stops at the http step, turn n
    W->>W: queue bot-http (run, n)
    W->>D: prepareHttpTurn: checks, opens the credential, records the call
    W->>X: one guarded request
    W->>D: applyHttpTurn: re-checks, variables, next step
```

```mermaid
sequenceDiagram
    participant S as sender
    participant A as api /hooks
    participant W as worker
    participant G as gateway
    S->>A: POST with JSON
    A->>A: secret, signature, phone, dedupe
    A-->>S: 202 {id}
    A->>W: bot.hook
    alt contact not known on WhatsApp and allowed
        W->>G: wa-lookup
        G->>W: bot.hook with jid
    end
    W->>W: start the flow with the variables
```

**Changes underneath**

| Front       | What changes                                                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | a run may be started by a webhook and then belongs to the webhook's flow, not to the number's flow                                                                                                                         |
| stored data | tables `http_credentials`, `bot_webhooks`, `bot_webhook_calls`; column `bot_runs.trigger`; flow JSON gains step `http` in version 2 (old flows read unchanged)                                                             |
| readers     | who serves a run (`botOnInbound`, `counterpartOf`, `bot-say` guard) asks one function; freshness of a webhook run counts from its start, not from the number's link; unlinking a number ends only its message-started runs |
| shared code | `Problem` codes, step catalog, tester, canvas outputs, builder                                                                                                                                                             |

## Surface

| Route                                         | In                                                                 | Out                                          | Status                            | Who                                 |
| --------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------- | --------------------------------- | ----------------------------------- |
| `GET /http-credentials?companyId=`            | company                                                            | `[{id, name, kind, host, headerName, uses}]` | 200, 403, 404                     | company admin or master; agents 403 |
| `POST /http-credentials`                      | `{companyId, name, kind, host, headerName?, secret}`               | the view                                     | 201, 400, 403, 404, 409           | same                                |
| `PATCH /http-credentials/:id`                 | any of name, kind, host, headerName, secret                        | the view                                     | 200, 400, 403, 404, 409           | same                                |
| `DELETE /http-credentials/:id`                | -                                                                  | `{ok}`                                       | 200, 403, 404, 409                | same                                |
| `GET /bot-agents/:id/webhooks`                | -                                                                  | list with recent calls                       | 200, 403, 404                     | same                                |
| `POST /bot-agents/:id/webhooks`               | `{name, numberId, phonePath, namePath?, vars, allowNew, signing?}` | the view + `secret` (once)                   | 201, 400, 403, 404, 409           | same                                |
| `PATCH /bot-webhooks/:id`                     | same fields, `active`                                              | the view                                     | 200, 400, 403, 404, 409           | same                                |
| `POST /bot-webhooks/:id/rotate`               | -                                                                  | the view + `secret` (once)                   | 200, 403, 404                     | same                                |
| `DELETE /bot-webhooks/:id`                    | -                                                                  | `{ok}`                                       | 200, 403, 404                     | same                                |
| `POST /bot-agents/simulate-http`              | the tester's state, `send: boolean`                                | the next turn + `{status, preview, saved}`   | 200, 400, 403, 404, 409, 422, 429 | same                                |
| `POST /hooks/:id/:secret` (public `/api/...`) | JSON up to 64 KB, optional signature and `Idempotency-Key`         | `{ok: true, id}`                             | 202, 400, 401, 404, 413, 422, 429 | anyone with the address             |

## Landing

| One-way door      | Literal shape                                                                                                                                                                                                                                         | Alternative rejected                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1. Vault          | `http_credentials(id, agency_id, company_id, name, kind 'header'/'bearer'/'basic', host, header_name, secret bytea, created_at, updated_at)`; `secret` seals JSON `{value}` or `{username, password}`, AAD `http_credentials:<id>:secret`; forced RLS | secrets inside the flow JSON: copied, exported, read by the builder; a hint of the value: Renato ruled it out |
| 2. Step           | `{type: 'http', method, url, credentialId?, headers?: [{name, value}], body?: string, save?: [{path, name}], next?, error?}`                                                                                                                          | a form of query pairs: the address already holds them                                                         |
| 3. Trigger        | `bot_webhooks(id, agency_id, company_id, agent_id, wa_number_id, name, active, secret_hash, sign_header, sign_secret bytea, phone_path, name_path, vars jsonb, allow_new, created_at, updated_at, last_call_at)`; address `/api/hooks/<id>/<secret>`  | secret in a header only: most senders let you set just an address                                             |
| 4. Call log       | `bot_webhook_calls(id, agency_id, company_id, webhook_id, dedupe, status, reason, input jsonb, conversation_id, created_at, done_at)`; `input` (phone, name, variables) is erased when the call is done; 30 days kept                                 | keeping bodies: customer data nobody asked to store                                                           |
| 5. Run origin     | `bot_runs.trigger text not null default 'message'` (`message`, `webhook`)                                                                                                                                                                             | a second flow link per number: a number would need two flows of one kind                                      |
| 6. Gateway lookup | queue `wa-lookup-<numberId>`, job `{type: 'wa.lookup', tenant, callId, phone}`, answer through `bot.hook {callId, jid or null}`                                                                                                                       | guessing the jid: the ninth digit makes the message go nowhere                                                |

| 7. Start queue | queue `bot-hooks`, job `{type: 'bot.hook', tenant, callId, jid?}`, job id `bot-hook-<callId>[-found]` | `bot-events`: the release still serving would drop it, and a burst would delay typed messages |

Delivered in two pull requests (approval condition 12): S1, S2 and their part of S4; then S3 with its part.

## Criteria

### S1: the vault (P1)

**Acceptance Criteria**

1. WHEN a company admin or master opens Bots › Credenciais THEN the page SHALL list the company's credentials (name, type, site, number of flows using it) with "Nova credencial", edit and delete, under "Guarde aqui os acessos aos sistemas que seus fluxos consultam."; agents of the company SHALL not see the tab and get 403, other companies 404
2. A credential SHALL have a name (1 to 60, unique in the company ignoring case), a type ("Chave de API" with "Nome do cabeçalho", "Token Bearer", "Usuário e senha"), a site ("Endereço do sistema": host, with port when not 443) and its secret; after saving, no route, page, log or audit row SHALL carry the secret, the user name or part of them; at most 50 per company
3. WHEN a credential is edited with the secret left blank THEN the stored one SHALL stay ("Deixe em branco para manter o atual"; user and password change together), except when the type or the site changed: then 400 `secret_required` and nothing stored
4. IF a flow of the company uses a credential THEN deleting it, or changing its site, SHALL answer 409 `credential_in_use` with the flows' names
5. Creating, changing and deleting SHALL write audit rows `http_credential.create/update/delete` with the name and which parts changed ("segredo" as a word, never the value)

### S2: the HTTP step (P1)

**Acceptance Criteria**

6. WHEN the palette or "Adicionar etapa" is opened THEN "Requisição HTTP" SHALL be available; the block SHALL show method and site and have the outputs "Deu certo" and "Deu erro"
7. The step's fields SHALL be: method (GET, POST, PUT, PATCH, DELETE), address, credential (the company's, by name and site; or "Sem credencial"), headers (up to 10, "Para chaves e senhas, use uma credencial."), body (JSON, not for GET), "Salvar da resposta" (up to 20 pairs "Campo da resposta" and "Variável"); variables `{{nome}}`, run variables and CRM fields work in address path and query, header values and body
8. `checkFlow` SHALL refuse: an address that is not https, has user info, a fragment, a variable before the path, or over 2,000 characters (`invalid_http_url`); a body that is not JSON once variables are filled, or over 8,000 characters (`invalid_http_body`); a header with an invalid or reserved name (`authorization`, `cookie`, `host`, `content-length`, `content-type`, `proxy-*`, ...) (`invalid_http_header`); an invalid path or repeated or invalid variable (`invalid_http_save`)
9. A save SHALL refuse a credential that is not the company's (`missing_credential`) or whose site is not the address's (`credential_host`); each problem has its words beside the step
10. WHEN a run reaches the step THEN the texts so far SHALL be sent, the request made once within 15 s, and the flow SHALL go on by "Deu certo" for a 2xx, by "Deu erro" for any other status, a network failure, an unreadable credential or a limit; with no "Deu erro" output the run SHALL hand off as `http_error` with the reason in the bot's summary; with no "Deu certo" output the flow ends as any step without a next
11. Variables SHALL be percent-encoded in the address, where a path part with a variable that ends up empty, `.` or `..` makes no request and takes "Deu erro"; escaped inside JSON strings, and outside a string written as a number, `true`, `false` or `null` when they are exactly that, else as a JSON string; line breaks leave header values
12. The request SHALL use the guarded agent, refuse redirects, `AI_PRIVATE_HOSTS` names and blocked addresses at connection time, read at most 256 KB, and send `User-Agent: SuperBaileys`
13. IF the step names a credential that is missing, unreadable, of another company, or of a site that is not the request's host and port THEN no request SHALL leave and the run takes "Deu erro", in real runs and in "Testar"
14. The answer SHALL be masked of the credential (value, user, password, base64 pair, whole header) before anything reads it; "Salvar da resposta" SHALL read dotted paths (`pedido.itens.0.nome`; an empty path is the whole answer) from a JSON answer; text, numbers and booleans as text, objects and lists as JSON, each cut at 500 characters; a missing path or a non-JSON answer SHALL store an empty value; the values never enter the "Resumo do bot"
15. The result SHALL be applied only if the run, turn, step, owner and switches are unchanged; a customer message during the call SHALL be stored and answer nothing, without moving the turn, except a handoff word, which hands off and discards the result, in 1:1 and in groups
16. A call that may change data (not GET) SHALL be recorded in the run before it leaves; a job retried after that SHALL take "Deu erro" and never send again; a crash after a turn was stored and before its jobs were queued SHALL be recovered by the retried job: it queues again what that turn owes (its unsent texts, the inactivity timer, the next call or AI turn), nothing twice
17. Limits: 20 calls per run then the run ends as `loop`; 60 calls a minute per company, above that "Deu erro"
18. Each call SHALL leave a history event in the conversation "Requisição HTTP a <site>: 200" (or the failure in words), with no address path, body or value, shown only to company admins and masters
19. The step SHALL work in group runs as in 1:1 runs
20. WHEN "Testar" reaches the step THEN a GET SHALL be made at once; any other method SHALL ask "Esta requisição pode alterar dados no outro sistema. Como quer testar?" with "Enviar de verdade" and "Simular resposta" (goes on by "Deu certo" with empty variables); the tester SHALL show status, time, the values stored and the first 2,000 characters of the answer, with the credential's values masked; 20 a minute per company

### S3: webhook triggers (P1)

**Acceptance Criteria**

21. WHEN an admin opens a flow THEN the trigger block's panel SHALL have "Webhooks" ("Inicie este fluxo quando algo acontecer em outro sistema, como um pedido pago.") listing its triggers and "Novo webhook" SHALL ask: name, WhatsApp number of the company, path of the phone (default `telefone`), path of the name (optional), up to 20 variables from paths, "Iniciar conversa com contatos novos" (off, "Use com pessoas que esperam sua mensagem."), and an optional signature (header name and the sender's secret); at most 10 per flow; the signature secret SHALL be sealed as a credential, never returned, and replaceable or removable at any time; `cookie`, hop-by-hop, forwarding and `x-sb-*` names are refused as signature header
22. WHEN a webhook is created or its secret is rotated THEN the full address SHALL be shown once with "Copiar", "Copie o endereço agora. Ele não será mostrado de novo." and a JSON example made from the chosen paths; "Gerar novo endereço" SHALL ask "Gerar um novo endereço? O atual para de funcionar na hora."; only the hash is stored
23. WHEN a sender posts JSON to the address of a webhook of an active company and agency THEN the api SHALL answer 202 with the call's id before the flow runs; the CSRF header and a session SHALL not be needed; no other route changes; a signed request SHALL pass through the web proxy
24. IF the id or secret is wrong, or the company or agency is off THEN 404 with one same body; a webhook or flow that is off SHALL still answer 202 and list the call as "Não iniciou"; IF a signature is configured and missing or wrong THEN 401; not JSON 400; over 64 KB 413; no valid phone at the path 422 `invalid_phone`; over 60 a minute per webhook 429; refusals with the right secret and repeats SHALL be listed too (criterion 31), at most 20 refusals kept
25. The same `Idempotency-Key` within 24 h, or the same body within 10 minutes without that header, SHALL answer 202 with the first call's id and start nothing, also when two arrive together; IF that first call was never queued THEN the repeat SHALL queue it
26. WHEN a call is processed THEN the contact SHALL be found by the phone and its ninth-digit variant in the company, the conversation on the webhook's number opened, and the flow started from its first step with the variables of the request, the bot as owner and the history event "Fluxo iniciado pelo webhook <nome>"; on a handoff the "Resumo do bot" SHALL include the request's variables
27. IF the conversation is not new or resolved, an attendant or the business phone wrote in it within 2 h, it has the bot off, the contact is marked "Não usar bot", the number is not running, the webhook or flow is off or the flow is invalid, or the call is older than 10 minutes THEN nothing SHALL start and the call SHALL be marked "Não iniciou" with the reason in words
28. IF that person never wrote to the number THEN the call SHALL start only with "Iniciar conversa com contatos novos" on and at most 20 such calls a day per WhatsApp number, counted before the lookup; IF the contact has no WhatsApp id THEN the gateway SHALL confirm the number first and answer its jid and lid, an undefined answer being a failure, not "not on WhatsApp"; the contact SHALL be found by jid, then lid, then phone, and only then created, with the rules an inbound message uses
29. At most 10 webhook starts a day per conversation; a finished webhook run SHALL count for the re-entry window of the number's own flow, so a "obrigado" does not get the welcome menu
30. A run started by a webhook SHALL be served by the webhook's flow until it ends, also when the number has another flow, none, or changes flow meanwhile; switching that flow off ends it; unlinking the number's own flow does not
31. The section SHALL show each webhook's last 20 calls: time and result in words ("Iniciou", "Não iniciou: ...", "Recusado: ...", "Repetido"), never phone or values
32. A webhook run that ends by the end of its flow or by inactivity SHALL leave the conversation resolved and not held, except when a customer message got no answer; handoffs and errors go to "Aguardando"; a stored name in the CRM SHALL never be replaced by the request's name

### S4: builder, tests, docs (P2)

**Acceptance Criteria**

33. The builder SHALL know the credentials (alias, name, type, site; nothing else) and propose `http` steps; the preview SHALL show method and address, and the preview's text SHALL say when a changed flow calls another system; webhooks stay outside its reach, and it says so when asked
34. No log of api, web, worker or gateway SHALL contain a webhook address, phone, variable, body or secret: the new consumers log an error's name and database code only
35. The tests SHALL cover: engine (checks, request building, injection, answers, turn, retries), ai (guard, redirect, size, timeout), db (vault sealing, use, RLS gaps, ledger, late result, starts and each refusal, two companies), api (access, secrets never returned, signature vectors, dedupe, limits), worker (retry), gateway (lookup), web (fields, canvas outputs, texts); e2e at both sizes: credential, HTTP step in "Testar" (simulated answer and a refused address, because the guard refuses every local server), a webhook that starts a flow
36. `findRlsGaps` SHALL stay empty; README, user guide, architecture, AGENTS files, decisions and STATE SHALL describe the feature

37. IF a flow has a webhook THEN the builder's undo SHALL not delete it; deleting a flow by hand SHALL delete its webhooks, named in the confirmation

## Out of scope

| Excluded                                      | Why                                                       |
| --------------------------------------------- | --------------------------------------------------------- |
| OAuth 2, client certificates, signed requests | not among the three types Renato confirmed                |
| Form, XML or file bodies and answers          | JSON covers the asked cases; add when a client needs it   |
| Webhooks that start group flows               | a group run answers a participant's call, there is no one |
| Automatic retries of a failed call            | "Deu erro" lets the flow decide                           |
| Mass messages through webhooks                | ban risk; the caps of criteria 28 and 29                  |
| The deal ("Negócio") block                    | another backlog item                                      |

## Assumptions

| Assumption                      | Chosen default                                                      | Rationale                                                           | Confirmed?   |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------ |
| Credential bound to a site      | required                                                            | else an admin could read a saved secret by calling their own server | y (PO proxy) |
| New contacts                    | off by default, 20 a day per number                                 | paid orders and leads need it; WhatsApp bans numbers that cold-call | y (PO proxy) |
| Who runs a webhook conversation | the webhook's flow, whatever flow the number has                    | "order paid" and "welcome" are different flows on the same number   | y (PO proxy) |
| Busy conversation               | skip and say why, never queue for later, waiting customers included | a late event confuses more than a missed one                        | y (PO proxy) |
| Non-GET in "Testar"             | ask: send for real or simulate                                      | the admin must be able to check a POST                              | y (PO proxy) |
| No "Deu erro" output            | hand off                                                            | same as "Sem decisão"                                               | y (PO proxy) |
| Secrets shown once              | address only at creation and rotation                               | a leaked session cannot read them                                   | y (PO proxy) |

**Open questions:** none - Q1 to Q7 answered by the product-owner proxy (Answers)

## Side effects

| Item                    | Applies? | Where                                                                              |
| ----------------------- | -------- | ---------------------------------------------------------------------------------- |
| Audit sentence          | yes      | criterion 5; `bot_webhook.create/update/rotate/delete`                             |
| Tenant isolation        | yes      | doors 1, 3, 4; criterion 36                                                        |
| Access                  | yes      | criteria 1, 24                                                                     |
| Error texts             | yes      | criteria 3, 4, 8, 9, 27                                                            |
| Queue or job            | yes      | `bot-http`, `bot-hooks`, `wa-lookup-<numberId>`; criteria 16, 25                   |
| Realtime                | yes      | the bot's own events after commit                                                  |
| Env var                 | no       | `APP_SECRET` and `AI_PRIVATE_HOSTS` exist in api and worker                        |
| Migration               | yes      | add-only                                                                           |
| Screen or control, copy | yes      | criteria 1, 6, 7, 20-22, 31                                                        |
| Dependency              | no       | undici is already in api and worker                                                |
| WhatsApp behaviour      | yes      | criterion 28: first contact and lookup go to the real-phone list                   |
| Contact data            | yes      | `bot_webhook_calls.input` until processed; added to the `lgpd` backlog item's list |
| Logs                    | yes      | criterion 34                                                                       |
| Paid service            | no       | none                                                                               |
| Deploy, docs, decisions | yes      | criterion 36                                                                       |

## Answers

From the product-owner proxy, 2026-12-21, summarized:

- Q1 site binding: "yes" - criteria 2, 3, 13; Q2 new contacts: "yes, off by default, 20 a day per number, keep the cap a constant" - criterion 28; Q3 the webhook's flow runs: "yes" - criterion 30
- Q4 busy conversation: "changed: skip and show why, but also skip when a customer's message is still unanswered" - criterion 27
- Q5 asking before a call that is not GET: "yes" - criterion 20; Q6 handing off: "yes; never leave the customer in silence" - criterion 10; Q7 shown once: "yes" - criterion 22
- Conditions: ends without hold (32), unanswered customer (27), off answers 202 (24), refusals listed (31), signature secret sealed (21), masking in real runs (14), user and password together (3), summary with the webhook's variables (26), admin-only event (18), every log (34), trigger panel and JSON example (21, 22), two pull requests (Landing); the copy it wrote is in the criteria
- To mention to Renato: a webhook may write first to someone who never wrote (off by default, capped); the builder does not create webhooks

## Sources

- Backlog item `http`, scope confirmed by Renato on 2026-12-21 16:09 UTC - binding
- Vision doc https://claude.ai/artifact/6SbMcAPYApr4SrKmuHwzbV and phase-2 design https://claude.ai/artifact/6MZk87kp5cPuq3mfdGfd1h, phase 7 - binding
- AD-034 (guard), AD-036 (AI turn), AD-052 (MCP ledger), AD-063 (canvas), AD-065 (builder)
