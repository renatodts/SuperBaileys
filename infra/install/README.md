# Install SuperBaileys from published images

Install, update, back up and restore on a server of your own, without the source code and without compiling.
These files are all it needs: `docker-compose.yml`, `.env.example`, `superbaileys.sh`, `CHANGELOG.md` and this guide.

**You need** Linux on x86-64 with 2 GB of free memory, Docker with Compose 2.23.1 or newer, `openssl`, and access
to the images.

## Install

1. **Sign in** to the registry. Skip this if the images are public by now. While they are private, tell your GitHub user to whoever gives you access, then
   create a classic token at https://github.com/settings/tokens with only `read:packages`. It is the password here:

   ```sh
   docker login ghcr.io -u <your GitHub user>
   ```

2. **Take the files** out of an image, in an empty folder:

   ```sh
   docker run --rm --pull always ghcr.io/renatodts/superbaileys-api:stable tar -c -C /install . | tar -x
   ```

3. **Make the settings and start.** `init` writes `.env` with new random secrets and the exact version. Look at
   it before you start, and keep a copy in a safe place: without its `APP_SECRET` every WhatsApp number must be
   linked again and every saved key typed again.

   ```sh
   ./superbaileys.sh init
   ./superbaileys.sh start
   docker compose logs api
   ```

4. **Open** `http://<server>:3000/setup` and enter the one-time code of the `first-install` line of that log.

For the internet, put a reverse proxy with HTTPS in front of port 3000 (`WEB_PORT`), and let it send
`X-Forwarded-Proto: https`. Or set `PANEL_DOMAIN` in `.env` and start with
`docker compose --profile domains up -d --wait`: then ports 80 and 443 serve that host with a certificate.
To keep it on, add `COMPOSE_PROFILES=domains` to `.env`.

## Versions

| You ask for | You get                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `v1.2.3`    | that version                                                                                      |
| `stable`    | the newest version, which the project's own production runs already. The default                  |
| `next`      | the newest version or release candidate, whichever is higher. For a test install, never live data |

A channel is looked up once and the exact version goes into `.env`, so nothing updates by itself. `next` may be
ahead of `stable`: an install on `next` can go to `stable` only when `stable` has caught up.

**A second install on the same server**, to try a version, needs its own folder, port and name. Without the name
it would take over the containers and the data of the first; `init` refuses that.

```sh
./superbaileys.sh init next superbaileys-test
```

## Update

```sh
./superbaileys.sh update v1.2.3
```

Without a version it takes `stable`. When a version after yours has **breaking changes**, it shows them and stops before it
changes anything. Do what they ask, then run `./superbaileys.sh update v1.2.3 --yes`. All the changes are in `CHANGELOG.md` and
under [Releases](https://github.com/renatodts/SuperBaileys/releases).

It pulls all the images, stops the services, makes a backup and starts the new version; the api migrates
the database before the other services start. The panel is away for about a minute, longer with many files.
WhatsApp numbers reconnect without a new QR code. The version that runs is at the end of **Settings › Platform**.

It replaces these files in this folder and never your `.env`. Put your own changes to the services in
`docker-compose.override.yml`, which Compose reads by itself, and look in the new `.env.example` for new settings.

## Back up and go back

```sh
./superbaileys.sh backup
```

stops the services for a moment and saves the database, the files of the conversations and `.env` in
`backups/<time>`. Copy that folder to another machine: it holds customers' data and every secret, so keep it
private. Old backups are never deleted: remove them yourself.

```sh
./superbaileys.sh restore backups/<time>
```

goes back to that backup **and its version, and loses everything that came after it**. This is the only way to an
older version, because an older one cannot read a newer database. `.env` goes back too, so change a port or a domain
again after it. A backup that cannot be read whole changes nothing. Restoring needs free disk for a second copy of
the data. It also works in a new folder on another server: take the files there, copy the backup and restore,
without `init`. Stop the old server first: a number must not
run in two places. Messages that waited to be sent are dropped, and a number may ask to be linked again.
