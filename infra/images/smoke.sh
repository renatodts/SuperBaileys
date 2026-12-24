#!/usr/bin/env bash
# Installs the images that build.sh made as an operator does (AD-103): the files come out of the api image into an
# empty folder, and superbaileys.sh runs them. Fails unless every service is healthy, the panel answers
# through web, the api reads its database, each app says the version, and a backup brings back the database
# and the files. Removes all it started.
# Env: VERSION, PREFIX (as in build.sh), WEB_PORT (default 3900).
set -euo pipefail
: "${VERSION:?}" "${PREFIX:?}"
export IMAGE_PREFIX=$PREFIX WEB_PORT=${WEB_PORT:-3900} PULL=no
dir=$(mktemp -d)
cd "$dir"
finish() {
  code=$?
  if [ "$code" != 0 ]; then
    docker compose ps -a || true
    docker compose logs --tail 40 || true
  fi
  docker compose down -v --timeout 5 > /dev/null 2>&1 || true
  rm -rf "$dir"
  exit "$code"
}
trap finish EXIT
fail() { echo "::error::$1"; exit 1; }
sql() { docker compose exec -T postgres psql -qAt -U superbaileys -c "$1" < /dev/null; }
status() { curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WEB_PORT$1"; }
healthy() {
  [ "$(status /login)" = 200 ] || fail "the panel does not answer"
  # Through web to the api, which reads the database: 401 is its own answer to a visitor.
  [ "$(status /api/me)" = 401 ] || fail "the api does not answer through the panel"
}

docker run --rm "${PREFIX}api:$VERSION" tar -c -C /install . | tar -x
[ -s CHANGELOG.md ] || fail "the files of the install have no CHANGELOG.md"
# A test machine has little disk: smaller volumes for the object storage. Never pull: these are local.
{
  printf 'services:\n  s3: { environment: { S3_VOLUME_SIZE_MB: "64" } }\n'
  printf '  %s: { pull_policy: never }\n' api worker wa-gateway web
} > docker-compose.override.yml
./superbaileys.sh init "$VERSION" superbaileys-smoke
./superbaileys.sh start
healthy
for app in api:3001 worker:3002 wa-gateway:3003; do
  says=$(docker compose exec -T "${app%:*}" node -e "fetch('http://127.0.0.1:${app#*:}/health').then((r) => r.json()).then((h) => console.log(h.version))" < /dev/null) || says=nothing
  [ "$says" = "$VERSION" ] || fail "${app%:*} says the version $says"
done
[ "$(docker compose exec -T web printenv APP_VERSION < /dev/null)" = "$VERSION" ] || fail "web has another version"
for app in api worker; do docker compose exec -T "$app" ffmpeg -version < /dev/null > /dev/null || fail "$app has no FFmpeg"; done

if ./superbaileys.sh init "$VERSION" superbaileys-smoke 2> /dev/null; then fail "init wrote over an .env"; fi
sql "create table smoke (n int); insert into smoke values (1)"
docker compose exec -T s3 sh -c 'echo 1 > /data/smoke' < /dev/null
saved=$(./superbaileys.sh backup | tail -n 1)
sql "update smoke set n = 2"
docker compose exec -T s3 sh -c 'echo 2 > /data/smoke' < /dev/null
# A damaged backup and a folder that is not this install's own change nothing.
cp -r "$saved" damaged
head -c 3000 "$saved/files.tar" > damaged/files.tar
if ./superbaileys.sh restore damaged; then fail "a damaged backup was restored"; fi
[ "$(sql 'select n from smoke')" = 2 ] || fail "a damaged backup changed the database"
mkdir elsewhere
cp superbaileys.sh docker-compose.yml elsewhere/
if elsewhere/superbaileys.sh restore "$dir/$saved"; then fail "another folder restored over this install"; fi
./superbaileys.sh restore "$saved"
healthy
[ "$(sql 'select n from smoke')" = 1 ] || fail "the backup did not bring the database back"
[ "$(docker compose exec -T s3 cat /data/smoke < /dev/null)" = 1 ] || fail "the backup did not bring the files back"
echo "$VERSION installs, backs up and restores from its images"
