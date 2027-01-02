# Self-hosting SuperBaileys

Install SuperBaileys, connect a test number and manage access for yourself or a team.

| Section                                                                 | What                                       |
| ----------------------------------------------------------------------- | ------------------------------------------ |
| [Install (self-hosted)](#install-self-hosted)                           | A version, from images or compiled         |
| [Update](#update)                                                       | Move to a newer version, back up, go back  |
| [First conversation](#first-conversation)                               | Work on your own or invite a team          |
| [Accounts and access](#accounts-and-access)                             | Roles, invitations and the accounts CLI    |
| [New versions](#new-versions)                                           | the notice of a new version                |
| [Webhooks and access logs](#webhooks-and-access-logs)                   | Keep webhook addresses out of proxy logs   |
| [Online stores](#online-stores)                                         | Which stores workspaces may connect        |
| [Brand and domain (white-label)](#brand-and-domain-white-label)         | Branding and custom domains                |
| [WhatsApp numbers (Baileys gateway)](#whatsapp-numbers-baileys-gateway) | Linking, history sync and the WhatsApp CLI |
| [Go-live check with a real phone](#go-live-check-with-a-real-phone)     | Check a test number before going live      |
| [Continuous deployment (Coolify)](#continuous-deployment-coolify)       | Deploy and update a managed installation   |

## Install (self-hosted)

Install a **version**, `vX.Y.Z`: it went through every test and runs in the project's own production. The branch `main` is
code in development: it can break, and it can change the database in a way that no version reads yet. Pick a
version under [Releases](https://github.com/renatodts/SuperBaileys/releases); the first one is `v0.1.0`.
What each one changes is also in the [changelog](../CHANGELOG.md).

A number that starts with 0, `v0.Y.Z`, means beta: a new Y may have breaking changes, a new Z only fixes. Read the notes
before each update, even a small one. `v1.0.0` will be the first stable version.

There are two ways:

| Way                                                | Needs                                              |
| -------------------------------------------------- | -------------------------------------------------- |
| [Published images](#install-from-published-images) | 2 GB of free memory, x86-64                        |
| [Compile a version](#compile-a-version)            | Git, several GB of memory and disk for each update |

Both need Docker with Compose on Linux. Only the web service publishes a host port (`WEB_PORT`, default `3000`). It
proxies `/api/*` to the API. For public access, terminate TLS at a reverse proxy and set
`X-Forwarded-Proto: https` so the session cookie is `Secure`.

### Install from published images

Each version is published as four images, so a server installs and updates SuperBaileys without the source code and
without compiling (AD-103). They are public: no account is needed. The guide for whoever installs is
[`infra/install/README.md`](../infra/install/README.md): install, versions and channels, update, back up and
restore. It travels inside the api image with the other files of the install. LiteLLM is not part of that install.

### Compile a version

Take the code of the version you picked, here `v0.1.0`:

```sh
git clone --branch v0.1.0 https://github.com/renatodts/SuperBaileys.git
cd SuperBaileys
cp .env.example .env
```

In **`.env`**, replace every value marked `CHANGE ME` before starting. Leave the
[template](../.env.example) unchanged.
Use a random `APP_SECRET` of at least 32 characters and keep a secure backup. Changing it makes
stored WhatsApp credentials and AI provider keys unreadable. Production rejects example secrets.

```sh
export APP_VERSION=$(git describe --tags)
docker compose up -d --build
docker compose logs api
```

`APP_VERSION` is what the panel shows as its version. The API runs migrations and creates the
restricted database role `superbaileys_app` on boot.

**Move a compiled install to the images**: this can be an update too, so first read the breaking changes and
[make a backup](#back-up-a-compiled-install). Then, in a new folder take the files as the guide of the images says and put
your `.env` there, with `SUPERBAILEYS_VERSION` (an exact version, never older than the code you run) and
`COMPOSE_PROJECT_NAME=superbaileys` added. Stop the old one with `docker compose down`, never with `-v`, which
deletes the data, and run `./superbaileys.sh start`. The volumes are the same.

## Update

Pick the new version and read **Breaking changes** in the [changelog](../CHANGELOG.md), for every version after yours.
An older version cannot read a newer database, so the only way back is the backup. The panel is away for some minutes;
WhatsApp numbers reconnect without a new QR code.

With a Postgres of your own, `DATABASE_URL` and `DATABASE_OWNER_URL` go straight to it: a pooler such as PgBouncer refuses
the `search_path` of each connection. No `pg_dump` runs while the new version starts, because its migrations need every
table for a moment and give up after about half a minute.

**Published images**: name the version. The script shows the breaking changes, makes the backup and updates.

```sh
./superbaileys.sh update v0.2.0
```

**Compiled**: run these one by one in the folder of the install, and stop when one fails. `v0.2.0` is the version you picked.

1. Note the version you run, which is where a backup goes back to. Then check that the new one contains your code. An
   install made from `main` can be ahead of it: then it prints "wait", and you stay where you are until a later version.

   ```sh
   git describe --tags
   git fetch --tags origin
   git merge-base --is-ancestor HEAD v0.2.0 && echo go || echo wait
   ```

2. Compile it while the old one still runs:

   ```sh
   git checkout v0.2.0
   export APP_VERSION=$(git describe --tags)
   docker compose build
   ```

3. [Make a backup](#back-up-a-compiled-install), which stops the services. Go on only after "Backup complete".
4. Start the new version: `docker compose up -d --wait`.

### Back up a compiled install

It saves the database, the files of the conversations and `.env`. Keep the folder private and copy it to another machine.
Paste the block whole: it ends in "Backup complete" or it failed.

```sh
dir=$(cd .. && pwd)/superbaileys-backup-$(date +%Y%m%dT%H%M%S)
mkdir -m 700 "$dir" &&
docker compose stop web worker wa-gateway api &&
docker compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$dir/database.dump" &&
docker compose stop s3 &&
docker compose run --rm --no-deps -T --entrypoint tar s3 -c -C /data . > "$dir/files.tar" &&
cp .env "$dir/" &&
echo "Backup complete: $dir"
```

`docker compose start` brings the services back as they were, also after a backup or a restore that failed. During an update, `up` would start the
new version instead.

**To go back**, which loses everything after the backup, check out and compile the version it came from. Then put the
folder of the backup in `dir` and paste the block. The live data is replaced only after the whole database was read:

```sh
dir=/path/to/superbaileys-backup-20270101T120000
test -s "$dir/database.dump" && tar -tf "$dir/files.tar" > /dev/null &&
docker compose stop web worker wa-gateway api s3 redis &&
docker compose exec -T postgres sh -c 'dropdb --if-exists -U "$POSTGRES_USER" restoring && createdb -U "$POSTGRES_USER" restoring' &&
docker compose exec -T postgres sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d restoring' < "$dir/database.dump" &&
docker compose exec -T postgres sh -c 'dropdb --force -U "$POSTGRES_USER" "$POSTGRES_DB" && psql -q -U "$POSTGRES_USER" -c "alter database restoring rename to \"$POSTGRES_DB\"" postgres' &&
docker compose run --rm --no-deps -T --entrypoint sh s3 -c 'find /data -mindepth 1 -delete && tar -x -C /data' < "$dir/files.tar" &&
docker compose run --rm --no-deps -T --entrypoint find redis /data -mindepth 1 -delete &&
docker compose up -d --wait && echo "Restored"
```

Messages that waited to be sent are dropped, so none goes out twice. On another server, first
[install that version](#compile-a-version) with the `.env` of the backup and start it once. Stop the old server before: a number
must not run in two places.

## First conversation

A **workspace** is the space that holds numbers, contacts and conversations. You start with one.
To keep groups of conversations apart, create a workspace for each one and assign access separately.

1. Open [the setup page](http://localhost:3000/setup) on the host. Enter the latest one-time
   code from the API's `first-install` log line, how you will use it, your account details and a name.
   Setup creates the workspace with that name, makes you its admin, and opens your inbox.
2. Open **Devices**, add a test number and scan the QR code from WhatsApp's **Linked devices**
   screen. Send a message from another phone and reply from **Inbox**.
3. If you work with others, invite them in **Settings → People**. Add workspaces in **Settings → Platform → Workspaces**
   when you need to keep groups of conversations and contacts separate.

How you will use it is the **operation mode**, and the panel shows only what it needs:

| Mode       | For                                              | Shows                    |
| ---------- | ------------------------------------------------ | ------------------------ |
| Personal   | one person                                       | one workspace, one brand |
| Workspaces | one or more workspaces, each with its own people | the list of workspaces   |

The super-admin changes it in **Settings → Platform → Operation mode** at any time; nothing is deleted. Personal needs a single active
workspace: archive the others first. Installations that skip the setup page start as Workspaces.

The setup page also asks for the **currency** of the platform, changed later in **Settings → Platform → Currency**. Installations older than this choice
work in reais.

If you set `SUPERADMIN_EMAIL` and `SUPERADMIN_PASSWORD` (at least 12 characters) before first
boot, sign in at `/login` instead. This path skips setup. Create your first workspace in
**Settings → Platform → Workspaces**.

Run the [real-phone checks](#go-live-check-with-a-real-phone) before connecting a live number.
For managed deployments, see [Coolify](#continuous-deployment-coolify) and [custom domains](#brand-and-domain-white-label).

## Accounts and access

| Role            | Scope                                                                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super-admin     | Runs the installation: creates, limits and archives workspaces, shares AI connections and makes password links. Sees no conversation of a workspace without joining it, which its log records. |
| Workspace admin | Manages the assigned workspace: its people and other admins, its brand and domain, WhatsApp numbers, AI connections and bots.                                                                  |
| Agent           | Handles conversations for the workspaces they belong to.                                                                                                                                       |

Use **Settings → People → Invitations** for invitations and **Settings → Workspace → Audit** for the history of account and
configuration changes of a workspace. People can change their password in **My profile → Password** (ten wrong current
passwords in a session lock the change for 15 minutes). The super-admin can generate a
password reset link in **Settings → Platform → Accounts**. A workspace admin can step down to agent or leave a workspace in
**Settings → People** while another admin of that workspace stays. An invitation into an archived
workspace cannot be accepted until the workspace is active again; the link stays valid.

**After an update from v0.1.0**, which had organizations above workspaces: every master of an organization becomes an admin of each of its
workspaces, and nobody gains a workspace they could not see. An invitation to be a master no longer works: invite the person to a workspace.

<details>
<summary>Manage accounts from the command line</summary>

The `accounts` CLI handles provisioning from a terminal, on the owner connection, calling the same rules
(`pnpm accounts <command>` in development,
`docker compose exec api node dist/cli/accounts.js <command>` in a compose install):

| Command                                                            | What it does                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| `workspace add --name <text>`                                      | creates a workspace, prints its id                      |
| `user add --email <e-mail> --name <text> [--password-stdin]`       | creates a user; prints a generated password once        |
| `user password --email <e-mail> [--password-stdin]`                | sets a new password and ends the user's sessions        |
| `member add --workspace <id> --email <e-mail> --role agent\|admin` | gives access to a workspace (repeat to change the role) |
| `workspace erase --workspace <id> --confirm <name>`                | deletes an archived workspace, see below                |
| `user erase --email <e-mail> --confirm <e-mail>`                   | deletes a person's account, see below                   |

</details>

### Erase a workspace or an account

When a workspace is no longer needed, archive it in the panel and run `workspace erase` with its exact name. It deletes the files first, then
contacts, conversations, deals, bots, settings and the workspace's part of the audit log; one line that it happened stays. It needs the `S3_*` variables, which the
api container has. If it stops halfway, run it again.

`user erase` takes a person out of every workspace and deletes the account. The audit log keeps their name beside what they did, without the
e-mail. It refuses the super-admin, and the last admin of a workspace: make somebody else one first.

Both cannot be undone, and neither reaches your [backups](privacy.md#what-the-software-does-not-reach).

## New versions

**Settings → Platform** tells the super-admin when a newer version is published, with its changelog and how to update. It never updates by itself.

- To know it, the api reads the public list of releases at `api.github.com`, at most once an hour and only while the super-admin has
  **Settings** open. The request is the same for every installation: it carries no version, address or data of yours. GitHub sees the
  address of your server, as with any request.
- Without internet, or with that address blocked, the end of the page says that it could not check; nothing else changes.
- It compares the version the image was built with (`APP_VERSION`). A build of `main` or one that does not know its version is told only
  which version is the latest.

## Webhooks and access logs

The address of a flow's webhook carries its secret in the path (`/api/hooks/<id>/<secret>`), as most
systems can only be given a URL. SuperBaileys never logs it, but a reverse proxy in front of the
panel may write request paths to its access log. Turn that log off, or leave `/api/hooks/` out of
it, and treat old logs as secret. If one leaks, make a new address in the flow's trigger panel.

On Coolify, set the web application's **Docker Build Stage Target** to `web-coolify` and deploy it.
That image carries Traefik routes that leave only the webhook addresses out of the access log, on
every domain. Keep the request path in the log: Coolify's traffic analytics ignores lines without it.

## Online stores

A workspace admin connects an online store in the panel; the store answers the
[store contract](store-contract.md). `STORE_MODE` says which ones this install takes: `production`
(the default) only real stores, `test` only test ones. `STORE_SIM_HOSTS` lists hosts of
[simulated stores](store-contract.md#simulated-store) and is refused unless `STORE_MODE=test`.
Both go in the api and in the worker, which sends the won deals. The secrets of a store are encrypted with `APP_SECRET`: with another one they must be typed again.

## Brand and domain (white-label)

Each workspace has its own app name, main colour, logo and domain, set in **Settings → Brand and domain** by its
admins. What a workspace leaves unset follows the **default brand** of the installation, which the super-admin sets in
the same place, by picking **Default brand** at the top. The panel, the login, the page title and the favicon follow them.
In the Personal mode there is one brand, the workspace's, and it shows on the login page too.

| Where people open the panel | Brand                                                                                   | Who signs in and what they see                             |
| --------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| A workspace's domain        | the workspace's, already on the login page                                              | that workspace's people; everyone sees only that workspace |
| The main address            | the default one; after login, the workspace's for people who work in one workspace only | everyone, with all their workspaces                        |

A login made on a workspace's domain works only there, and gives nobody power over the platform: the super-admin's **Platform** says so
and links to the main address, the last https one where a super-admin opened the panel. An address
that a workspace registered is never taken as the main one: remove that registration if the notice does not find yours. Invite links get a second copy on the workspace's
domain, when it has one.

**After an update from v0.1.0**, where an organization could have a brand and a domain: with one organization, its brand
becomes the default; with several, each workspace gets a copy of its organization's. An organization's domain
goes to its workspace when it has only one without a domain. The others keep working as before and wait for a choice in
**Settings → Platform**, where the super-admin gives each to a workspace or stops using it.

**SuperBaileys branding** is apart from those brands and belongs to the installation. It is on by default, also after an update: "Powered by
SuperBaileys" shows at sign-in and in the menu, on workspaces' domains too, and a line at the bottom of the page invites each person, until they
answer, to star the project on GitHub. If you offer the panel under your own brand, turn both off in **Settings → Platform → SuperBaileys branding**.

An archived workspace keeps its domain: nobody signs in there and it gets no certificate. To free the
domain, unarchive the workspace and remove it.

Whoever controls the DNS of a domain controls what opens on it. Register only domains of people you
trust, because their workspace's admins type their passwords there too.

There are two ways to set a domain:

| Way                                       | For         | Who does the work                                         | Needs                                                |
| ----------------------------------------- | ----------- | --------------------------------------------------------- | ---------------------------------------------------- |
| [From the panel](#domains-from-the-panel) | a workspace | the workspace's admin, in **Settings → Brand and domain** | the TLS edge and `CUSTOM_DOMAIN_TARGET`, set up once |
| [By hand](#domains-by-hand)               | a workspace | the operator, for each domain                             | access to the proxy                                  |

### Domains from the panel

The admin registers the domain, copies a TXT record (proof of control) and a CNAME or A record,
and follows the status: pending, verified, certificate active or error. The panel checks while that
page is open. The domain replaces the current one only when HTTPS answers on it. The certificate
comes from the TLS edge, a [Caddy](https://caddyserver.com) that gets one on the first visit to a
host, only after the api confirms that the domain is verified and its workspace active. A
workspace can verify at most five domains in seven days.

Both setups need a **target host**, such as `clients.example.com`: an `A` record to the server's
public IP, **DNS-only** (not behind Cloudflare's proxy, which would answer error 1014 to other
accounts and hide the server's address). Workspaces point their domains at it.

<details>
<summary>Turn it on with plain Docker Compose</summary>

1. Create the DNS records of the panel's own host and of the target host.
2. Free ports 80 and 443 on the server and open them in its firewall. If another reverse proxy
   uses them, keep it and add domains by hand.
3. In `.env` set `PANEL_DOMAIN` (the panel's own host) and `CUSTOM_DOMAIN_TARGET` (the target host).
4. Run `docker compose --profile domains up -d`. The `edge` service serves both the panel's host and
   the workspaces' domains with HTTPS; a proxy you ran in front of `WEB_PORT` is no longer needed.

Keep the `edgedata` volume: it holds the certificates, and Let's Encrypt limits how many can be
requested again.

</details>

<details>
<summary>Turn it on behind Coolify's Traefik</summary>

Traefik keeps ports 80 and 443 and every domain it already serves. Hosts it does not know go,
still encrypted, to the edge ([`infra/coolify/edge.yml`](../infra/coolify/edge.yml)). Checked with
Traefik 3.8 and Coolify 4.7.13.

1. **DNS**: create the target host's record.
2. **Edge**: create a Docker Compose application from this repository, compose file
   `/infra/coolify/edge.yml`, on the destination `superbaileys`, with no domain and with "Preserve
   repository during deployment" on. Deploy it.
3. **Check** that the panel's own host still opens, and that HTTPS on a host the server does not know
   (any name pointing at it) is refused: only registered domains get a certificate. Coolify's
   default redirect may stay on.
4. **Panel**: set `CUSTOM_DOMAIN_TARGET` to the target host on the `superbaileys-api` application and
   press **Redeploy** there (it rebuilds the version in production). The card in **Settings → Brand and domain** now offers registration.

</details>

**Turn it off**: clear `CUSTOM_DOMAIN_TARGET` and redeploy the api in Coolify. Registration disappears (a super-admin still sets [domains by hand](#domains-by-hand)); live
domains keep working while the edge runs. Before removing the edge, add each live domain by hand.

**Domains added by hand before** keep their certificate in the current proxy and need no change. To
move one to the edge, remove it from the proxy; the edge gets a certificate on the next visit.

A host belongs to one workspace. A registration that waits for its DNS keeps the host for seven days; after that somebody else may
register it, and whoever proves it first has it. **Settings → Platform → Audit** says who registered a host. Its
workspace's admin cancels it.

### Domains by hand

<details>
<summary>Configure a custom domain in DNS and Coolify</summary>

For each domain, the operator:

1. **Settings → Brand and domain → Domain**, as a super-admin who also manages the workspace: pick the
   workspace, enter the host only (no `https://`, no path) and save. This works
   while `CUSTOM_DOMAIN_TARGET` is empty.
   Do it on the main address: the panel refuses the host you are on, so the main one can never be given away.
2. **DNS (the workspace's owner does this, in their own DNS)**: an `A` record from the domain to the server's
   public IP, or a `CNAME` to a host of yours that is **DNS-only**. Never point a CNAME at a
   Cloudflare-proxied (orange cloud) host of another Cloudflare account: Cloudflare answers
   error 1014 "CNAME Cross-User Banned".
   Before onboarding the first domain, have the deployment owner create a DNS-only target
   such as `clients.example.com` pointing to the server. Each workspace can then use that target.
3. **Coolify**: in the `superbaileys-web` application's **Domains**, add `https://<domain>`
   next to the existing ones (comma separated). Let's Encrypt validates over HTTP, so the DNS of
   step 2 must already resolve and ports 80/443 must be open.
4. **Redeploy**: Coolify applies domains only when the web app is deployed. Press **Redeploy** on
   `superbaileys-web` in Coolify: the app is pinned, so it rebuilds the version already in production
   (check that its Git Commit SHA is a commit, not `HEAD`). The panel stays up (rolling update).
5. Open `https://<domain>/login`: it should show the workspace's logo and name.

Removing the domain there stops the pin at once; remove it from Coolify at the next deploy.

</details>

## WhatsApp numbers (Baileys gateway)

`apps/wa-gateway` runs every linked number with [Baileys](https://www.npmjs.com/package/baileys)
(pinned at 7.2.4). Credentials live encrypted in Postgres (`wa_auth_keys`); one gateway holds a
number at a time (Redis lock); dropped connections reconnect with backoff (1, 2, 4 ... 30 s)
without a new QR. The gateway only translates WhatsApp into queue events (`wa-inbound`,
`wa-message-update`, `wa-session-status`) and queued sends into WhatsApp; the worker applies them.

Workspace admins add and link numbers in **Devices** (`/numbers`), one workspace at a time. Operators can do the same from a
terminal with the `wa` CLI (used by the go-live check below). In development run
`pnpm wa <command>`; in a compose install run
`docker compose exec api node dist/cli/wa.js <command>`.

| Command                                                                      | What it does                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `seed`                                                                       | creates a dev workspace (development only)                                                  |
| `add --workspace <id> --label <text>`                                        | registers a number for a workspace, prints its id                                           |
| `connect <numberId> [--timeout 180]`                                         | starts the session, prints the QR in the terminal, waits for `connected <phone>`            |
| `pair <numberId> --phone <digits>`                                           | links with an 8-character pairing code instead of the QR                                    |
| `send <numberId> --to <digits or jid> --text <text> [--quote <waMessageId>]` | queues a text                                                                               |
| `stop <numberId>`                                                            | ends the session and keeps the credentials (`connect` resumes without QR)                   |
| `logout <numberId>`                                                          | unlinks the device, connecting first if offline (30 s at most), and deletes its credentials |
| `list [--problems]`                                                          | lists numbers, or only those someone must look at                                           |

Exit codes: `0` ok, `1` invalid input or unknown number, `2` timed out or the link failed.

> **Changing `APP_SECRET` unlinks every number.** Credentials are encrypted with a key derived from
> it; after a change each number shows `disconnected (auth_unreadable)` and must be linked again:
> run `logout <numberId>` (deletes the unreadable credentials), then `connect` or `pair`.
> Saved access to other systems (AI connections, MCP headers, flow credentials) must be typed again.

> **Keep `WA_SEND_PER_MINUTE` at its default of 20.** Rate limiting cannot guarantee that
> WhatsApp will allow an account to stay connected. There is no bulk-send command.

History: the first link stores the conversations WhatsApp pushes, each with its last
`WA_HISTORY_PER_CHAT` (30) messages. Older messages are asked on demand, when an attendant scrolls
to the top of a conversation or an admin presses "recent history" in the number's "Details", at most one
request every `WA_HISTORY_INTERVAL_S` (15) seconds and `WA_HISTORY_PER_HOUR` (40) an hour per
number (the admin button at most half of it); a request waits `WA_HISTORY_TIMEOUT_S` (45) seconds
for the phone. Keep these defaults: the full history sync stays off on purpose. Each number's card
on the Numbers page has a one-line sync status, and "Details" shows the full sync state: whether it is running, waiting for the hourly cap (and when it
resumes), paused while the number is disconnected, or done; the conversations and messages history
brought; requests used in the last hour; and conversations the phone did not answer in the last 24 h.
The first link also brings the names of the synced contacts. Each link reads the phone's address book
once more, about a minute after it connects, to name the contacts that are already in the panel.

Sends happen at most once: a message interrupted mid-send is reported `failed`
(`send_interrupted`) and never resent automatically; a message still waiting 24 hours after it was
queued is reported `failed` (`expired`).

## Go-live check with a real phone

The automated tests drive the gateway with a fake socket; nothing in CI talks to WhatsApp. Before
linking a live number, and after every Baileys upgrade, run this on a test number:

1. In development, run `pnpm wa seed`, then `pnpm wa add --workspace <id> --label test` and
   `pnpm wa connect <numberId>`. Scan the QR with WhatsApp → Linked devices and wait for
   `connected <phone>`. On a Compose installation, use an existing test workspace and the CLI
   prefix above in place of `pnpm wa` for this checklist. The seed command is development-only.
2. From another phone, send a text to the number; the worker log shows a `processed` line for
   queue `wa-inbound` with the message id, and `pnpm wa list` shows the number with a recent
   `msg=` time.
3. `pnpm wa send <numberId> --to <other phone> --text "test"`; the other phone receives it once.
4. Restart the gateway (`docker compose restart wa-gateway`, or stop and start `pnpm dev`); the
   number returns to `connected` without a new QR.
5. Media: from the other phone send a photo, a voice note and a PDF; in the panel
   each shows within a minute (photo inline, voice note plays, PDF downloads). Reply from the panel
   with an image, a PDF and a recorded voice note; the other phone receives the image and the PDF,
   and the voice note plays there as a voice note (waveform icon, not a file).
   With an online store on, ask an AI agent for the photo of two products, one of them with a WebP photo: each
   arrives as an image with the product's name, before the agent's text.
6. Read receipts: the phone of the test number must have "Read receipts" on
   (WhatsApp > Settings > Privacy). In the panel "Mark messages as read on WhatsApp" is on in My profile > Conversations.
   From the other phone send a text, take the conversation and keep it open: within a minute the other phone shows
   the message with blue ticks. Close and open the conversation again: nothing changes there.
   Turn it off, send another text from the other phone, open the conversation: its ticks stay
   grey. Reply from the panel: they still stay grey.
7. In **Bots**, create a flow, replace its **AI chat** with a message that leads to a menu whose one
   option goes to the handoff, and enable it. In **Devices**, choose it on the test number's card and save.
   Send “Hi” from the other phone. Within a minute, the welcome and menu should arrive together
   and the chat should appear under the bot. Reply with `1`. Confirm that the bot acknowledges
   the handoff, moves the chat to **Waiting** and leaves a private summary. On a WhatsApp
   Business test number, enable the greeting message under **Business tools** and write from a
   third phone. The greeting shows labelled as an automatic reply, the bot's first message comes
   after it and the flow goes on; then type
   a message on the business phone and check that the flow ends as an agent takeover. If the
   greeting ends the flow, report it with the gateway's `phone message` log line of that moment
   (names only, no content). From a phone that has not
   written yet, send one of the flow's configured handoff phrases as the first message. Check that
   only the handoff confirmation arrives and the chat waits for a person.
8. Groups: add the test number and the other phone to a new WhatsApp group. Within
   a minute the group shows under **Groups** in the inbox with its name and participant count.
   Send a text from the other phone without mentioning the business: it appears with the author's
   name and the conversation stays resolved. Mention the business number: the group moves to the
   **Waiting** list. Reply from the panel quoting that message and mentioning the other person with
   `@`: on the phone the quote shows its author and the mention is highlighted. Send a photo from
   the phone: it shows in the panel within a minute. Send a PDF: the panel offers a download
   button and shows it after a click. Remove the test
   number from the group: replies are blocked with a notice, notes still work.
9. Group bots: in the group's panel pick an active flow under the bot section.
   Mention the business number from the other phone: within a minute the flow's first message
   arrives in the group quoting the mention. Answer its question without quoting: the bot goes on.
   From a third phone, mention the number while the bot is talking: the bot does not answer it,
   and when the flow ends the group is in **Waiting**. Take the group in the panel and
   mention the number again: the bot stays quiet.
10. History: link a test number whose phone already has conversations. Within a
    few minutes the inbox lists them, resolved, each with its recent messages; a chat where the
    other phone wrote in the last 24 hours and nobody answered is waiting. Open a long
    conversation and scroll to its top: "Syncing…" shows and older messages appear
    within a minute; the other phone gets no blue ticks for them and no bot answers. Keep
    scrolling until the panel says there is nothing older, and note how many requests it took.
    Turn the phone's internet off and scroll up another conversation: after about a minute the
    panel offers to try again. Report how the phone answered when nothing older existed.
11. Simulate typing: turn it on in the flow the test number uses with a wait
    of 10 to 15 seconds. Write from the other phone: for about 10 seconds nothing happens, then
    the chat shows "typing…" for a few seconds and the bot's messages arrive one by
    one. The panel shows "Bot waiting" and then "Bot typing…" under each. Write again and
    click **Take ownership** while the bot is waiting: its planned reply never arrives. The number
    shows as online while the bot types and offline again about 30 seconds after (AD-068); check
    that the business phone gets notifications again after that. Report whether "typing…" showed
    on the customer's phone; if it still does not, the keeper is reverted to never online.
    "typing…" shows even while the number hides its online; the gateway logs `privacy` with the
    number's online and last-seen settings at each connect, for support. The customer's messages turn read (blue ticks) when the bot
    starts typing, before its reply (AD-074).
    With an AI chat step: write again before its reply arrives. The planned reply shows struck
    through as "Reconsidered" in the panel, never reaches the phone, and a new reply that takes
    the second message into account arrives instead (AD-072).
12. Webhooks: in the trigger block of an active flow create a webhook for the test number, with the
    phone field `phone` and new contacts allowed. From a terminal, `POST` to its address
    `{"phone": "<phone>"}` with a phone that has written to the number: the flow's first message
    arrives within a minute. Repeat with a phone that never wrote (a colleague's, who expects it),
    once with and once without the ninth digit: it arrives, and one contact is created. Then use a
    number without WhatsApp: the webhook's calls say so. A reply to the first contact lands in the
    same conversation.
13. Signature and customer typing: in the profile turn the signature on and reply from the panel: on
    the other phone your name shows in bold above the text, and the panel shows only the text. Then
    open the conversation in the panel and type on the other phone without sending: the header shows it within a few seconds.
    Record a voice note: the header says so. Leave the conversation, wait a minute and write from
    the other phone: the business phone notifies again. Report whether typing showed, and whether the
    phone went quiet while the conversation was open.
14. Files: from the panel send a photo, a video recorded on an iPhone (`.mov`) and a picture as a
    sticker, in one press with a text. On the other phone the video plays and shows a picture before
    it plays, the sticker shows as a sticker, and the text is the photo's caption. Then disconnect
    the number, send it a photo from the other phone and connect it again: if the photo
    shows as unavailable, press the button to download it with WhatsApp open on the business phone.
    Report whether the video played and whether the photo came back.
15. Contacts: add a contact by hand with the phone of a colleague who never wrote to the number (and
    expects it) and start a conversation from its page: the chat opens and nothing reaches the
    colleague's phone. Send a message, let them answer: it lands in the same conversation. Do the same
    with a phone without WhatsApp: the panel says so. Then open the contact of somebody with a public
    photo: within a few seconds it shows on the page and in the chat. Report what did not match.
16. Special messages: from the other phone send the test number a location with a name, a contact card
    and a poll. In the panel each shows as a card, and voting on the poll from either phone changes
    the count. Then make a company's official WhatsApp account write to the test number (a menu with
    buttons or a list, and a login code): the options show in the message, and the code has a button
    that copies it. A code can say that it is only visible on the phone: some companies hide it from
    linked devices. Last, send a poll from the panel (the button beside the attach button), vote on the
    other phone and look at the count in the panel. Report any message that still shows as unsupported
    and whether the vote arrived.
17. Removing a number: link the test number, disconnect it in the panel, then remove it with the three dots of its card. Within a
    minute the device leaves **Linked devices** on the phone, and the number and its conversations are gone from the panel. Report
    whether the device left the list. Use a test number only: its history is deleted for good.

## Continuous deployment (Coolify)

A merge into `main` updates the [dev environment](#dev-environment); production changes only with a
[version](#releasing-a-version) (AD-085).

Production runs on Coolify as five resources, because Coolify's Docker Compose build pack
stops and removes every container of a compose app before it starts the new ones: one stack would
take the whole panel down on each deploy.

| Coolify resource                                            | What                                             | Deploy                                                          |
| ----------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `superbaileys` (Docker Compose, `/infra/coolify/infra.yml`) | Postgres, Redis, S3 and their volumes            | by hand, only when that file changes (every container restarts) |
| `superbaileys-api` (Dockerfile, target `api`)               | api, migrations on boot                          | CI, rolling update                                              |
| `superbaileys-web` (Dockerfile, target `web-coolify`)       | panel and `/api` proxy; holds the public domains | CI, rolling update                                              |
| `superbaileys-wa-gateway` (Dockerfile, target `wa-gateway`) | Baileys sessions                                 | CI, rolling update                                              |
| `superbaileys-worker` (Dockerfile, target `worker`)         | queue consumers                                  | CI, stops before the new one starts                             |

<details>
<summary>Rolling updates, network, secrets and CI configuration</summary>

- Rolling update: Coolify starts the new container, waits for its healthcheck (`node /healthcheck.mjs`,
  set in each app's Health Check as a command), lets the proxy send it traffic, then sends SIGTERM to
  the old one (30 s grace). The api first ends its live event streams, so browsers reconnect to the
  new container and refetch. Two gateways overlap for a few seconds, but a number only runs under its
  Redis lock, so WhatsApp never sees two sessions; the old gateway frees its locks and the new
  one takes the numbers at once, without QR. The worker never overlaps; jobs wait in Redis.
- Migrations run while the previous release still serves: keep them backward compatible (add first,
  remove in a later **version**: one version carries many merges, and an add and its remove merged
  apart would still reach production together).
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
- CI: a push to `main` and a version tag both run the `ci` workflow; after `verify` and the browser
  tests (`e2e`) pass, `deploy-dev` or `deploy-production` runs `infra/coolify/deploy.sh`, which deploys
  only the commit the run tested (when `main` has moved on before a dev deploy starts, it stops, and
  the newer run deploys; a version tag that moved is an error): api first (it waits for that deployment to finish), then web, worker and
  wa-gateway. The app uuids are in `ci.yml`. GitHub settings: variable `DEVOPS_URL` (the
  panel's base URL), secret `DEVOPS_TOKEN` in each of the environments `development` and
  `production`, never at repository level, where every job could read it. Without them a dev deploy is skipped with a warning and a version fails.
  Two GitHub rules keep the tokens away from an unmerged branch, whose workflow file anyone with write
  access can edit: the environment `development` must allow deployments from the branch `main` only, and
  `production` from tags `v*` only.
  A private copy that deploys from a [self-hosted runner](self-hosted-runner.md#security) also needs its guard to protect the tokens.
- The tokens (Coolify: Keys & Tokens, API Tokens), one per environment and never shared, so a leaked dev
  token cannot touch production: permissions `read`, `deploy` and `write` only, each limited
  to its own four resources, in production `superbaileys-api`, `superbaileys-web`, `superbaileys-worker` and
  `superbaileys-wa-gateway` (uuids in `ci.yml`; never the infra app `superbaileys`). Without `read` a deploy stops after the api.
- Commit pinning: before queueing an app the script sets its Git Commit SHA to the tested commit
  (the api first; the other three only after the api finished at it), so Coolify checks out exactly that
  commit and all four apps end on it, however many pushes follow. The apps stay pinned: **Redeploy in
  Coolify rebuilds the last tested commit, not the newest `main`**; to ship newer code, release a version.
  Without `write` a version fails with nothing deployed; a dev deploy warns and builds the head of `main` while every app's Git Commit SHA
  is `HEAD`, and fails red once an app is pinned, because a deploy would rebuild the old commit.
- Undo the pinning (never needed to release; on `HEAD` a Redeploy would build the untested `main`): in Coolify set Git Commit SHA back to `HEAD` on the four apps (Configuration,
  General, Git Source) before reverting the script; reverting the script alone keeps rebuilding the
  last pin.
- Run by hand without `EXPECTED_SHA`, the script pins nothing: each app builds its current Git Commit
  SHA (its last tested commit once pinned).
- `/docker-compose.yml` stays the all-in-one install for a plain Docker host.

</details>

### Dev environment

The Coolify environment **development** of the same project holds a second installation, on the same
server: `superbaileys-dev` (`/infra/coolify/infra.dev.yml`), `superbaileys-dev-api`,
`superbaileys-dev-web`, `superbaileys-dev-worker` and `superbaileys-dev-wa-gateway`. Every merge into
`main` deploys there.

- It has its own Docker network (`superbaileys-dev`), volumes, accounts and secrets (shared variables of that
  environment). Never copy production data into it, or any production key but LiteLLM's (next item), and link
  only test WhatsApp numbers.
- It shares only LiteLLM with production: `superbaileys-dev-litellm-bridge` (`/infra/coolify/litellm-bridge.dev.yml`)
  joins both networks and passes port 4000 along. Dev has `AI_PRIVATE_HOSTS=litellm` on the api and the worker and
  connects to host `litellm`, port 4000, path `/v1`, over http, with that LiteLLM's master key; both share its rate
  limit. Stop the bridge to cut dev off. Deploy it by hand, only when its file changes, with Coolify's "Connect To
  Predefined Network" off, or the name `litellm` is lost in dev.
- The web app builds the target `web-coolify-dev`, never `web-coolify`: the Traefik routes of
  `web-coolify` match every host, so a second app with them would take production's webhooks. Its
  webhook route names the dev hosts one by one; a new dev host is added there and in the app's Domains.
  One host on another domain goes in the app's build variable `DEV_EXTRA_HOST` instead of the Dockerfile.
- `superbaileys-dev-api` and `superbaileys-dev-worker` have `STORE_MODE=test`: its workspaces connect only to
  [test stores](store-contract.md#test-stores), and production only to real ones.
- [Domains from the panel](#domains-from-the-panel) have their own TLS edge there, `superbaileys-dev-edge`
  (`/infra/coolify/edge.dev.yml`), beside production's on the same Traefik. It gets only hosts whose first label
  ends in `-dev`, such as `shop-dev.example.com`; any other unknown host goes to production's edge, which
  refuses it. So a domain tested in dev must have such a name, and a production domain must not. The
  target host is `superbaileys-dev.criadordetecnologia.com.br`. Deploy the edge by hand, only when its files change.
- Every container has a memory limit and a lower CPU share. Builds have no limit.
- On an empty dev database, open `/setup` on the dev host once; the code is in the api's log.

### Releasing a version

Versions are `vX.Y.Z`. In beta, X is 0: Y for features and for breaking changes, Z for fixes alone. `v1.0.0` is for when the
project is stable; from then on breaking changes take a new X. They are always listed in the [changelog](../CHANGELOG.md).

The changelog is where the notes of a version are written (AD-129), and its section becomes the text of the GitHub Release.
A section has any of `### Breaking changes`, `### Added`, `### Changed` and `### Fixed`, each a list. A breaking
change is one that asks something from who runs or uses an install, or that changes what already works without anybody
choosing it; say what to do. The next version is called `## Unreleased: vX.Y.Z`. Other pull requests do not
edit it, because many run at once: they say it in **Release notes** of their description, and step 3 collects them.

A release candidate, `vX.Y.Z-rc.N`, is optional: its tag runs the tests and publishes
[images](#install-from-published-images) for test installs (channel `next`), and deploys nothing. Dev already
has what the next version will contain.

1. Try the change in dev and check that the `ci` run of the commit on `main` is green.
2. Look at the migrations since the last version:
   `git diff --stat <last tag>..<commit> -- packages/db/migrations`. A column or table may be dropped
   or renamed only when the version already in production no longer uses it. For `v0.1.0`, which has no tag before
   it, compare with the commit production runs, `e52ac4098da7880373ba42ab16afa8e90ffd405a`.
   Then run `pnpm compat:check`: the suites of the version in production on the new database (AD-138).
   Last, try the update itself: Actions, **update test**, **Run workflow** on `main` (about 10 minutes). The tag runs the same
   test, and a tag that fails loses its number. See [when the update test fails](#when-the-update-test-fails).
3. Write the changelog, in a pull request: collect the release notes of what was merged since the last version, take
   `Unreleased: ` out of the title and check it with `infra/release/notes.sh vX.Y.Z`. The tag goes on a commit that has it: a
   version without notes is not deployed, and its number is lost. If a version never came out, its notes go to the next.
4. An administrator creates the tag on that commit: `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`,
   one tag at a time. Do not draft the Release on GitHub: it would be public before the tests and the
   deploy; the run creates it.
5. The `ci` run of the tag tests the commit again, checks the notes and the version (`infra/coolify/release-gate.sh`:
   on `main`, highest version) and deploys the four apps. Beside the tests, the job `update` updates an install that has data from
   the version before (AD-147); if it fails, nothing is deployed or published. The job `images` then builds the images, installs them in an
   empty folder and publishes them as `vX.Y.Z`, `stable` and `next`. Last, the job `release` creates the GitHub Release when it does
   not exist: installs read it, so it waits for the images. If only these two fail, production is fine: rerun the
   failed jobs, before the next tag: the next version is tested from the last one that has images. If GitHub refuses the Release, make it by hand from the notes in the summary of the run. The version shows at the end of **Settings → Platform** and in each container's `/health`.

A red run means production may still be on the previous version, or partly updated: read which app failed
and rerun the failed jobs, or fix and release the next patch.

#### When the update test fails

`infra/images/update.mjs` installs the last published version, fills it with the data of the browser tests of that version and a made-up
row in every table that they leave empty, updates it as the
[install guide](../infra/install/README.md#update) says and goes back to its backup. The error lists all that differs, by table and column.
The summary of the run names a table that no made-up row fitted: nothing watches that one.

- **Something was lost or changed by mistake**: fix the migration or the code. Never edit a migration that already ran in production.
- **It changes on purpose**: add its line, with the reason, to `infra/images/update-accepted.txt`. If people lose for good something
  they had, the repository owner decides first.
- **The old version's seed or api no longer fits the script** (it fails at "Fill it"): fix the script. The old version is a
  tag and does not change.

- **No published version to update from**: a private copy of the project whose images nobody published yet has nothing to update
  from. Take the job `update` out of its `ci.yml` for its first version, and put it back for the second.

A run by hand publishes nothing. To run it on your machine (Linux x86-64), build with `infra/images/build.sh` and give `update.mjs` the
variables in its first lines.

**Undo a version**: revert the change on `main` and release the next patch. Migrations only go forward,
so an older tag is refused. Never delete the tag of a published version. The first `v1.0.0` was the one exception: a clone
that still has it needs `git tag -d v1.0.0`, and `git push --tags` from there would publish it again and start a deploy. In an emergency use Coolify's **Rollback** on the affected app, only when no
migration of the bad version removed something the old code needs; the version shown then stays that of
the bad one until the next release (or change `APP_VERSION` on the app).
