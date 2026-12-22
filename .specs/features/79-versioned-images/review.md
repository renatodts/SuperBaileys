verified_sha: 58f652650c076ce3f3c26becf06117925fdb819a
fix_pass_sha: 53ef4695bc82c38436317fc97dc162c0d76e1c3b

# Review: Docker images for each version

**Verdict: not ready as it stands.** The three parts of the request are there and work: images and channels, a compose
that migrates on start, the guide, and the fix of the job `release`. But `restore` can destroy a live install
(findings 1 and 2), against two `Must never` rows and criterion 12, and `update` can leave an install down (finding 3),
against criterion 13. Findings 4 and 5 are smaller.

Ran for real, with the local images and a registry: install; backup; restore over the same install and on a server
without its volumes; update; `publish.sh` twice, into packages that did not exist. All of it worked outside the
findings below. Not run: GitHub Actions, ghcr.io, `build.sh`, `smoke.sh`.

## Findings

1. **High - `restore` in a folder without `.env` overwrites the live install of the same name.**
   `infra/install/superbaileys.sh:104`: the check that the backup is of this install runs only when `.env` exists. `init`
   refuses an existing `<name>_pgdata`; `restore` does not look. The guide tells people to restore in a new folder without
   `init`, and every install is called `superbaileys` by default. Breaks criterion 12 ("IF the backup is of another
   install THEN it SHALL change nothing") and the row "data is overwritten, or a test install takes over the live one".
   - Probe: install A runs as `revone`, table `probe` = `live data of A`. In a new folder, `restore bk`, where `bk` is a
     backup of install B (other secrets) whose `COMPOSE_PROJECT_NAME` I set to `revone`, as two default installs would have.
   - Returned: exit 1, `container revone-api-1 is unhealthy`, and in A's database `after: data of B`. A's data was gone and
     A was down. A backup of A itself, tried in a new folder on A's server, takes the same path (read, not run).

2. **High - `restore` deletes the live data before it knows that the backup can be read.**
   `superbaileys.sh:114-117`: `dropdb` comes before `pg_restore`, and `find /data -delete` before `tar -x`. The guide has
   people copy backups between machines, so a cut file is likely. Nothing saves the current state first. Breaks "an
   update or a way back loses data".
   - Probe a: `restore` with `database.dump` cut to 20000 of 290485 bytes. Returned: exit 1, `pg_restore: error: could not
     read from input file: end of file`; 0 tables left in `public`; only postgres running.
   - Probe b: good dump, `files.tar` cut to 3000 of 49152 bytes. Returned: exit 1, `tar: invalid tar magic`; `/data` held
     only one folder; only postgres running.

3. **Medium - `update` pulls only the four app images before it stops the install.**
   `superbaileys.sh:85`: when the new version's compose names another Postgres, Redis or SeaweedFS image, that one is
   pulled only by `start`, after the stop, the new compose and the new `.env`. Criterion 13 says "after every image was
   pulled" and "IF an image is missing [...] nothing SHALL stop or change".
   - Probe: `v0.0.3` in a local registry, its `/install/docker-compose.yml` naming a SeaweedFS tag that does not exist;
     `update v0.0.3` from `v0.0.1`.
   - Returned: exit 1, `seaweedfs:9.99: not found`; `.env` says `v0.0.3`; api, worker, wa-gateway, web and s3 exited; the
     panel does not answer. `restore` of the backup it had made brought the install back.

4. **Low - `init <version>` keeps the compose of the version that the files came from.**
   The guide takes the files from `:stable` and then says `init next superbaileys-test`: images of `next` with the compose
   of `stable`. `update` replaces the files, `init` does not, and a later `update` to that version does nothing. It
   matters once a version changes the compose.
   - Probe: files from `v0.0.1`, `init v0.0.3 revnext`. Returned: `Made .env for v0.0.3`, the folder's compose with
     `seaweedfs:4.58` where that of `v0.0.3` has `9.99`; `update v0.0.3` said `v0.0.3 runs already`.

5. **Low - with a channel in `.env`, `restore` does not bring the old version back.**
   `init` never writes a channel, but `.env.example` ships `SUPERBAILEYS_VERSION=stable`, and the steps in
   `docs/self-hosting.md` to move a compiled install have the person add the line by hand, without saying that it must be
   an exact version. Nothing refuses a channel.
   - Probe: `.env` with `stable` = `v0.0.1`, started; `stable` moved to `v0.0.2`; `update`; `restore` of the backup it made.
   - Returned: `Restored [...], which runs stable`, with api on `v0.0.2`, worker and web on `v0.0.1`.

## Notes

- `restore` starts the app images only at the end: if the old version cannot be pulled (expired token), the data is back but the install stays down until `start` works.
- A backup leaves out `docker-compose.override.yml`, and the guide does not say so: a restore on another server loses the person's own changes to the services.
- `restore` also puts back the `.env` of the backup, so settings changed after it (port, domain) go back; the guide does not name this.
- In `update`, `backup` runs inside `$(...)`, where bash turns `set -e` off: a failed `docker compose stop` or `cp .env` does not stop the update.
- A quoted value (`SUPERBAILEYS_VERSION="v1.2.0"`) is valid for Compose, but `setting` keeps the quotes, so the check for an older version does not work.
- A candidate's tag counts for `next` even when its tests failed and it has no images: `next` then stays behind newer fixes until a higher tag is published.
- The trial push to ghcr.io (condition of Q5) has no result recorded in the plan; the diff has no trace of the temporary commit, as asked.
- The first line comment of `channels.sh` runs far past the line length of the rest.
- Checked by reading, no problem found: a candidate, a manual run and `main` cannot start `deploy-production`; `images` waits for `deployed=true`; `release` and `images` do not depend on each other; `target_commitish` is gone and the error message stays; the registry sign-in is in a temporary folder.
