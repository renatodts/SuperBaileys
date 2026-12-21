# ![SuperBaileys — Shared WhatsApp inbox for agencies](docs/assets/superbaileys.svg)

<p align="center">
  <a href="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI status on main" src="https://github.com/renatodts/SuperBaileys/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE.md"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/License-Apache_2.0-17624e"></a>
  <a href="package.json"><img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-166549?logo=nodedotjs&amp;logoColor=white"></a>
  <a href="pnpm-lock.yaml"><img alt="pnpm 10" src="https://img.shields.io/badge/pnpm-10-985713?logo=pnpm&amp;logoColor=white"></a>
  <a href="apps/wa-gateway/package.json"><img alt="Baileys 7.2.4" src="https://img.shields.io/badge/Baileys-7.2.4-225668"></a>
  <a href="docker-compose.yml"><img alt="Self-hosted with Docker Compose" src="https://img.shields.io/badge/Docker-Compose-2366a2?logo=docker&amp;logoColor=white"></a>
</p>

**SuperBaileys** lets an agency handle WhatsApp conversations for multiple companies in one
self-hosted inbox. Agents can pick up a chat, update a contact and open a deal without leaving
the conversation. Each company controls who can see its customers and which numbers use bots.

[Features](#what-it-does) · [Self-host](#install-self-hosted) · [Development](#develop) · [Architecture](docs/architecture.md) · [Go-live checklist](#go-live-check-with-a-real-phone)

## What it does

![Illustrated example of a customer asking for a quote, an agent recording 40 guests and a deal moving to the proposal stage](docs/assets/workflow.svg)

| Workspace                                                 | What you can do                                                                                                  |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [Inbox](#shared-inbox) · `/`                              | Claim a chat, leave a private note, send a voice message, answer WhatsApp groups with @mentions or hand off.     |
| [Contacts](#crm-and-sales) · `/contacts`                  | Tag customers, define company-specific fields, review changes and preview CSV imports.                           |
| [Sales](#crm-and-sales) · `/sales`                        | Create deals from chats and track value, stage and owner on a Kanban board.                                      |
| [Bots](#bots-and-ai-agents) · `/bots`                     | Test a flow, add an optional AI step, hand the chat to a person with a summary and read bot reports.             |
| [Numbers](#whatsapp-numbers-baileys-gateway) · `/numbers` | Link a company number by QR code, monitor its connection and its history sync.                                   |
| [Team](#accounts-and-access) · `/team`                    | Manage companies, invite teammates, review the audit log and set the [agency brand](#agency-domain-white-label). |
| [Admin](#accounts-and-access) · `/admin`                  | Create agencies, set limits and configure installation-wide AI tools as a super-admin.                           |

## Install (self-hosted)

From the repository root, create a configuration file for a new Docker Compose installation.

```sh
cp .env.example .env
```

In **`.env`**, replace every value marked `CHANGE ME` before starting. Leave the
[template](.env.example) unchanged.
Use a random `APP_SECRET` of at least 32 characters and keep a secure backup. Changing it makes
stored WhatsApp credentials and AI provider keys unreadable. Production rejects example secrets.

```sh
docker compose up -d --build
docker compose logs api
```

The API runs migrations and creates the restricted database role `superbaileys_app` on boot.
Only the web service publishes a host port (`WEB_PORT`, default `3000`). It proxies `/api/*`
to the API. For public access, terminate TLS at a reverse proxy and set `X-Forwarded-Proto: https`
so the session cookie is `Secure`.

### First conversation

1. Open [the setup page](http://localhost:3000/setup) on the host and enter the latest one-time
   code from the API's `first-install` log line and your company's name. Setup creates the
   installation's default agency and company with that name and makes you their master and
   company admin, then opens the inbox. Invite teammates in **Team → People**; add more companies
   in **Team → Companies**.
2. To serve a client agency, use **Admin → Agencies → Add agency** and share the invitation link
   with its first master, or choose to be its master yourself (no invitation).
   Alternatively to step 1, set `SUPERADMIN_EMAIL` and `SUPERADMIN_PASSWORD` (at least 12
   characters) before first boot and sign in at `/login`: that path creates no agency, so create
   one this way as its master.
3. As a company admin, open **Numbers**, add a test number and scan the QR code from WhatsApp's
   **Linked devices** screen. Send a message from another phone and open **Inbox** to reply.

Run the [real-phone checks](#go-live-check-with-a-real-phone) before connecting a client number.
For managed deployments, see [Coolify](#continuous-deployment-coolify) and [custom domains](#agency-domain-white-label).

## Reference

| Task              | Guide                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Support and sales | [Inbox and media](#shared-inbox) · [Contacts and deals](#crm-and-sales)                                                                                |
| Automation        | [Flows and handoffs](#bots-and-ai-agents) · [AI connections and LiteLLM](#ai-providers-connections-and-ai-agents)                                      |
| Administration    | [Roles and invitations](#accounts-and-access) · [Branding and DNS](#agency-domain-white-label)                                                         |
| Operations        | [Gateway and CLI](#whatsapp-numbers-baileys-gateway) · [Phone checks](#go-live-check-with-a-real-phone) · [Deployment](#continuous-deployment-coolify) |
| Engineering       | [Development](#develop) · [Repository layout](#layout) · [Tenant isolation](#tenant-isolation) · [Decisions](docs/decisions.md)                        |

## Shared inbox

Sign in at `/login` to see live conversations across your assigned companies. Choose **Take ownership**
or reply to take a conversation. You can transfer it, return it to the queue with **Return to queue**,
leave a private note or resolve it. A new customer message reopens a resolved conversation.

**Read receipts are opt-in for each agent.** WhatsApp shows blue ticks only while the assigned
agent has the conversation open with **Mark as read** enabled. Replying alone leaves the
read status unchanged.

**WhatsApp groups** the number is in show under **Groups**, with the author of each message and a
side panel listing the participants. A group moves to the waiting queue only when a message
mentions the business, mentions everyone or replies to one of your messages. Type `@` to mention a
participant, or pick **Everyone** to notify the whole group. Group photos and stickers show at
once; other group files download when an agent clicks the download button.

**Bots in groups** are off until a company admin picks a flow in the group's side panel (**Bot in
the group**), optionally with keywords and a list of who may or may not call it. The flow then
answers whoever mentions the number (or writes a keyword), quoting their message, and follows only
that person until the flow ends. It stays quiet while an agent has the group, for two hours after
an agent or the phone wrote there, and past its limits (6 runs and 20 bot messages per group per
hour). In groups a flow never reads or saves CRM data.

<details>
<summary>Session limits, attachments and voice notes</summary>

Sessions last 30 days. Ten failed attempts per address and email, or 30 per email, lock that
login for 15 minutes.

The gateway stores incoming images, audio, videos, documents and stickers in S3. Files above
`WA_MEDIA_MAX_MB` (64 MB by default) and downloads still pending after 24 hours appear as
unavailable. The API checks access to the conversation before serving media. Images display
inline, audio and video play in the chat, and documents are available for download.

Agents can attach images, documents and audio up to 16 MB, add captions to images and documents,
or record a voice note. The API uses FFmpeg to convert voice notes to Ogg/Opus and serves MP4
audio to browsers without Ogg support.

</details>

## CRM and sales

**Contacts** creates a customer record for each company when the first message arrives. Agents
can also add contacts manually or preview a CSV import before applying it. Matching records are
updated in place. Open the contact beside a chat to edit the name, phone number, tags and custom
fields (text, number, date or list). The history records each change.
See [contact rules](packages/db/src/contacts.ts) and AD-028.

**Sales** tracks deals on a Kanban board. The default stages are New, Qualification, Proposal
and Negotiation. Each company can edit its stages. Create a deal from the conversation header,
assign an owner and enter a value in BRL. Each deal keeps its contact, optional conversation,
change history and reason for winning or losing.
See [deal rules](packages/db/src/deals.ts) and AD-029.

## Bots and AI agents

Bots are optional. A bot can reply until a person takes ownership of the conversation.

- **Flows** (`/bots`) combine messages, menus, questions, conditions, tags, handoffs and end steps.
  Each flow opens as a board of blocks and arrows (AD-063): drag a block from the palette (or click
  it), drag an output's handle to the next block, select a block to edit it in the side panel, and
  "Organizar" lays the board out again. Block positions are saved with the flow. "Testar" lights
  the blocks and arrows the test conversation passed. A company admin can save answers to contact fields, test a flow, set business hours and entry
  conditions, and assign one bot per number. A handoff leaves a private summary for the team.
  Disable bots for a contact or just the current chat in the contact panel (AD-032, AD-033).
  A first message that already asks for a person (the flow's handoff words) gets only the handoff
  reply. After a run ends, the bot waits the agent's **Voltar a atender depois de** hours (default
  12) before it answers that conversation again, and never starts more than 3 runs a day in one
  conversation (AD-050).
- **Simular atendente** (per flow, off by default, AD-059) makes the bot answer like a person:
  each reply waits a random time between the flow's **Esperar de** and **até** seconds (1 to 120),
  shows "typing…" on the customer's phone for a time that fits the text, and a turn with several
  texts arrives as separate messages. The panel shows each planned reply with "Bot aguardando" or
  "Bot digitando…"; when a person takes, moves or answers the conversation, or the bot is switched
  off, the planned replies are not sent. It covers the flow's AI chat answers and group bots too;
  Testar answers at once.
- **Reports** (`/bots/reports`, AD-050) show, per flow and period (last 7, 30 or 90 days or
  custom dates, in the company's time zone), how many runs each flow had, finished, handed off,
  ended without an answer or with an error, lost to an attendant or were interrupted. Group by
  the flow a run started in or the flow it ended in after bridges; open a row for its end reasons.
- **AI chat** gives an agent a goal and a set of routes. The agent can continue the current
  flow, switch flows, hand the chat to a person or return no decision. Only the worker calls
  the model (AD-036).
- **[AI agents and connections](#ai-providers-connections-and-ai-agents)** let admins configure
  tools for selected contact fields and tags, deal creation and movement, time, calculations,
  page retrieval and web search. Skills load company or global instructions on demand (AD-038).
  The **Internal note** tool lets an agent leave the team a note in the chat, signed with the AI
  agent and the flow (at most one per reply and 3 per run). Contact fields and tags
  that the AI fills on its own can be switched off for one contact in the contact panel, or for a
  whole company on the AI agents tab; the bot keeps answering either way (AD-051).
- **MCP servers** (`/bots/mcp`, AD-052) connect AI agents to the company's other systems
  (stock, schedule, orders) through remote MCP servers (Streamable HTTP). A company admin adds
  the server's `https://` address and optional headers (stored encrypted, shown only by their
  last 4 characters), discovers its tools and ticks them per agent on the agent page. Tools the
  server marks read-only run for real in Testar; the others are only described there. In a real
  conversation a tool that may change something is recorded before the call and never repeated
  with the same arguments in that run. Groups never get MCP tools.
- **Knowledge base** (`/bots/knowledge`, AD-053) holds a company's documents for its AI agents:
  pasted text (up to 200,000 characters), a PDF with selectable text (up to 10 MB; scanned PDFs
  have no text to read) or one public web page, which **Atualizar** reads again. A company admin
  or a master manages them; each company has up to 200 documents and 2,000,000 characters. An
  agent with the default tool **Buscar na base** searches them (Portuguese full-text search, the 5
  best passages) in real conversations, groups included, and in Testar. Anything in the base can
  be quoted to customers, so keep internal information out of it. Nothing is sent to an AI
  provider while documents are stored or searched.
- **Admin → AI** lets the super-admin control default tools and search limits. Web search stays
  off until a provider is configured. Choose Tavily or a self-hosted SearXNG instance and set
  daily limits per company and monthly limits per installation.
  It also publishes global MCP servers (any address the guard allows, `AI_PRIVATE_HOSTS`
  included) with a daily call limit per company (default 200, 0 blocks). Agency masters can hide
  a global MCP server or global skill for their whole agency on its list, and a default tool on
  Bots › AI connections.
- **Transcription** (`/bots/transcription`, AD-046) turns a company's received and sent voice
  notes into text under the player, and AI agents read that text instead of an audio placeholder.
  It is off until a company admin turns it on and picks one of the agency's AI connections that
  serves transcription (OpenAI, Groq, Mistral AI, Cloudflare Workers AI, LiteLLM or an
  OpenAI-compatible server) and a model (for example `whisper-large-v3-turbo` on Groq,
  `voxtral-mini-latest` on Mistral AI, AD-055, or `@cf/openai/whisper-large-v3-turbo` on
  Cloudflare, AD-058; the worker converts audio to MP3 for Mistral and Cloudflare, AD-056). Audios go to that provider; nothing
  else is contacted. Each connection has a monthly limit of audio minutes per company (default
  300; 0 blocks). Synced history is transcribed only when someone presses **Transcribe** on it.
  The worker reads audios from S3, so it needs the same `S3_*` variables as the gateway; without
  them it still boots and logs a warning, and every transcription fails as not stored.
  Choosing **None** as the connection clears the company's choice; a connection that only
  switched-off companies picked can be deleted, and their choice is cleared with it; an archived
  company that picked it must be unarchived first (AD-061).

Before enabling a bot on a client number, run step 7 of the [go-live check](#go-live-check-with-a-real-phone).

## AI providers (connections and AI agents)

Agency masters add the agency's AI providers in **Bots › AI connections** (13-ai-agents, AD-034):
pick a preset (OpenAI, Anthropic, Google Gemini, OpenRouter, Groq, Mistral AI, Cloudflare Workers
AI, LiteLLM, Ollama or any OpenAI-compatible URL), paste the agency's key and press **Test**. The key is stored encrypted with
`APP_SECRET` and only its last 4 characters are ever shown again. Each connection has a monthly token
limit per company (default 2,000,000; 0 blocks), and the same page shows this month's use by company.
Company admins then create **AI agents** (model, instructions, temperature, maximum tokens) and
try them in the editor's **Test** chat. A flow's **AI chat** step hands a WhatsApp
conversation to an agent ([Bots and AI agents](#bots-and-ai-agents)).
A connection that an AI agent or a company's switched-on transcription still uses cannot be
deleted: the panel names them, so the master knows what to change first (AD-061).
A connection's preset cannot be changed later: a Mistral connection created as a custom URL must be
created again with the Mistral AI preset to get its transcription settings (AD-055). A Cloudflare
connection needs the account's address, `https://api.cloudflare.com/client/v4/accounts/<account
id>/ai/v1`, and an API token with Workers AI permission (AD-058). Cloudflare's free daily
allocation (about 214 audio minutes of Whisper a day) belongs to the agency's own Cloudflare
account and is shared by every company using that connection; SuperBaileys does not guarantee it.
Mistral answers keys of accounts without a paid plan or credits with 402. Free provider
plans (Groq's free tier, Cloudflare's daily allocation) have low rate limits and may use what they receive
under their own terms; customer voice notes and messages are personal data, so choosing such a
plan is the agency's call.

Connections may only reach public addresses. To use a LiteLLM or Ollama running in this Compose stack,
list its host name in `AI_PRIVATE_HOSTS` (e.g. `litellm,ollama`); nothing else on the internal
network is reachable.

<details>
<summary>Configure the optional LiteLLM proxy</summary>

1. In `.env` set `LITELLM_MASTER_KEY` (starts with `sk-`), the provider keys you use
   (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) and `AI_PRIVATE_HOSTS=litellm`.
2. Copy `infra/litellm/config.example.yaml` to `infra/litellm/config.yaml`, list your models and set
   `LITELLM_CONFIG=./infra/litellm/config.yaml` (without it the example file is used).
3. `docker compose --profile ai up -d` starts `litellm` (port 4000, internal network only) next to
   the other services; restart the api once so it reads `AI_PRIVATE_HOSTS`.
4. In **AI connections** add a "LiteLLM" connection (its base URL comes filled in as host `litellm`,
   port 4000, path `/v1`, over http) with `LITELLM_MASTER_KEY` as the key, and press **Test**:
   it lists the `model_name`s of your config.

When LiteLLM runs without a database, a wrong key can return HTTP 400 with
`No connected db.` Check `LITELLM_MASTER_KEY` if you see that response.

</details>

## Accounts and access

| Role          | Scope                                                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Super-admin   | Runs the installation, creates agencies manually and sets company, number and user limits. There is no billing module. |
| Agency master | Sees every company in the agency and manages people, branding and AI connections.                                      |
| Company admin | Manages the assigned company, its agents, WhatsApp numbers and bots.                                                   |
| Agent         | Handles conversations for the companies they belong to.                                                                |

Use **Team → Invitations** for invitations and **Audit log** for the history of account and
configuration changes. People can change their password at `/profile` (ten wrong current
passwords in a session lock the change for 15 minutes). A master or super-admin can generate a
password reset link. A company admin can step down to agent or leave a company in **Team → People**
while another admin of that company stays. An invitation into a blocked agency or an archived
company cannot be accepted until the agency or company is active again; the link stays valid.
The installation's default agency and company (made by setup, or the only ones when an older
install upgraded) are listed first with a "main" badge. While there is only one agency or one
company, Admin and Team show it as a single card. When setup runs on an install that already has
a default agency (an older install upgraded with exactly one agency), it makes the super-admin its
master instead of creating a new one; agencies created with the CLI are never marked as default.

<details>
<summary>Manage accounts from the command line</summary>

The `accounts` CLI handles provisioning from a terminal, on the owner connection, calling the same rules
(`pnpm accounts <command>` in development,
`docker compose exec api node dist/cli/accounts.js <command>` in a compose install):

| Command                                                          | What it does                                             |
| ---------------------------------------------------------------- | -------------------------------------------------------- |
| `agency add --name <text> --slug <slug>`                         | creates an agency, prints its id                         |
| `company add --agency <id> --name <text>`                        | creates a company in the agency                          |
| `user add --email <e-mail> --name <text> [--password-stdin]`     | creates a user; prints a generated password once         |
| `user password --email <e-mail> [--password-stdin]`              | sets a new password and ends the user's sessions         |
| `member add --company <id> --email <e-mail> --role agent\|admin` | gives access to a company (repeat to change the role)    |
| `master add --agency <id> --email <e-mail>`                      | makes the user master of the agency (sees every company) |

</details>

## Agency domain (white-label)

Each agency's master sets the app name, a main colour and a logo in **Team → Branding**; the panel,
the login, the page title and the favicon follow them. The super-admin can also give an agency its
own domain (for example `panel.agency.example.com`): the login page there shows the agency's brand,
only that agency's people can log in there, and invite links get a second copy on that domain.

<details>
<summary>Configure a custom domain in DNS and Coolify</summary>

The panel does not provision domains yet. For each agency domain, the operator:

1. **Admin → Agencies → Edit → Custom domain**: enter the host only (no `https://`, no path)
   and save. You cannot use the host you are on now; the main host never belongs to an agency.
2. **DNS (the agency does this, in its own DNS)**: an `A` record from the domain to the server's
   public IP, or a `CNAME` to a host of yours that is **DNS-only**. Never point a CNAME at a
   Cloudflare-proxied (orange cloud) host of another Cloudflare account: Cloudflare answers
   error 1014 "CNAME Cross-User Banned".
   Before onboarding the first domain, have the deployment owner create a DNS-only target
   such as `clients.example.com` pointing to the server. Each agency can then use that target.
3. **Coolify**: in the `superbaileys-web` application's **Domains**, add `https://<domain>`
   next to the existing ones (comma separated). Let's Encrypt validates over HTTP, so the DNS of
   step 2 must already resolve and ports 80/443 must be open.
4. **Redeploy**: Coolify applies domains only when the web app is deployed. Run the `ci` workflow
   by hand (Actions > ci > Run workflow on `main`) once `main` is green, so the `deploy` job
   deploys a tested commit; do not press Coolify's own Deploy button. The panel stays up (rolling
   update) and WhatsApp numbers move to the new gateway by themselves, without QR.
5. Open `https://<domain>/login`: it should show the agency's logo and name.

Removing the domain in Admin stops the pin at once; remove it from Coolify at the next deploy.

</details>

## WhatsApp numbers (Baileys gateway)

`apps/wa-gateway` runs every linked number with [Baileys](https://www.npmjs.com/package/baileys)
(pinned at 7.2.4). Credentials live encrypted in Postgres (`wa_auth_keys`); one gateway holds a
number at a time (Redis lock); dropped connections reconnect with backoff (1, 2, 4 ... 30 s)
without a new QR. The gateway only translates WhatsApp into queue events (`wa-inbound`,
`wa-message-update`, `wa-session-status`) and queued sends into WhatsApp; the worker applies them.

Company admins add and link numbers in **Numbers** (`/numbers`). Operators can do the same from a
terminal with the `wa` CLI (used by the go-live check below). In development run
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

> **Keep `WA_SEND_PER_MINUTE` at its default of 20.** Rate limiting cannot guarantee that
> WhatsApp will allow an account to stay connected. There is no bulk-send command.

History (AD-045): the first link stores the conversations WhatsApp pushes, each with its last
`WA_HISTORY_PER_CHAT` (30) messages. Older messages are asked on demand, when an attendant scrolls
to the top of a conversation or an admin presses "recent history" on the number, at most one
request every `WA_HISTORY_INTERVAL_S` (15) seconds and `WA_HISTORY_PER_HOUR` (40) an hour per
number (the admin button at most half of it); a request waits `WA_HISTORY_TIMEOUT_S` (45) seconds
for the phone. Keep these defaults: the full history sync stays off on purpose. The Numbers page
shows each number's sync (AD-047): whether it is running, waiting for the hourly cap (and when it
resumes), paused while the number is disconnected, or done; the conversations and messages history
brought; requests used in the last hour; and conversations the phone did not answer in the last 24 h.

Sends happen at most once: a message interrupted mid-send is reported `failed`
(`send_interrupted`) and never resent automatically; a message still waiting 24 hours after it was
queued is reported `failed` (`expired`).

### Go-live check with a real phone

The automated tests drive the gateway with a fake socket; nothing in CI talks to WhatsApp. Before
linking any client's number, and after every Baileys upgrade, run this on a test number:

1. In development, run `pnpm wa seed`, then `pnpm wa add --company <id> --label test` and
   `pnpm wa connect <numberId>`. Scan the QR with WhatsApp → Linked devices and wait for
   `connected <phone>`. On a Compose installation, use an existing test company and the CLI
   prefix above in place of `pnpm wa` for this checklist. The seed command is development-only.
2. From another phone, send a text to the number; the worker log shows a `processed` line for
   queue `wa-inbound` with the message id, and `pnpm wa list` shows the number with a recent
   `msg=` time.
3. `pnpm wa send <numberId> --to <other phone> --text "test"`; the other phone receives it once.
4. Restart the gateway (`docker compose restart wa-gateway`, or stop and start `pnpm dev`); the
   number returns to `connected` without a new QR.
5. Media (04-inbox-media): from the other phone send a photo, a voice note and a PDF; in the panel
   each shows within a minute (photo inline, voice note plays, PDF downloads). Reply from the panel
   with an image, a PDF and a recorded voice note; the other phone receives the image and the PDF,
   and the voice note plays there as a voice note (waveform icon, not a file).
6. Read receipts (07-read-receipts): the phone of the test number must have "Read receipts" on
   (WhatsApp > Settings > Privacy). From the other phone send a text; in the panel take the
   conversation, check "Mark as read" and keep it open: within a minute the other phone shows
   the message with blue ticks. Close and open the conversation again: nothing changes there.
   Uncheck the box, send another text from the other phone, open the conversation: its ticks stay
   grey. Reply from the panel: they still stay grey.
7. In **Bots**, create a bot with the starter flow, enable it, link the test number and save.
   Send “Hi” from the other phone. Within a minute, the welcome and menu should arrive together
   and the chat should appear in the bot queue. Reply with `1`. Confirm that the bot acknowledges
   the handoff, moves the chat to the waiting queue and leaves a private summary. On a WhatsApp
   Business test number, enable the greeting message under **Business tools** and write from a
   third phone. Check the history for an unexpected agent takeover. If the automatic greeting
   ends the flow, report it and repeat the test with greetings off. From a phone that has not
   written yet, send “quero falar com um atendente” as the first message: only “Certo, vou chamar
   um atendente.” arrives, with no welcome or menu, and the chat waits for a person (AD-050).
8. Groups (24-wa-groups): add the test number and the other phone to a new WhatsApp group. Within
   a minute the group shows under **Groups** in the inbox with its name and participant count.
   Send a text from the other phone without mentioning the business: it appears with the author's
   name and the conversation stays resolved. Mention the business number: the group moves to the
   waiting queue. Reply from the panel quoting that message and mentioning the other person with
   `@`: on the phone the quote shows its author and the mention is highlighted. Send a photo from
   the phone: it shows in the panel within a minute. Send a PDF: the panel offers a download
   button and shows it after a click. Remove the test
   number from the group: replies are blocked with a notice, notes still work.
9. Group bots (25-group-bots): in the group's panel pick an active flow under the bot section.
   Mention the business number from the other phone: within a minute the flow's first message
   arrives in the group quoting the mention. Answer its question without quoting: the bot goes on.
   From a third phone, mention the number while the bot is talking: the bot does not answer it,
   and when the flow ends the group is in the waiting queue. Take the group in the panel and
   mention the number again: the bot stays quiet.
10. History (26-history-sync): link a test number whose phone already has conversations. Within a
    few minutes the inbox lists them, resolved, each with its recent messages; a chat where the
    other phone wrote in the last 24 hours and nobody answered is waiting. Open a long
    conversation and scroll to its top: "Sincronizando…" shows and older messages appear
    within a minute; the other phone gets no blue ticks for them and no bot answers. Keep
    scrolling until the panel says there is nothing older, and note how many requests it took.
    Turn the phone's internet off and scroll up another conversation: after about a minute the
    panel offers to try again. Report how the phone answered when nothing older existed.
11. Simular atendente (43-bot-typing): turn it on in a flow linked to the test number with a wait
    of 10 to 15 seconds. Write from the other phone: for about 10 seconds nothing happens, then
    the chat shows "digitando…" (typing) for a few seconds and the bot's messages arrive one by
    one. The panel shows "Bot aguardando" and then "Bot digitando…" under each. Write again and
    click **Assumir** while the bot is waiting: its planned reply never arrives. Check that the
    business phone still gets notifications (the number never shows as online). Report whether
    "digitando…" showed on the customer's phone.

## Contributing

Every change goes through a pull request. Fork the repository, create a topic branch and
run `pnpm verify` locally. Open a PR with a summary of the change and how you tested it.
Target `main` by default. For stacked PRs, target the preceding branch in this repository
so reviewers see only the changes in that layer.

Every PR must pass `pr-checks` for its target branch. The job runs lint, type checks, unit tests,
CI script tests and documentation checks. After a merge into `main`, the full test suite, build
and browser tests must pass before deployment. The full workflow, stacked pull requests and the
branch protection rules are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Develop

Use Node.js 22+, pnpm 10 and Docker Compose. Install FFmpeg locally for audio conversion.
In a fresh checkout, run the following commands.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
pnpm infra:up
pnpm dev
```

The development stack starts PostgreSQL 17, Redis 7 and SeaweedFS (S3) on loopback.
Open [the panel](http://localhost:3000) and follow [first setup](#first-conversation) using the
API output in the development terminal. Keep the infrastructure running for tests.

| Command                                      | Purpose                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pnpm test:unit`                             | Run the unit suites used by pull requests without starting infrastructure.                    |
| `pnpm verify`                                | Run lint, type checks, tests, builds, CI script tests and documentation checks before a push. |
| `pnpm docs:check`                            | Check documentation links, headings, coverage and the decision index.                         |
| `pnpm --filter @superbaileys/<package> test` | Run one package's tests. Append a test file path to narrow the run.                           |
| `pnpm e2e`                                   | Run the browser suite at desktop and mobile sizes.                                            |
| `pnpm infra:down`                            | Stop the development infrastructure.                                                          |

<details>
<summary>Browser test infrastructure, filtering and failure artifacts</summary>

Browser end-to-end tests (Playwright, Chromium, desktop and phone sizes) run with `pnpm e2e`. They
build the api and web, start their own Postgres, Redis and S3 in the compose project
`superbaileys-e2e` (never the dev one, never `.env`), seed a test agency and remove everything when
they end. `E2E_SKIP_BUILD=1 pnpm e2e` reuses the last build; extra arguments go to `playwright test`
(for example `pnpm e2e -g "contact panel"`). CI runs them on every push to `main` in the `e2e` job;
the deploy waits for them, and a failed run keeps the screenshots and traces as the artifact
`e2e-results` for 7 days.

</details>

## Layout

The [architecture guide](docs/architecture.md) traces a message through the services, queues
and stores. Start with [AGENTS.md](AGENTS.md) for contribution instructions and
[the decision index](docs/decisions.md) for design constraints.

| Service                             | Local port | Responsibility                                                           |
| ----------------------------------- | ---------- | ------------------------------------------------------------------------ |
| [Web](apps/web)                     | 3000       | Next.js panel and same-origin API proxy                                  |
| [API](apps/api)                     | 3001       | Fastify REST endpoints, Server-Sent Events, migrations and operator CLIs |
| [Worker](apps/worker)               | 3002       | BullMQ consumers for inbox events, flows, AI turns and expirations       |
| [WhatsApp gateway](apps/wa-gateway) | 3003       | Baileys sessions, outbound messages and media downloads                  |

<details>
<summary>Shared packages and project directories</summary>

```text
packages/
  config       env validation, logger with secret redaction, health helpers
  db           Drizzle schema, migrations, tenant isolation (RLS), every domain rule
  shared       queue names, zod job schemas, realtime events
  bot-engine   flow execution, AI prompt and tools (pure)
  ai           model provider client, tool loop, SSRF guard, web tools
  channel      placeholder (Baileys lives only in apps/wa-gateway)
  ui           shared panel components (side drawer, swipe rules; AD-054)
e2e/           browser tests (Playwright)
docs/          architecture, decisions index, patterns, side-effects checklist
```

See [project state](.specs/STATE.md) and [feature plans](.specs/features) for implementation history.

</details>

## Tenant isolation

Every table under `agencies` carries `agency_id` and has forced row level security; company-scoped
tables also carry `company_id`. Runtime code reaches them only through
`withTenant(db, { agencyId, companyIds }, fn)`. A test fails if a new table misses the policies
(see AD-003 in `.specs/STATE.md`).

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

<details>
<summary>Rolling updates, network, secrets and CI configuration</summary>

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
- CI: every push to `main` runs the `ci` workflow; after `verify` and the browser tests (`e2e`) pass,
  the `deploy` job runs `infra/coolify/deploy.sh`, which deploys only the commit the run tested (when
  `main` has moved on before it starts, it stops, and the newer run deploys): api first (it waits for that deployment to finish), then web, worker and
  wa-gateway. The app uuids are in `ci.yml`. GitHub settings: variable `DEVOPS_URL` (the
  panel's base URL) and secret `DEVOPS_TOKEN`. Without them the job skips with a notice.
- The token (Coolify: Keys & Tokens, API Tokens): permissions `read`, `deploy` and `write` only, limited
  to the four resources `superbaileys-api`, `superbaileys-web`, `superbaileys-worker` and
  `superbaileys-wa-gateway` (uuids in `ci.yml`; never the infra app `superbaileys`). Without `read` the order is not enforced.
- Commit pinning (AD-049): before queueing an app the script sets its Git Commit SHA to the tested commit
  (the api first; the other three only after the api finished at it), so Coolify checks out exactly that
  commit and all four apps end on it, however many pushes follow. The apps stay pinned: **Redeploy in
  Coolify rebuilds the last tested commit, not the newest `main`**; to ship newer code, push to `main`.
  Without `write` the job warns and builds the head of `main` (AD-040) while every app's Git Commit SHA
  is `HEAD`, and fails red once an app is pinned, because a deploy would rebuild the old commit.
- Undo the pinning: in Coolify set Git Commit SHA back to `HEAD` on the four apps (Configuration,
  General, Git Source) before reverting the script; reverting the script alone keeps rebuilding the
  last pin.
- Run by hand without `EXPECTED_SHA`, the script pins nothing: each app builds its current Git Commit
  SHA (its last tested commit once pinned).
- `/docker-compose.yml` stays the all-in-one install for a plain Docker host.

</details>

## License

SuperBaileys is licensed under the [Apache License 2.0](LICENSE.md). You can use, modify and
distribute it, including commercially.

When redistributing SuperBaileys, include a copy of the license. If you distribute a modified
version, mark the files you changed and retain the applicable notices. Include the attribution
from [NOTICE](NOTICE) in your distribution as described in Section 4 of the license.

> SuperBaileys · Copyright 2026 Renato de Matos and the SuperBaileys contributors
>
> Original project: [github.com/renatodts/SuperBaileys](https://github.com/renatodts/SuperBaileys)

## Disclaimer

> [!CAUTION]
> **SuperBaileys is an independent project.** It is not affiliated with, authorized by, endorsed by,
> or otherwise officially connected to Meta, WhatsApp, or any of their subsidiaries or affiliates.
> The official WhatsApp website is [whatsapp.com](https://www.whatsapp.com/). The WhatsApp name,
> logos, and related trademarks belong to their respective owners.
>
> The maintainers of SuperBaileys do not condone any use that violates the
> [WhatsApp Terms of Service](https://www.whatsapp.com/legal/terms-of-service). You are responsible
> for how you use this software. Respect people's privacy and only contact people who have agreed
> to hear from you. Never use SuperBaileys for spam, stalking, or covert monitoring. We discourage
> bulk messaging and unsolicited automated messages.

SuperBaileys uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial library for
WhatsApp Web. See the [Baileys disclaimer](https://github.com/WhiskeySockets/Baileys#disclaimer).

[Back to features](#what-it-does)
