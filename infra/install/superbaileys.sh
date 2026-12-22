#!/usr/bin/env bash
# Runs an install made of published images (AD-099); the guide is README.md, in this folder.
#   ./superbaileys.sh init [version] [name]   makes .env with new secrets; `name` for a second install on a server
#   ./superbaileys.sh start                   starts it, or applies a changed .env
#   ./superbaileys.sh update [version]        backs up, then moves to a newer version
#   ./superbaileys.sh backup                  database, files and .env into backups/<time>
#   ./superbaileys.sh restore <folder>        goes back to a backup, its version included
# version: v1.2.3, or a channel, `stable` (default) or `next`, that is looked up once: .env always names one
# exact version, so all four services run the same one.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
prefix=${IMAGE_PREFIX:-ghcr.io/renatodts/superbaileys-}
apps=(web worker wa-gateway api)

die() { echo "$1" >&2; exit 1; }
setting() { sed -n "s/^$1=//p" "${2:-.env}" | tail -n 1; }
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
need_env() { [ -f .env ] || die "There is no .env here: run ./superbaileys.sh init first."; }
start() {
  docker compose up -d --wait --wait-timeout 300 ||
    die "Not every service is healthy. See: docker compose ps, docker compose logs api"
}

init() {
  local version project
  project=${2:-superbaileys}
  [[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "The name takes lowercase letters, digits, - and _."
  [ ! -e .env ] || die ".env exists: this folder has an install. Nothing was changed."
  ! docker volume inspect "${project}_pgdata" > /dev/null 2>&1 ||
    die "This server already has the data of an install named $project. For a second one give another name: ./superbaileys.sh init ${1:-stable} ${project}-test. To go on with that data, bring its .env here. Nothing was changed."
  version=$(exact "${1:-stable}")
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
  mv "$dir.part" "$dir"
  echo "$dir"
}

update() {
  need_env
  local version current app saved files
  current=$(setting SUPERBAILEYS_VERSION)
  version=$(exact "${1:-stable}")
  [ "$version" != "$current" ] || { echo "$current runs already."; return; }
  ! older "$version" "$current" ||
    die "$version is older than $current, and an older version cannot read a newer database. To go back, restore a backup."
  # Every image is here before anything stops.
  for app in "${apps[@]}"; do fetch "$prefix$app:$version"; done
  files=$(mktemp -d)
  docker run --rm "${prefix}api:$version" tar -c -C /install . | tar -x -C "$files"
  saved=$(backup | tail -n 1)
  [ -f "$saved/database.dump" ] || die "There is no backup, so nothing was updated."
  echo "Backup: $saved"
  # This file too: bash reads a running script as it goes, so it is replaced, never written over.
  for app in docker-compose.yml .env.example README.md superbaileys.sh; do mv "$files/$app" "$app"; done
  rmdir "$files"
  sed "s/^SUPERBAILEYS_VERSION=.*/SUPERBAILEYS_VERSION=$version/" .env > .env.new
  mv .env.new .env
  start
  echo "$version runs now. If something is wrong: ./superbaileys.sh restore $saved"
  exit 0
}

restore() {
  local dir=${1:-}
  [ -f "$dir/database.dump" ] && [ -f "$dir/files.tar" ] && [ -f "$dir/.env" ] || die "Name the folder of a backup: ./superbaileys.sh restore backups/<time>"
  if [ -f .env ]; then
    # The volumes keep the passwords they were made with.
    [ "$(setting POSTGRES_PASSWORD)" = "$(setting POSTGRES_PASSWORD "$dir/.env")" ] ||
      die "The .env here is of another install than the backup. Nothing was changed."
    docker compose down
  fi
  cp "$dir/.env" .env
  cp "$dir/docker-compose.yml" docker-compose.yml
  docker compose up -d --wait postgres
  # shellcheck disable=SC2016 # read inside the container
  docker compose exec -T postgres sh -c 'dropdb --if-exists --force -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB" &&
    { psql -qAt -U "$POSTGRES_USER" -c "select 1 from pg_roles where rolname = '\''superbaileys_app'\''" postgres | grep -q 1 || psql -q -U "$POSTGRES_USER" -c "create role superbaileys_app" postgres; } &&
    pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$dir/database.dump"
  docker compose run --rm --no-deps -T --entrypoint sh s3 -c 'find /data -mindepth 1 -delete && tar -x -C /data' < "$dir/files.tar"
  # Work still queued is dropped: a message that already went out must not go out again.
  docker compose run --rm --no-deps -T --entrypoint sh redis -c 'find /data -mindepth 1 -delete' < /dev/null
  start
  echo "Restored $dir, which runs $(setting SUPERBAILEYS_VERSION)."
}

case "${1:-}" in
  init | start | update | backup | restore) command=$1; shift ;;
  *) sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac
if [ "$command" = start ]; then need_env; fi
"$command" "$@"
if [ "$command" = backup ]; then start; fi
