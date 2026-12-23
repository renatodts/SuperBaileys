#!/usr/bin/env bash
# Runs an install made of published images (AD-103); the guide is README.md, in this folder.
#   ./superbaileys.sh init [version] [name]   makes .env with new secrets; `name` for a second install on a server
#   ./superbaileys.sh start                   starts it, or applies a changed .env
#   ./superbaileys.sh update [version]        backs up, then moves to a newer version. It stops at breaking
#                                             changes and shows them: read them, then add --yes
#   ./superbaileys.sh backup                  database, files and .env into backups/<time>
#   ./superbaileys.sh restore <folder>        goes back to a backup, its version included
# version: v1.2.3, or a channel, `stable` (default) or `next`, that is looked up once: .env always names one
# exact version, so all four services run the same one.
set -euo pipefail
shopt -s inherit_errexit
cd "$(dirname "$0")"
umask 077
trap 'rm -rf ./.files.*' EXIT
prefix=${IMAGE_PREFIX:-ghcr.io/renatodts/superbaileys-}
apps=(web worker wa-gateway api)

die() { echo "$1" >&2; exit 1; }
setting() { sed -n "s/^$1=//p" "${2:-.env}" | tail -n 1 | tr -d "\"'\r"; }
# PULL=no takes the images that this machine already has: for the tests of the images before they are published.
fetch() { [ "${PULL:-yes}" = no ] || docker pull -q "$1" > /dev/null || die "cannot pull $1. Nothing was changed."; }
exact() {
  fetch "${prefix}api:$1"
  case "$1" in
    stable | next) docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "${prefix}api:$1" ;;
    *) echo "$1" ;;
  esac
}
# A version sorts after its own release candidates.
key() { case "$1" in *-*) echo "$1" ;; *) echo "$1-z" ;; esac; }
older() { [ "$1" != "$2" ] && [ "$(printf '%s\n' "$(key "$1")" "$(key "$2")" | sort -V | head -n 1)" = "$(key "$1")" ]; }
set_version() {
  sed "s/^SUPERBAILEYS_VERSION=.*/SUPERBAILEYS_VERSION=$1/" .env > .env.new
  mv .env.new .env
}
# A channel written into .env by hand becomes the version it has here, so a backup knows what it belongs to.
need_env() {
  [ -f .env ] || die "There is no .env here: run ./superbaileys.sh init first."
  local version
  version=$(setting SUPERBAILEYS_VERSION)
  [ -n "$version" ] || die ".env has no SUPERBAILEYS_VERSION. Nothing was changed."
  case "$version" in
    stable | next)
      docker image inspect "${prefix}api:$version" > /dev/null 2>&1 || fetch "${prefix}api:$version"
      set_version "$(PULL=no exact "$version")"
      ;;
  esac
}
# Pulls every image that the compose file $1 names for the version $2, Postgres, Redis and S3 too.
fetch_all() {
  local app
  for app in "${apps[@]}"; do fetch "$prefix$app:$2"; done
  [ "${PULL:-yes}" = no ] || SUPERBAILEYS_VERSION=$2 docker compose --project-directory . --env-file "${3:-.env}" -f "$1" pull -q ||
    die "cannot pull the images of $2. Nothing was changed."
}
# Takes the files of an install out of the image of a version, into a new folder that it prints.
files_of() {
  local dir
  dir=$(mktemp -d ./.files.XXXXXX)
  docker run --rm "${prefix}api:$1" tar -c -C /install . | tar -x -C "$dir"
  echo "$dir"
}
# bash reads a running script as it goes, so this one too is replaced, never written over.
use_files() {
  mv -f "$1"/* "$1"/.[!.]* .
  rmdir "$1"
}
start() {
  docker compose up -d --wait --wait-timeout 300 ||
    die "Not every service is healthy. See: docker compose ps, docker compose logs api"
}

init() {
  local version project files line
  project=${2:-superbaileys}
  [[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "The name takes lowercase letters, digits, - and _."
  [ ! -e .env ] || die ".env exists: this folder has an install. Nothing was changed."
  ! docker volume inspect "${project}_pgdata" > /dev/null 2>&1 ||
    die "This server already has the data of an install named $project. For a second one give another name: ./superbaileys.sh init ${1:-stable} ${project}-test. To go on with that data, bring its .env here. Nothing was changed."
  version=$(exact "${1:-stable}")
  # The files may have come out of another version.
  files=$(files_of "$version")
  use_files "$files"
  while IFS= read -r line; do
    case "$line" in
      *=GENERATE) echo "${line%GENERATE}$(openssl rand -hex 32)" ;;
      SUPERBAILEYS_VERSION=*) echo "SUPERBAILEYS_VERSION=$version" ;;
      COMPOSE_PROJECT_NAME=*) echo "COMPOSE_PROJECT_NAME=$project" ;;
      *) echo "$line" ;;
    esac
  done < .env.example > .env.new
  mv .env.new .env
  echo "Made .env for $version. Keep a copy of it in a safe place, then: ./superbaileys.sh start"
}

# The services stop first, so the database and the files are of the same moment.
backup() {
  need_env
  local dir
  dir=backups/$(date -u +%Y%m%dT%H%M%SZ)
  mkdir -p "$dir.part"
  docker compose stop "${apps[@]}"
  docker compose up -d --wait postgres
  # shellcheck disable=SC2016 # read inside the container
  if ! docker compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$dir.part/database.dump" ||
    ! docker compose stop s3 ||
    ! docker compose run --rm --no-deps -T --entrypoint tar s3 -c -C /data . > "$dir.part/files.tar"; then
    docker compose start || true
    die "The backup failed; what it left is in $dir.part. The install runs as before."
  fi
  cp .env docker-compose.yml "$dir.part/"
  [ ! -f docker-compose.override.yml ] || cp docker-compose.override.yml "$dir.part/"
  mv "$dir.part" "$dir"
  echo "$dir"
}

# The breaking changes of the versions after $2 up to $3, from the file $1. A candidate brings the section of its
# version, which may still say "Unreleased". A version that the file does not know counts as one to look at.
breaking() {
  local version last=${3%%-*} known=no
  while read -r version; do
    [ "$version" != "$last" ] || known=yes
    if ! older "$2" "$version" || older "$last" "$version"; then continue; fi
    awk -v version="$version" '
      /^## / { on = ($0 == "## " version || $0 == "## Unreleased: " version); part = 0; next }
      on && /^### / { part = ($0 == "### Breaking changes"); if (part) print version ":"; next }
      on && part' "$1"
  done < <(sed -n -E 's/^## (Unreleased: )?(v[0-9]+\.[0-9]+\.[0-9]+)$/\2/p' "$1" 2> /dev/null)
  [ "$known" = yes ] || echo "The notes of $last are not in its files: read them on GitHub."
}

update() {
  need_env
  local version current saved files wanted=stable read=no notes
  for version in "$@"; do
    case "$version" in
      --yes) read=yes ;;
      -*) die "There is no option $version." ;;
      *) wanted=$version ;;
    esac
  done
  current=$(setting SUPERBAILEYS_VERSION)
  version=$(exact "$wanted")
  [ "$version" != "$current" ] || { echo "$current runs already."; return; }
  ! older "$version" "$current" ||
    die "$version is older than $current, and an older version cannot read a newer database. To go back, restore a backup."
  files=$(files_of "$version")
  notes=$(breaking "$files/CHANGELOG.md" "$current" "$version")
  if [ -n "$notes" ] && [ "$read" = no ]; then
    die "Breaking changes from $current to $version:

$notes

Nothing was changed. When you have read them and are ready: ./superbaileys.sh update $version --yes"
  fi
  [ -z "$notes" ] || printf 'Breaking changes from %s to %s:\n\n%s\n\n' "$current" "$version" "$notes"
  # Every image is here before anything stops.
  fetch_all "$files/docker-compose.yml" "$version"
  saved=$(backup | tail -n 1)
  [ -f "$saved/database.dump" ] || die "There is no backup, so nothing was updated."
  echo "Backup: $saved"
  use_files "$files"
  set_version "$version"
  start
  echo "$version runs now. If something is wrong: ./superbaileys.sh restore $saved"
  exit 0
}

# The backup is read whole into a new database and a new folder beside the live ones, which are replaced only
# after that: a damaged backup or a full disk changes nothing.
restore() {
  local dir=${1:-} project mine=yes
  [ -f "$dir/database.dump" ] && [ -f "$dir/files.tar" ] && [ -f "$dir/.env" ] || die "Name the folder of a backup: ./superbaileys.sh restore backups/<time>"
  project=$(setting COMPOSE_PROJECT_NAME "$dir/.env")
  project=${project:-superbaileys}
  if [ -f .env ]; then
    # The volumes keep the passwords they were made with.
    [ "$(setting POSTGRES_PASSWORD)" = "$(setting POSTGRES_PASSWORD "$dir/.env")" ] &&
      [ "$(setting COMPOSE_PROJECT_NAME)" = "$(setting COMPOSE_PROJECT_NAME "$dir/.env")" ] ||
      die "The .env here is of another install than the backup. Nothing was changed."
  else
    ! docker volume inspect "${project}_pgdata" > /dev/null 2>&1 ||
      die "This server already has the data of an install named $project, and this folder is not its own. Restore in the folder of that install. If that folder is lost and the backup is of that install, first: cp $dir/.env .env. Nothing was changed."
    mine=no
  fi
  fetch_all "$dir/docker-compose.yml" "$(setting SUPERBAILEYS_VERSION "$dir/.env")" "$dir/.env"
  if [ "$mine" = no ]; then
    cp "$dir/.env" .env
    [ -f docker-compose.override.yml ] || [ ! -f "$dir/docker-compose.override.yml" ] || cp "$dir/docker-compose.override.yml" .
  fi
  docker compose stop "${apps[@]}" s3 redis
  docker compose up -d --wait postgres
  # shellcheck disable=SC2016 # read inside the containers
  if ! docker compose exec -T postgres sh -ec '
    dropdb --if-exists --force -U "$POSTGRES_USER" restoring
    createdb -U "$POSTGRES_USER" restoring
    psql -qAt -U "$POSTGRES_USER" -c "select rolname from pg_roles" postgres | grep -qx superbaileys_app ||
      psql -q -U "$POSTGRES_USER" -c "create role superbaileys_app" postgres
    pg_restore --exit-on-error -U "$POSTGRES_USER" -d restoring' < "$dir/database.dump" ||
    ! tar -tf "$dir/files.tar" > /dev/null ||
    ! docker compose run --rm --no-deps -T --entrypoint sh s3 -ec '
      rm -rf /data/.restoring
      mkdir /data/.restoring
      tar -x -C /data/.restoring' < "$dir/files.tar"; then
    docker compose exec -T postgres sh -c 'dropdb --if-exists --force -U "$POSTGRES_USER" restoring' < /dev/null || true
    docker compose run --rm --no-deps -T --entrypoint rm s3 -rf /data/.restoring < /dev/null || true
    [ "$mine" = no ] || docker compose up -d --wait --wait-timeout 300 || true
    die "The backup $dir cannot be restored. The data here is as it was."
  fi
  # shellcheck disable=SC2016 # read inside the containers
  docker compose exec -T postgres sh -ec '
    dropdb --if-exists --force -U "$POSTGRES_USER" "$POSTGRES_DB"
    psql -q -U "$POSTGRES_USER" -c "alter database restoring rename to \"$POSTGRES_DB\"" postgres' < /dev/null
  docker compose run --rm --no-deps -T --entrypoint sh s3 -ec '
    find /data -mindepth 1 -maxdepth 1 ! -name .restoring -exec rm -rf {} +
    find /data/.restoring -mindepth 1 -maxdepth 1 -exec mv {} /data/ \;
    rmdir /data/.restoring' < /dev/null
  # Work still queued is dropped: a message that already went out must not go out again.
  docker compose run --rm --no-deps -T --entrypoint find redis /data -mindepth 1 -delete < /dev/null
  cp "$dir/.env" .env
  cp "$dir/docker-compose.yml" docker-compose.yml
  start
  echo "Restored $dir, which runs $(setting SUPERBAILEYS_VERSION)."
}

case "${1:-}" in
  init | start | update | backup | restore) command=$1; shift ;;
  *) sed -n '2,11s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac
if [ "$command" = start ]; then need_env; fi
"$command" "$@"
if [ "$command" = backup ]; then start; fi
