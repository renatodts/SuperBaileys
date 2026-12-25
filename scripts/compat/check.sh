#!/usr/bin/env bash
# `pnpm compat:check` (118-workspaces-only criterion 21): the version in production keeps working on
# the database this branch makes. A deploy updates the api first, so for some minutes the worker, the
# gateway and the panel of the version before run on the new database, and "going back" does the same.
#
# Runs the db, api, worker and gateway suites of that version with this branch's migrations, and
# compares what failed with the written list. By hand: before merging a migration that changes what
# exists, and before a version tag. Needs `pnpm infra:up`, the version's git tag and `redis-server`.
set -euo pipefail

BASE="${COMPAT_BASE:-v0.2.0}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/compat"
OLD="${TMPDIR:-/tmp}/superbaileys-compat-$BASE" # made by this script, thrown away and made again
OUT="$ROOT/.results/compat"
PORTS=(6411 6412 6413 6414)

git -C "$ROOT" worktree prune
if [ ! -d "$OLD" ]; then git -C "$ROOT" worktree add --detach "$OLD" "$BASE" >/dev/null; fi
git -C "$OLD" checkout --quiet --force "$BASE"
# The tests of that version that change a table itself: a view with the old name cannot be altered.
if [ -f "$HERE/$BASE-tests.patch" ]; then git -C "$OLD" apply "$HERE/$BASE-tests.patch"; fi
rm -rf "$OLD/packages/db/migrations"
cp -R "$ROOT/packages/db/migrations" "$OLD/packages/db/migrations"
# In a deploy the new api gives the role its permissions, and the version before works with those.
sed "s#^import { SEARCH_PATH } from './client.js';#const SEARCH_PATH = 'public';#" \
  "$ROOT/packages/db/src/roles.ts" >"$OLD/packages/db/src/roles.ts"
(cd "$OLD" && pnpm install --frozen-lockfile --prefer-offline >/dev/null)

rm -rf "$OUT"
mkdir -p "$OUT"
pids=()
stop() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap stop EXIT
for port in "${PORTS[@]}"; do
  redis-server --port "$port" --save '' --appendonly no >/dev/null &
  pids+=($!)
done
sleep 1
for p in "${pids[@]}"; do
  kill -0 "$p" 2>/dev/null || { echo "a Redis did not start: ports ${PORTS[*]} must be free" >&2; exit 1; }
done

package() { if [ "$1" = gateway ]; then echo @superbaileys/wa-gateway; else echo "@superbaileys/$1"; fi; }
suite() { # result name, suite, redis ports, test files (none: all)
  local name="$1" pkg urls=''
  pkg="$(package "$2")"
  for port in $3; do urls="$urls${urls:+,}redis://127.0.0.1:$port"; done
  (cd "$OLD" && TEST_REDIS_URLS="$urls" pnpm --filter "$pkg" exec vitest run "${@:4}" \
    --reporter=json --outputFile="$OUT/$name.json" >"$OUT/$name.log" 2>&1) || true
}
suite db db '' & suites=($!)
suite api api "${PORTS[0]} ${PORTS[1]}" & suites+=($!)
suite worker worker "${PORTS[2]}" & suites+=($!)
suite gateway gateway "${PORTS[3]}" & suites+=($!)
wait "${suites[@]}"

for name in db api worker gateway; do
  mapfile -t files < <(node "$HERE/compare.mjs" files "$OUT" | sed -n "s/^$name //p")
  if [ "${#files[@]}" -gt 0 ]; then suite "$name-again" "$name" "${PORTS[0]}" "${files[@]}"; fi
done

node "$HERE/compare.mjs" result "$OUT" "$HERE/$BASE-exceptions.txt"
