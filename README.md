# SuperBaileys

Multi-tenant WhatsApp customer-service SaaS for agencies: one agency, many managed companies,
shared inbox, CRM, sales pipeline and an optional bot. WhatsApp is reached through
[Baileys](https://github.com/WhiskeySockets/Baileys), isolated in its own gateway service.

## Layout

```
apps/
  web          panel (Next.js)
  api          REST + Server-Sent Events (Fastify); migrates the database on boot; operator CLIs
  worker       queue consumers: inbox, bot, AI turns, expiries (BullMQ)
  wa-gateway   Baileys sessions, sends, media download
packages/
  config       env validation, logger with secret redaction, health helpers
  db           Drizzle schema, migrations, tenant isolation (RLS), every domain rule
  shared       queue names, zod job schemas, realtime events
  bot-engine   flow execution, AI prompt and tools (pure)
  ai           model provider client, tool loop, SSRF guard, web tools
  channel      placeholder (Baileys lives only in apps/wa-gateway)
  ui           placeholder (panel components live in apps/web)
e2e/           browser tests (Playwright)
docs/          architecture, decisions index, patterns, side-effects checklist
```

Coding agents start at [AGENTS.md](AGENTS.md). Specs and decisions: `.specs/STATE.md` and
`.specs/features/<feature>/plan.md`.

## Develop

Requires Node 22+, pnpm 10 and Docker.

```sh
pnpm install
cp .env.example .env
pnpm infra:up      # Postgres 17, Redis 7, SeaweedFS (S3) on 127.0.0.1
pnpm dev           # web :3000, api :3001, worker :3002, wa-gateway :3003
pnpm verify        # lint, typecheck, tests, build: run before every push
```

Tests need the dev infrastructure running (`pnpm infra:up`).

Browser end-to-end tests (Playwright, Chromium, desktop and phone sizes) run with `pnpm e2e`. They
build the api and web, start their own Postgres, Redis and S3 in the compose project
`superbaileys-e2e` (never the dev one, never `.env`), seed a test agency and remove everything when
they end. `E2E_SKIP_BUILD=1 pnpm e2e` reuses the last build; extra arguments go to `playwright test`
(for example `pnpm e2e -g "contact panel"`).

## Install (self-hosted)

```sh
cp .env.example .env   # change every CHANGE ME value; set SUPERADMIN_EMAIL/PASSWORD
docker compose up -d --build
```

The api applies migrations, creates the restricted database role `superbaileys_app` and the first
super-admin on boot. In production every example secret is refused. Only web is published, on host
port `WEB_PORT` (default 3000): browsers reach the api through the web app's `/api/*` proxy. Put a TLS
reverse proxy in front of it and let it set `X-Forwarded-Proto: https`, so the session cookie is `Secure`.

## Continuous deployment (Coolify)

Production runs on Coolify as five resources (AD-030), because Coolify's Docker Compose build pack
stops and removes every container of a compose app before it starts the new ones: one stack would
take the whole panel down on each deploy.

| Coolify resource                                            | What                                             | Deploy                                                          |
| ----------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `superbaileys` (Docker Compose, `/infra/coolify/infra.yml`) | Postgres, Redis, S3 and their volumes            | by hand, only when that file changes (every container restarts) |
| `superbaileys-api` (Dockerfile, target `api`)               | api, migrations on boot                          | CI, rolling update                                              |
| `superbaileys-web` (Dockerfile, target `web`)               | panel and `/api` proxy; holds the public domains | CI, rolling update                                              |
| `superbaileys-wa-gateway` (Dockerfile, target `wa-gateway`) | Baileys sessions                                 | CI, rolling update                                              |
| `superbaileys-worker` (Dockerfile, target `worker`)         | queue consumers                                  | CI, stops before the new one starts                             |

- Rolling update: Coolify starts the new container, waits for its healthcheck (`node /healthcheck.mjs`,
  set in each app's Health Check as a command), lets the proxy send it traffic, then sends SIGTERM to
  the old one (30 s grace). The api first ends its live event streams, so browsers reconnect to the
  new container and refetch. Two gateways overlap for a few seconds, but a number only runs under its
  Redis lock (AD-009), so WhatsApp never sees two sessions; the old gateway frees its locks and the new
  one takes the numbers at once, without QR. The worker never overlaps (AD-013); jobs wait in Redis.
- Migrations run while the previous release still serves: keep them backward compatible (add first,
  remove in a later release).
- Network: every resource is on the Coolify destination `superbaileys` (a Docker network of its own),
  where the apps reach `postgres`, `redis`, `s3` and `api` (the api app's network alias). Apps on it
  need no published port; only web has domains.
- Secrets: Coolify environment shared variables of SuperBaileys / production (`APP_SECRET`,
  `APP_DB_PASSWORD`, `DATABASE_URL`, `DATABASE_OWNER_URL`, `REDIS_URL`, `S3_ACCESS_KEY`,
  `S3_SECRET_KEY`), referenced by the apps as `{{environment.NAME}}`. They hold the values of the infra
  stack's magic variables (`SERVICE_HEX_*`), which Postgres, Redis and S3 still use. Changing
  `APP_SECRET` forces every WhatsApp number to be linked again.
- The infra app keeps "Preserve repository during deployment" on, because the S3 service bind-mounts
  `infra/seaweedfs-entrypoint.sh` from the repository.
- Leave Coolify's own automatic deploy off (no GitHub App webhook), so a push never deploys before
  CI passes.
- CI: every push to `main` runs the `ci` workflow; after `verify` passes, the `deploy` job runs
  `infra/coolify/deploy.sh`: api first (it waits for that deployment to finish), then web, worker and
  wa-gateway. The app uuids are in `ci.yml`. GitHub repository settings: variable `DEVOPS_URL` (the
  panel's base URL) and secret `DEVOPS_TOKEN` (Coolify: Keys & Tokens, API Tokens, with the `deploy`
  and `read` permissions; without `read` the order is not enforced). Without them the job skips with a
  notice.
- `/docker-compose.yml` stays the all-in-one install for a plain Docker host.

## Agency domain (white-label)

Each agency's master sets the app name, a main colour and a logo in **Equipe > Marca**; the panel,
the login, the page title and the favicon follow them. The super-admin can also give an agency its
own domain (for example `painel.agenciasol.com.br`): the login page there shows the agency's brand,
only that agency's people can log in there, and invite links get a second copy on that domain.

The panel does not provision domains yet. For each agency domain, the operator:

1. **Admin > Agências > Editar > Domínio próprio**: enter the host only (no `https://`, no path)
   and save. You cannot use the host you are on now; the main host never belongs to an agency.
2. **DNS (the agency does this, in its own DNS)**: an `A` record from the domain to the server's
   public IP, or a `CNAME` to a host of yours that is **DNS-only**. Never point a CNAME at a
   Cloudflare-proxied (orange cloud) host of another Cloudflare account: Cloudflare answers
   error 1014 "CNAME Cross-User Banned".
   For the production instance, the DNS-only target (an `A` record such as
   `clientes.criadordetecnologia.com.br` to the server IP, grey cloud) lives in Renato's Cloudflare
   account: ask Renato to create it before the first agency domain, then agencies CNAME to it.
3. **Coolify**: in the `superbaileys-web` application's **Domains**, add `https://<domain>`
   next to the existing ones (comma separated). Let's Encrypt validates over HTTP, so the DNS of
   step 2 must already resolve and ports 80/443 must be open.
4. **Redeploy**: Coolify applies domains only when the web app is deployed. Run the `ci` workflow
   by hand (Actions > ci > Run workflow on `main`) once `main` is green, so the `deploy` job
   deploys a tested commit; do not press Coolify's own Deploy button. The panel stays up (rolling
   update) and WhatsApp numbers move to the new gateway by themselves, without QR.
5. Open `https://<domain>/login`: it should show the agency's logo and name.

Removing the domain in Admin stops the pin at once; remove it from Coolify at the next deploy.

## Tenant isolation

Every table under `agencies` carries `agency_id` and has forced row level security; company-scoped
tables also carry `company_id`. Runtime code reaches them only through
`withTenant(db, { agencyId, companyIds }, fn)`. A test fails if a new table misses the policies
(see AD-003 in `.specs/STATE.md`).

## WhatsApp numbers (Baileys gateway)

`apps/wa-gateway` runs every linked number with [Baileys](https://www.npmjs.com/package/baileys)
(pinned at 7.2.4). Credentials live encrypted in Postgres (`wa_auth_keys`); one gateway holds a
number at a time (Redis lock); dropped connections reconnect with backoff (1, 2, 4 ... 30 s)
without a new QR. The gateway only translates WhatsApp into queue events (`wa-inbound`,
`wa-message-update`, `wa-session-status`) and queued sends into WhatsApp; the worker applies them.

Until the panel has these screens, operators link numbers with the `wa` CLI. In development run
`pnpm wa <command>`; in a compose install run
`docker compose exec api node dist/cli/wa.js <command>`.

| Command                                                                      | What it does                                                                     |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `seed`                                                                       | creates a dev agency and company (development only)                              |
| `add --company <id> --label <text>`                                          | registers a number for a company, prints its id                                  |
| `connect <numberId> [--timeout 180]`                                         | starts the session, prints the QR in the terminal, waits for `connected <phone>` |
| `pair <numberId> --phone <digits>`                                           | links with an 8-character pairing code instead of the QR                         |
| `send <numberId> --to <digits or jid> --text <text> [--quote <waMessageId>]` | queues a text                                                                    |
| `stop <numberId>`                                                            | ends the session and keeps the credentials (`connect` resumes without QR)        |
| `logout <numberId>`                                                          | unlinks the device and deletes its credentials                                   |
| `list [--problems]`                                                          | lists numbers, or only those someone must look at                                |

Exit codes: `0` ok, `1` invalid input or unknown number, `2` timed out or the link failed.

> **Changing `APP_SECRET` unlinks every number.** Credentials are encrypted with a key derived from
> it; after a change each number shows `disconnected (auth_unreadable)` and must be linked again:
> run `logout <numberId>` (deletes the unreadable credentials), then `connect` or `pair`.

> **`WA_SEND_PER_MINUTE` (default 20) protects numbers against bans.** WhatsApp bans numbers that
> send in bulk, and Baileys is not an official API. Do not raise it. There is no bulk-send command.

Sends happen at most once: a message interrupted mid-send is reported `failed`
(`send_interrupted`) and never resent automatically; a message still waiting 24 hours after it was
queued is reported `failed` (`expired`).

### Go-live check with a real phone

The automated tests drive the gateway with a fake socket; nothing in CI talks to WhatsApp. Before
linking any client's number, and after every Baileys upgrade, run this on a test number:

1. `pnpm wa seed`, `pnpm wa add --company <id> --label teste`, `pnpm wa connect <numberId>`, scan
   the QR with WhatsApp > Linked devices; the CLI prints `connected <phone>`.
2. From another phone, send a text to the number; the worker log shows a `processed` line for
   queue `wa-inbound` with the message id, and `pnpm wa list` shows the number with a recent
   `msg=` time.
3. `pnpm wa send <numberId> --to <other phone> --text "teste"`; the other phone receives it once.
4. Restart the gateway (`docker compose restart wa-gateway`, or stop and start `pnpm dev`); the
   number returns to `connected` without a new QR.
5. Media (04-inbox-media): from the other phone send a photo, a voice note and a PDF; in the panel
   each shows within a minute (photo inline, voice note plays, PDF downloads). Reply from the panel
   with an image, a PDF and a recorded voice note; the other phone receives the image and the PDF,
   and the voice note plays there as a voice note (waveform icon, not a file).
6. Read receipts (07-read-receipts): the phone of the test number must have "Read receipts" on
   (WhatsApp > Settings > Privacy). From the other phone send a text; in the panel take the
   conversation, check "Marcar como lida" and keep it open: within a minute the other phone shows
   the message with blue ticks. Close and open the conversation again: nothing changes there.
   Uncheck the box, send another text from the other phone, open the conversation: its ticks stay
   grey. Reply from the panel: they still stay grey.
7. Bot (11-bot): in **Bots**, create an agent, keep its starter flow, tick **Ativo**, link the
   test number and save. From the other phone send "oi": within a minute the phone receives the
   welcome and the menu as one message, and the conversation shows under "Bot". Answer "1": the
   phone receives "Certo, já vou chamar um atendente." and the conversation moves to "Aguardando"
   with a "Resumo do bot" note. Then, on a WhatsApp Business test number, turn on the app's
   greeting message (Business tools > Greeting message), write from a third phone, and check
   whether the greeting ends the bot's run ("Bot ... saiu: atendente assumiu" in the history). If
   it does, the README and the number link warning are right and stay; report it so the rule can
   ignore those auto-replies.

## Shared inbox

Agents log in at `/login` (e-mail and password; 10 failed attempts per address and e-mail, or 30 per
e-mail, lock that login for 15 minutes; sessions last 30 days). `/` lists the WhatsApp conversations
of every company the user works in, live: take a conversation ("Assumir") or reply to take it,
transfer it, hand it back ("Devolver"), resolve it, leave internal notes. A new customer message
reopens a resolved conversation. Customers' messages turn blue (read) on WhatsApp only while the
person a conversation is assigned to keeps "Marcar como lida" checked and has it open on screen;
the choice is per person and starts unchecked, and replying never marks anything read. `/numbers` shows each number's status; company admins add numbers
and link them by QR there.

Media: the gateway downloads every received image, audio, video, document and sticker into the S3
bucket as it arrives (up to `WA_MEDIA_MAX_MB`, default 64 MB; larger files show "Mídia
indisponível"); a file still not downloaded after 24 h is marked unavailable. Images show inline,
audio and video play in the conversation, documents download; files are served only through the
api to users who can see the conversation. Agents attach an image, a document or an audio file (up
to 16 MB, with a caption for images and documents) or record a voice note with the microphone
button; the api converts voice notes to OGG/Opus with ffmpeg (installed in the api image) and also
serves audio as MP4 to browsers that cannot play Ogg.

Until the panel has account screens, operators create agencies, companies and users with the
`accounts` CLI (`pnpm accounts <command>` in development,
`docker compose exec api node dist/cli/accounts.js <command>` in a compose install):

| Command                                                          | What it does                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------- |
| `agency add --name <text> --slug <slug>`                         | creates an agency, prints its id                         |
| `company add --agency <id> --name <text>`                        | creates a company in the agency                          |
| `user add --email <e-mail> --name <text> [--password-stdin]`     | creates a user; prints a generated password once         |
| `user password --email <e-mail> [--password-stdin]`              | sets a new password and ends the user's sessions         |
| `member add --company <id> --email <e-mail> --role agent\|admin` | gives access to a company (repeat to change the role)    |
| `master add --agency <id> --email <e-mail>`                      | makes the user master of the agency (sees every company) |

## AI providers (connections and AI agents)

Agency masters add the agency's AI providers in **Bots › Conexões de IA** (13-ai-agents, AD-034):
pick a preset (OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, LiteLLM, Ollama or any
OpenAI-compatible URL), paste the agency's key and press **Testar**. The key is stored encrypted with
`APP_SECRET` and only its last 4 characters are ever shown again. Each connection has a monthly token
limit per company (default 2,000,000; 0 blocks), and the same page shows this month's use by company.
Company admins then create **Agentes de IA** (model, instructions, temperature, maximum tokens) and
try them in the editor's **Testar** chat. In this version agents answer only there: the flow step
that hands a WhatsApp conversation to an agent is the next phase-2 feature.

Connections may only reach public addresses. To use a LiteLLM or Ollama running in this compose,
list its host name in `AI_PRIVATE_HOSTS` (e.g. `litellm,ollama`); nothing else on the internal
network is reachable.

Optional LiteLLM proxy, one key for many providers:

1. In `.env` set `LITELLM_MASTER_KEY` (starts with `sk-`), the provider keys you use
   (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) and `AI_PRIVATE_HOSTS=litellm`.
2. Copy `infra/litellm/config.example.yaml` to `infra/litellm/config.yaml`, list your models and set
   `LITELLM_CONFIG=./infra/litellm/config.yaml` (without it the example file is used).
3. `docker compose --profile ai up -d` starts `litellm` (port 4000, internal network only) next to
   the other services; restart the api once so it reads `AI_PRIVATE_HOSTS`.
4. In **Conexões de IA** add a "LiteLLM" connection (its base URL comes filled in as host `litellm`,
   port 4000, path `/v1`, over http) with `LITELLM_MASTER_KEY` as the key, and press **Testar**:
   it lists the `model_name`s of your config.

Without a database LiteLLM answers a wrong key with "O provedor recusou o pedido (400). No connected
db." rather than "A chave foi recusada": check `LITELLM_MASTER_KEY` when you see it.
